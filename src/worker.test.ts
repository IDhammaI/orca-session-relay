import { assert, test } from 'orca/testing'
import { type Receipt, type Incident, backend, resolveCli } from './cli'
import { join } from 'node:path'
import { classify, configOf, defaults, schedule } from './policy'
import { restore } from './state'
import { fixture, id, other, pane } from './worker-fixture'

test('首次安装不读取或发送，状态能同步到面板', async () => {
  const f = await fixture({})
  assert.deepEqual((await f.state()).config, defaults)
  await f.fail()
  await f.clock.advance(5000)
  assert.deepEqual([f.checks, f.sent], [[], []])
  assert.equal(f.host.refusals.length, 0)
  assert.equal(f.worker.posts[0].event, 'relay.changed')
})

test('重复故障不会重复排队或提前取消，接收与完成分别显示', async () => {
  const f = await fixture()
  await f.fail()
  await f.clock.advance(500)
  await f.emit(f.event(id, { mainAgent: undefined }))
  assert.equal(f.clock.tasks.size, 1)
  await f.clock.advance(4499)
  assert.equal(f.sent.length, 0)
  await f.clock.advance(1)
  assert.deepEqual(f.sent, [id])
  assert.equal((await f.state()).rows[0].phase, 'accepted')
  await f.clock.advance(100)
  f.incidents.delete(id)
  await f.emit(f.event(id, { mainAgent: { state: 'done', outcome: 'success', stateStartedAt: f.clock.now() } }))
  const snap = await f.state()
  assert.equal(snap.rows.length, 0)
  assert.equal(snap.history[0].phase, 'resolved')
  assert.deepEqual(f.host.refusals, [])
})

test('除用户停止、等待确认和额度不足外的错误都允许重试', () => {
  for (const sample of ['请求超时', 'HTTP 502', 'ECONNRESET','stream disconnected before completion',
    "Codex couldn't respond because the service is busy. Pick another model, or wait a little and send again.",'429 too many requests']) {
    assert.equal(classify(sample).retry, true, sample)
  }
  for (const sample of ['401 timeout','403 service unavailable','context length exceeded','未知故障','','token expired']) {
    assert.equal(classify(sample).retry, true, sample)
  }
  for (const sample of ['user cancelled 504','请确认权限','waiting for user input','quota exceeded 429','insufficient_quota','402 payment required']) {
    assert.equal(classify(sample).retry, false, sample)
  }
  assert.deepEqual(schedule({ ...defaults, limit:5 }),[5,15,30,60,120])
  assert.deepEqual(schedule({ ...defaults, delay:'180' }),[180,180,180])
  assert.equal(configOf({limit:0}).limit, 0)
  assert.equal(configOf({limit:25}).limit, 25)
  assert.throws(() => configOf({limit:-1}))
  assert.throws(() => configOf({limit:1000}))
  assert.throws(() => configOf({mode:'switch'}))
})

test('连续失败最多三次，之后只提醒，成功后新一轮重新计数', async () => {
  const f = await fixture()
  for (const seconds of [5,15,30]) {
    await f.fail()
    const snap = await f.state()
    assert.equal(snap.rows[0].due - f.clock.now(),seconds*1000)
    await f.clock.advance(seconds*1000)
  }
  await f.fail()
  const state=await f.state()
  assert.equal(state.rows[0].phase,'attention')
  assert.match(state.rows[0].reason,/上限/)
  assert.equal(f.host.callsOf('notifications.show').length,1)
  await f.clock.advance(180000)
  assert.deepEqual(f.sent,[id,id,id])
  await f.emit(f.event(id,{state:'working',mainAgent:undefined}))
  await f.clock.advance(20)
  f.incidents.delete(id)
  await f.emit(f.event(id,{mainAgent:{state:'done',outcome:'success',stateStartedAt:f.clock.now()}}))
  await f.clock.advance(20)
  await f.fail()
  assert.equal((await f.state()).rows[0].count,0)
  assert.deepEqual(f.host.refusals, [])
})

test('只提醒、关闭通知、不可恢复错误都不会发送', async () => {
  const f=await fixture({enabled:true,mode:'notify'})
  await f.fail()
  assert.equal((await f.state()).rows[0].phase,'attention')
  await f.configure({key:'notify',value:false})
  await f.configure({key:'mode',value:'retry'})
  await f.fail(other,'用户已停止')
  await f.clock.advance(60000)
  assert.equal(f.host.callsOf('notifications.show').length,1)
  assert.deepEqual(f.sent,[])
  assert.equal((await f.state()).rows.length,2)
  assert.deepEqual(f.host.refusals,[])
})

test('暂停、只提醒和调整间隔都会取消等待中的旧重试', async () => {
  for(const change of [{key:'enabled',value:false},{key:'mode',value:'notify'},
    {key:'limit',value:2},{key:'delay',value:'30'}] as const) {
    const f=await fixture()
    await f.fail()
    await f.configure(change)
    await f.clock.advance(180000)
    assert.equal(f.sent.length,0)
    assert.equal((await f.state()).rows.length,0)
    assert.equal(f.clock.tasks.size,0)
  }
})

test('取消或单独暂停不能影响另一个会话，过期按钮无效', async () => {
  for (const op of ['cancel','mute'] as const) {
    const f=await fixture()
    await Promise.all([f.fail(), f.fail(other)])
    const row=(await f.state()).rows.find(r=>r.id===id)!
    await assert.rejects(f.worker.request('relay.act',{id,op:'cancel',token:row.token-1}))
    await f.worker.request('relay.act',{id,op,token:row.token})
    await f.clock.advance(5000)
    assert.deepEqual(f.sent,[other])
    if (op==='mute') {
      await f.fail()
      assert.deepEqual((await f.state()).muted,[id])
      await f.worker.request('relay.act',{id,op:'unmute'})
      assert.deepEqual((await f.state()).rows.map(r=>r.id),[other])
    }
  }
})

test('工作中、等待确认、取消、人工介入、过期和非聊天事件不触发发送', async () => {
  const f = await fixture()
  await f.emit(f.event(id,{receivedAt:f.clock.now()-130000}))
  await f.emit(f.event(id,{paneKey:'terminal:' + id}))
  const done = 'done'
  for(const state of ['working','blocked','waiting'] as const) {
    await f.emit(f.event(id,{state,mainAgent:undefined}))
    await f.clock.advance(1)
  }
  for(const outcome of ['cancellation','superseded'] as const) {
    await f.emit(f.event(id,{mainAgent:{state:done,outcome,stateStartedAt:f.clock.now()}}))
    await f.clock.advance(1)
  }
  assert.equal(f.checks.length,0)
  for(const outcome of ['success','interruption','unconfirmed'] as const) {
    await f.emit(f.event(id,{mainAgent:{state:done,outcome,stateStartedAt:f.clock.now()}}))
    await f.clock.advance(1)
  }
  assert.deepEqual(f.checks,[id,id,id])
  assert.deepEqual((await f.state()).rows,[])
  assert.deepEqual((await f.state()).history,[])
  await f.fail()
  await f.clock.advance(200)
  await f.emit(f.event(id,{state:'working',mainAgent:undefined}))
  await f.clock.advance(4900)
  assert.equal((await f.state()).rows[0].phase,'running')
  assert.equal(f.sent.length,0)
})

test('发送前发生变化、检查超时或休眠错过时机，一律不补发', async () => {
  for (const condition of ['gone','newer','different','agent','changed','error','late']) {
    const f=await fixture()
    await f.fail()
    const live=f.incidents.get(id)!
    switch(condition) {
      case 'gone': f.incidents.delete(id); break
      case 'newer': live.target.updated++; break
      case 'different': live.target.workspace='new'; break
      case 'agent': live.target.agent='another'; break
      case 'changed': live.failure=classify('用户已停止'); break
      case 'error': f.api.inspect=async()=>{ throw new Error() }; break
    }
    await f.clock.advance(condition==='late'?60000:5000)
    assert.equal(f.sent.length,0,condition)
    assert.notEqual((await f.state()).rows[0]?.phase,'scheduled')
  }
})

test('核对过程中按取消，核对完成也不发送',async () => {
  const f=await fixture()
  await f.fail()
  const row=(await f.state()).rows[0]
  let finish!: (value:Incident)=>void
  f.api.inspect=()=>new Promise(resolve=>{finish=resolve})
  const next=f.clock.advance(5000)
  await f.worker.request('relay.act',{id,op:'cancel',token:row.token})
  finish(f.incidents.get(id)!)
  await next
  assert.deepEqual(f.sent,[])
})

test('回执未知、被拒绝或超时后停下，清空记录不删除待处理项',async () => {
  for (const result of ['unknown','refused','timeout'] as const) {
    const f=await fixture()
    f.api.send=async key=>{
      f.sent.push(key)
      if (result==='timeout') throw new Error()
      return result
    }
    await f.fail()
    await f.clock.advance(5000)
    await f.clock.advance(180000)
    const snap=await f.worker.request('relay.clear',{through:f.clock.now()})
    assert.equal(snap.rows[0].phase,'attention')
    assert.deepEqual(f.sent,[id])
    assert.deepEqual(snap.history,[])
    const end=await f.worker.request('relay.act',{id,op:'dismiss',token:snap.rows[0].token})
    assert.deepEqual(end.rows,[])
    assert.equal(f.host.callsOf('notifications.show').length,1)
  }
})

test('重启不重放未确认任务，重复的旧故障不会创建新任务', async () => {
  const f=await fixture()
  await f.fail()
  const stale=f.event()
  await f.worker.deactivate()
  await f.clock.advance(50)
  const worker=await f.mount()
  await worker.emit('agent.status.changed',stale)
  await f.clock.advance(60000)
  assert.deepEqual(f.sent,[])
  assert.equal((await worker.request('relay.get')).rows[0].phase,'attention')
  assert.equal(f.clock.tasks.size,1)
  await worker.deactivate()
})

test('发送前存储或设置读取不可用会停止发送并显示故障',async () => {
  for(const method of ['storage.set','settings.get']) {
    const f=await fixture()
    await f.fail()
    f.host.respond(method,()=>{ throw new Error('offline') })
    await f.clock.advance(5000)
    assert.deepEqual(f.sent,[],method)
    const state=await f.state()
    assert.match(state.warning,/暂停/)
    assert.equal(state.rows[0].phase,'attention')
  }
})

test('较晚到达的发送回执不能覆盖新的工作状态',async () => {
  const f=await fixture()
  await f.fail()
  let signal!:()=>void, ack!:(value:Receipt)=>void
  const started=new Promise<void>(resolve=>{signal=resolve})
  f.api.send=()=>new Promise(resolve=>{ack=resolve;signal()})
  const running=f.clock.advance(5000)
  await started
  await f.emit(f.event(id,{state:'working',mainAgent:undefined}))
  ack({ status: 'accepted', requestId: other })
  await running
  assert.equal((await f.state()).rows[0].phase,'running')
})

const place={orcaSessionId:id,agent:'codex',kind:'chat',hostId:'local',state:'done',
  paneKey:pane(id),worktreeId:'demo',updatedAt:1_800_000_000_000,title:'组件列表',repo:'项目',workspace:'demo'}
const info={orcaSessionId:id,kind:'chat',places:[place]}
const last={state:'done',orcaSessionId:id,agent:'codex',kind:'chat',entries:[{kind:'error',text:'HTTP 503'}]}

test('CLI 仅向原会话发送固定文本，不设置模型、不创建会话',async () => {
  const calls:string[][]=[]
  const api=backend(async args=>{
    calls.push(args)
    if(args[0]==='show') return info
    if(args[0]==='read') return last
    return {status:'accepted',orcaSessionId:id,requestId:other}
  })
  const incident=await api.inspect(id,pane(id))
  assert.equal(incident?.failure.retry,true)
  assert.deepEqual(await api.send(id),{ status:'accepted', requestId:other })
  const to='orca_session_id:'+id
  assert.deepEqual(calls,[['show',to],['read',to,'--limit','1'],['send',to,'继续']])
  assert.equal(await api.send('invalid'),'unknown')
  assert.equal(calls.length,3)
  assert.equal(await backend(async()=>({status:'accepted',orcaSessionId:other})).send(id),'unknown')
})

test('目标不唯一、远端、终端、错会话、进行中、正文含错误词均不发送',async () => {
  for(const show of [{...info,orcaSessionId:other},{...info,places:[place,place]},
    ...[{hostId:'remote'},{kind:'terminal'},{state:'working'},{worktreeId:''},{paneKey:pane(other)}]
      .map(changes=>({...info,places:[{...place,...changes}]}))]) {
    const api=backend(async args=>{assert.equal(args[0],'show');return show})
    assert.equal(await api.inspect(id,pane(id)),null)
  }
  for(const change of [{orcaSessionId:other},{state:'working'},{state:null},{agent:'different'},
    {hostId:'remote'},{paneKey:pane(other)},
    {entries:[{kind:'assistant',text:'503'}]},{entries:[]}]) {
    const api=backend(async args=>args[0]==='show'?info:{...last,...change})
    assert.equal(await api.inspect(id,pane(id)),null)
  }
  const omittedState=backend(async args=>args[0]==='show'?info:{...last,state:undefined})
  assert.equal((await omittedState.inspect(id,pane(id)))?.failure.retry,true)
})

test('列表只返回单一主体的本机聊天，过滤正文和路径',async () => {
  const chat={...place,lastAssistantMessage:'正文不保留',worktreeId:'本机绝对目录'}
  const result=await backend(async()=>({agents:[chat,{...chat,orcaSessionId:other,hostId:'remote'}]})).list()
  assert.deepEqual(result,{chats:[{id,title:'组件列表',agent:'codex',project:'项目 / demo'}],truncated:false})
  const multiple=await backend(async()=>({agents:[chat,chat]})).list()
  assert.equal(multiple.chats.length,0)
})

test('首次启用时不会补做监测开始前的故障',async () => {
  const f=await fixture({})
  const old=f.target()
  await f.clock.advance(5000)
  await f.configure({key:'enabled',value:true})
  f.incidents.set(id,{target:old,failure:classify('请求超时')})
  await f.emit(f.event())
  await f.clock.advance(5000)
  assert.deepEqual(f.sent,[])
  await f.fail()
  await f.clock.advance(5000)
  assert.deepEqual(f.sent,[id])
})

test('解析损坏的历史记录时不覆盖原存储',async () => {
  assert.throws(()=>restore({rows:[null],muted:[],seen:{},history:[]}))
  const f=await fixture()
  await f.worker.deactivate()
  const damaged={rows:[],history:[],muted:['not-an-id'],seen:{}}
  await f.orca.storage.set('relay.state.v1',damaged)
  const next=await f.mount()
  assert.match((await next.request('relay.get')).warning,/读取失败/)
  assert.deepEqual(f.host.data().storage['relay.state.v1'],damaged)
  await next.deactivate()
})

test('CLI 环境值不是有效绝对路径时，查找用户安装目录，不从工作目录执行', () => {
  const expected=join('C:/MockLocal','Programs','Orca','resources','bin','orca.exe')
  const checked:string[]=[]
  const result=resolveCli({ORCA_CLI_COMMAND:'orca',LOCALAPPDATA:'C:/MockLocal'},p=>{
    checked.push(p)
    return p===expected
  })
  assert.equal(result,expected)
  assert.deepEqual(checked,[expected])
  assert.throws(()=>resolveCli({ORCA_CLI_COMMAND:'relative.exe'},()=>true))
})

test('仅所选：空名单不读不发不提醒；移出只取消该会话，再加入不补旧故障', async () => {
  const f = await fixture({ enabled: true, scope: 'selected' })
  await f.fail(id)
  await f.fail(other, '用户已停止')
  const old = f.event()
  await f.clock.advance(10_000)
  assert.deepEqual([f.checks, f.sent, f.host.callsOf('notifications.show')], [[], [], []])
  const choose = (key: string) => f.worker.request('relay.act', { op: 'select', id: key })
  await choose(id)
  await choose(id)
  await f.emit(old)
  assert.deepEqual(f.checks, [])
  await f.fail(other)
  assert.deepEqual(f.checks, [])
  await choose(other)
  await Promise.all([f.fail(id), f.fail(other)])
  assert.equal(f.clock.tasks.size, 2)
  const beforeRemoval = f.event()
  const after = await f.worker.request('relay.act', { op: 'deselect', id })
  assert.deepEqual(after.selected, [other])
  assert.deepEqual(after.rows.map(r => r.id), [other])
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [other])
  await choose(id)
  await f.emit(beforeRemoval)
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [other])
  await f.worker.deactivate()
})

test('两份名单分开持久化，切换范围撤销计时器，旧按钮不能改新范围', async () => {
  const f = await fixture()
  await f.worker.request('relay.act', { op: 'mute', id })
  await f.fail(other)
  const first = await f.configure({ key: 'scope', value: 'selected' })
  assert.deepEqual(first.muted, [id])
  assert.deepEqual(first.selected, [])
  assert.deepEqual(first.rows, [])
  await assert.rejects(f.worker.request('relay.act', { op: 'unmute', id }))
  await f.worker.request('relay.act', { op: 'select', id })
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [])
  await f.fail(id)
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [id])
  await f.worker.deactivate()
  const next = await f.mount()
  const saved = await next.request('relay.get')
  assert.equal(saved.config.scope, 'selected')
  assert.deepEqual([saved.muted, saved.selected], [[id], [id]])
  const all = await next.request('relay.config', { key: 'scope', value: 'all', expected: saved.policyId })
  assert.deepEqual(all.rows, [])
  await assert.rejects(next.request('relay.act', { op: 'deselect', id }))
  await f.clock.advance(5000)
  await next.emit('agent.status.changed', f.event(id))
  assert.deepEqual((await next.request('relay.get')).rows, [])
  await next.deactivate()
})

test('仅所选：只提醒同样受范围约束，切换时未送出的请求不能继续', async () => {
  const f = await fixture({ enabled: true, mode: 'notify', scope: 'selected' })
  await f.worker.request('relay.act', { op: 'select', id })
  await f.fail(other)
  await f.fail(id)
  assert.deepEqual(f.checks, [id])
  assert.equal(f.host.callsOf('notifications.show').length, 1)
  await f.configure({ key: 'mode', value: 'retry' })
  await f.clock.advance(20)
  await f.fail()
  const incident = f.incidents.get(id)!
  let finish!: (value: Incident) => void
  f.api.inspect = () => new Promise(resolve => { finish = resolve })
  const retry = f.clock.advance(5000)
  await f.worker.request('relay.act', { op: 'deselect', id })
  finish(incident)
  await retry
  assert.deepEqual(f.sent, [])
  assert.deepEqual((await f.state()).rows, [])
  await f.worker.deactivate()
})

test('发送前重读范围，即使设置变更事件尚未送达也不发', async () => {
  const f = await fixture()
  await f.fail()
  f.host.respond('settings.get', { settings: { ...defaults, enabled: true, scope: 'selected' } })
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [])
  assert.equal((await f.state()).rows.length, 0)
  await f.worker.deactivate()
})

test('旧数据升级保留排除项，损坏、重复、过量名单和未知范围被拒绝', () => {
  const legacy = { muted: [id], history: [], rows: [], seen: {} }
  assert.deepEqual(restore(legacy), { ...legacy, selected: [] })
  for (const selected of [null, 'all', ['invalid'], [id, id], Array.from({ length: 301 },
    (_, i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0'))]) {
    assert.throws(() => restore({ ...legacy, selected }))
  }
  assert.throws(() => configOf({ scope: 'unknown' }))
})

test('标为 success 但末帧是报错时仍自动重试，额度不足只提醒，真实完成后归档并清零计数', async () => {
  const f = await fixture()
  const bedrock400 = 'API Error: 400 {"type":"error","error":{"type":"ValidationException:http://internal.amazon.com/coral/com.amazon.bedrock/","code":"400","message":"The number of toolResult blocks at messages.59.content exceeds the number of toolUse blocks of previous turn."}}'
  f.incidents.set(id, { target: f.target(id), failure: classify(bedrock400) })
  await f.emit(f.event(id, { mainAgent: { state: 'done', outcome: 'success', stateStartedAt: f.clock.now() } }))
  const scheduled = await f.state()
  assert.equal(scheduled.rows[0]?.phase, 'scheduled')
  assert.equal(scheduled.rows[0]?.reason, '请求校验失败')
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [id])

  await f.clock.advance(100)
  const quota402 = 'API Error: 402 This request requires more credits, or fewer max_tokens. You requested up to 128000 tokens, but can only afford 1.'
  f.incidents.set(id, { target: f.target(id), failure: classify(quota402) })
  await f.emit(f.event(id, { mainAgent: { state: 'done', outcome: 'success', stateStartedAt: f.clock.now() } }))
  const attention = await f.state()
  assert.equal(attention.rows[0]?.phase, 'attention')
  assert.match(attention.rows[0]?.reason ?? '', /额度不足/)
  assert.equal(f.host.callsOf('notifications.show').length, 1)
  await f.clock.advance(30_000)
  assert.deepEqual(f.sent, [id])

  await f.emit(f.event(id, { state: 'working', mainAgent: undefined }))
  await f.clock.advance(100)
  f.incidents.delete(id)
  await f.emit(f.event(id, { mainAgent: { state: 'done', outcome: 'success', stateStartedAt: f.clock.now() } }))
  const resolved = await f.state()
  assert.deepEqual(resolved.rows, [])
  assert.equal(resolved.history[0]?.phase, 'resolved')

  await f.clock.advance(100)
  f.incidents.set(id, { target: f.target(id), failure: classify(bedrock400) })
  await f.emit(f.event(id, { mainAgent: { state: 'done', outcome: 'success', stateStartedAt: f.clock.now() } }))
  assert.equal((await f.state()).rows[0]?.count, 0)
  await f.worker.deactivate()
})

test('支持自定义超过五次的重试上限与无限重试，遇到额度不足仍停下提醒且高计数可持久化恢复', async () => {
  const custom = await fixture({ enabled: true, limit: 7, delay: 'backoff' })
  for (const seconds of [5, 15, 30, 60, 120, 120, 120]) {
    await custom.fail()
    assert.equal((await custom.state()).rows[0].due - custom.clock.now(), seconds * 1000)
    await custom.clock.advance(seconds * 1000)
    await custom.clock.advance(10)
  }
  assert.equal(custom.sent.length, 7)
  await custom.fail()
  assert.equal((await custom.state()).rows[0].phase, 'attention')
  assert.equal((await custom.state()).rows[0].count, 7)
  await custom.worker.deactivate()
  const reloaded = await custom.mount()
  assert.equal((await reloaded.request('relay.get')).rows[0].count, 7)
  await reloaded.deactivate()

  const endless = await fixture({ enabled: true, limit: 0, delay: '15' })
  for (let i = 0; i < 8; i++) {
    await endless.fail()
    assert.equal((await endless.state()).rows[0].due - endless.clock.now(), 15_000)
    await endless.clock.advance(15_000)
    await endless.clock.advance(10)
  }
  assert.equal(endless.sent.length, 8)
  await endless.fail(id, 'API Error: 402 This request requires more credits')
  assert.equal((await endless.state()).rows[0].phase, 'attention')
  assert.equal(endless.sent.length, 8)
  await endless.worker.deactivate()
})
