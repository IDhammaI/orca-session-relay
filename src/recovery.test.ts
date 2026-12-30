import { assert, test } from 'orca/testing'
import { fixture, id, other, pane } from './worker-fixture'
import { backend, type Incident, type Receipt, type Outcome } from './cli'
import { classify } from './policy'
import { activeLifetime, attentionLifetime } from './tracking'
import { maxActive } from './state'
import { maxParallel } from './slots'

const keyAt = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')

test('更新时间变动和无轮次重投不能重复发送，清空历史、撤销、重启后也一样', async () => {
  for (const result of ['accepted', 'unknown', 'refused', 'cancel'] as const) {
    const f = await fixture()
    if (result === 'unknown' || result === 'refused') {
      f.api.send = async key => { f.sent.push(key); return result }
    }
    await f.fail()
    const first = f.event()
    if (result === 'cancel') {
      const token = (await f.state()).rows[0].token
      await f.worker.request('relay.act', { op: 'cancel', token, id })
    }
    await f.clock.advance(5000)
    const expected = result === 'cancel' ? [] : [id]
    assert.deepEqual(f.sent, expected)
    await f.worker.request('relay.clear', { through: f.clock.now() })
    for (const mainAgent of [undefined, first.mainAgent, undefined]) {
      f.incidents.get(id)!.target.updated = f.clock.now()
      await f.emit(f.event(id, { mainAgent }))
      await f.clock.advance(30_000)
    }
    await f.worker.deactivate()
    const next = await f.mount()
    await f.clock.advance(200_000)
    f.incidents.get(id)!.target.updated = f.clock.now()
    await next.emit('agent.status.changed', f.event(id, { mainAgent: undefined }))
    await f.clock.advance(60_000)
    assert.deepEqual(f.sent, expected, result)
    assert.equal((await next.request('relay.get')).rows.some(row => row.phase === 'scheduled'), false)
    await next.deactivate()
  }
})

test('没有主代理轮次时先只提醒，明确出现新的 working → done 才能继续', async () => {
  const f = await fixture()
  f.incidents.set(id, { target: f.target(), failure: classify('HTTP 503') })
  await f.emit(f.event(id, { mainAgent: undefined }))
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [])
  assert.equal((await f.state()).rows[0].phase, 'attention')
  await f.emit(f.event(id, { state: 'working', mainAgent: undefined }))
  await f.clock.advance(100)
  f.incidents.get(id)!.target.updated = f.clock.now()
  await f.emit(f.event(id, { mainAgent: undefined }))
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [id])
})

test('等待期间有明确的新故障，重排新任务，旧按钮与迟到事件不得取消新任务', async () => {
  const f = await fixture()
  await f.fail()
  const token = (await f.state()).rows[0].token
  const old = f.event()
  await f.clock.advance(4000)
  await f.fail(id, '请求超时')
  const row = (await f.state()).rows[0]
  assert.notEqual(row.token, token)
  assert.equal(row.due, f.clock.now() + 5000)
  await assert.rejects(f.worker.request('relay.act', { op: 'cancel', token, id }))
  await f.clock.advance(1000)
  await f.emit({ ...old, receivedAt: f.clock.now() })
  assert.deepEqual(f.sent, [])
  await f.clock.advance(4000)
  assert.deepEqual(f.sent, [id])
})

test('120 个会话突发时最多并行 4 个核对，取消未启动任务不会读取或发送', async () => {
  const f = await fixture()
  let active = 0, peak = 0, release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const inspect = f.api.inspect
  f.api.inspect = async (key, paneKey) => {
    peak = Math.max(peak, ++active)
    await hold
    active--
    return inspect(key, paneKey)
  }
  const work = Promise.all(Array.from({ length: 120 }, (_, i) => f.fail(keyAt(i + 1))))
  await f.worker.request('relay.act', { id: keyAt(12), op: 'mute' })
  assert.equal(peak, maxParallel)
  release()
  await work
  assert.equal(peak, 4)
  assert.equal(f.checks.includes(keyAt(12)), false)
  assert.ok((await f.state()).rows.length <= maxActive)
  await f.configure({ key: 'enabled', value: false })
  await f.clock.advance(30_000)
  assert.deepEqual(f.sent, [])
})

test('同会话核对只能串行，挂起时合并到最新轮次', async () => {
  const f = await fixture()
  let finish!: (value: Incident | null) => void
  let calls = 0
  f.api.inspect = async () => {
    calls++
    if (calls === 1) return new Promise(resolve => { finish = resolve })
    return f.incidents.get(id) ?? null
  }
  const events = [f.fail()]
  for (let n = 1; n < 30; n++) {
    await f.clock.advance(10)
    events.push(f.fail())
  }
  assert.equal(calls, 1)
  finish(null)
  await Promise.all(events)
  assert.equal(calls, 2)
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [id])
})

test('96 个已接收任务没有后续状态，超时全部释放并允许第 97 个会话排队', async () => {
  const f = await fixture()
  for (let n = 1; n <= maxActive; n++) await f.fail(keyAt(n))
  await f.clock.advance(5000)
  const full = await f.state()
  assert.equal(full.capacity, true)
  assert.ok(full.rows.every(r => r.phase === 'accepted'))
  await f.clock.advance(24 * 60 * 60_000)
  const free = await f.state()
  assert.equal(free.capacity, false)
  assert.deepEqual(free.rows, [])
  assert.equal(f.clock.tasks.size, 0)
  assert.equal(f.sent.length, maxActive)
  await f.fail(keyAt(maxActive + 1))
  assert.equal((await f.state()).rows[0].phase, 'scheduled')
})

test('原请求只读核验：仍在处理时有限复查；只有 done + success 才记完成', async () => {
  for (const final of ['success', 'failed', 'unproven', 'pending'] as const) {
    const f = await fixture()
    const calls: string[][] = []
    f.api.wait = async (key, requestId) => {
      calls.push([key, requestId])
      return calls.length === 1 ? 'pending' : final
    }
    await f.fail()
    await f.clock.advance(5000)
    for (const ms of [15_000, 45_000, 240_000, 540_000, 60_000]) await f.clock.advance(ms)
    assert.equal(calls.length, final === 'pending' ? 4 : 2)
    assert.ok(calls.every(([key, requestId]) => key === id && requestId === other))
    assert.deepEqual(f.sent, [id])
    const snap = await f.state()
    assert.deepEqual(snap.rows, [])
    assert.equal(snap.history[0].phase, final === 'success' ? 'resolved' : 'skipped')
    assert.equal(f.host.callsOf('notifications.show').length, final === 'success' ? 0 : 1)
    assert.equal(f.clock.tasks.size, 0)
    assert.equal(JSON.stringify(f.host.data().storage).includes(other), false)
    assert.equal(JSON.stringify(f.worker.posts).includes(other), false)
  }
})

test('working 比接收回执早仍会按请求号核验，重复 working 不延长时限', async () => {
  const f = await fixture()
  let send!: (result: Receipt) => void, started!: () => void
  const inFlight = new Promise<void>(resolve => { started = resolve })
  f.api.send = () => new Promise(resolve => { send = resolve; started() })
  const requests: string[] = []
  f.api.wait = async (_, requestId) => { requests.push(requestId); return 'pending' }
  await f.fail()
  const sending = f.clock.advance(5000)
  await inFlight
  await f.emit(f.event(id, { state: 'working', mainAgent: undefined }))
  send({ status: 'accepted', requestId: other })
  await sending
  assert.equal((await f.state()).rows[0].phase, 'running')
  await f.clock.advance(15_000)
  assert.deepEqual(requests, [other])
  await f.emit(f.event(id, { state: 'working', mainAgent: undefined }))
  await f.clock.advance(activeLifetime - 15_000)
  assert.deepEqual((await f.state()).rows, [])
  assert.equal(f.clock.tasks.size, 0)
})

test('复核中收到终态或移出范围，迟到回执不能改写新状态', async () => {
  for (const action of ['success', 'cancellation', 'mute', 'disable', 'dispose']) {
    const f = await fixture()
    let finish!: (result: Outcome) => void
    f.api.wait = () => new Promise(resolve => { finish = resolve })
    await f.fail()
    await f.clock.advance(5000)
    const pending = f.clock.advance(15_000)
    let settling: Promise<unknown> | undefined
    if (action === 'dispose') await f.worker.deactivate()
    else if (action === 'disable') await f.configure({ key: 'enabled', value: false })
    else if (action === 'mute') await f.worker.request('relay.act', { id, op: 'mute' })
    else if (action === 'cancellation') await f.emit(f.event(id, { mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: f.clock.now() } }))
    else {
      f.incidents.delete(id)
      settling = f.emit(f.event(id, { mainAgent: { state: 'done', outcome: 'success', stateStartedAt: f.clock.now() } }))
    }
    if (action !== 'dispose' && action !== 'success') assert.deepEqual((await f.state()).rows, [])
    finish('unproven')
    await Promise.all([pending, settling])
    if (action === 'success') {
      const snap = await f.state()
      assert.deepEqual(snap.rows, [])
      assert.equal(snap.history[0]?.phase, 'resolved')
    }
    const count = f.worker.posts.length
    await f.clock.advance(activeLifetime)
    assert.equal(f.worker.posts.length, count, action)
    assert.equal(f.host.callsOf('notifications.show').length, 0)
    assert.equal(f.clock.tasks.size, 0)
  }
})

test('不可恢复项保留六小时；重启不会延长保留期；过期不重放', async () => {
  const f = await fixture()
  await f.fail(id, '等待用户确认')
  await f.clock.advance(attentionLifetime / 2)
  await f.worker.deactivate()
  const next = await f.mount()
  await f.clock.advance(attentionLifetime / 2 - 1)
  assert.equal((await next.request('relay.get')).rows[0].phase, 'attention')
  await f.clock.advance(1)
  assert.deepEqual((await next.request('relay.get')).rows, [])
  assert.deepEqual(f.sent, [])
  await next.deactivate()
})

test('CLI 验证请求号、目标与最终结果，拒绝未知或不匹配的回执', async () => {
  const args: string[][] = []
  for (const [status, outcome, expected] of [
    ['done', 'success', 'success'], ['done', 'failure', 'failed'], ['done', undefined, 'failed'],
    ['timed_out', undefined, 'pending'], ['unproven', 'success', 'unproven'], ['refused', '', 'unproven'],
    ['fenced', 'success', 'unproven']
  ]) {
    const api = backend(async a => { args.push(a); return { requestId: other, status, outcome } })
    assert.equal(await api.wait(id, other), expected)
  }
  assert.deepEqual(args[0], ['wait', other, '--timeout', '1'])
  const wrong = backend(async () => ({ status: 'done', outcome: 'success', requestId: id }))
  assert.equal(await wrong.wait(id, other), 'unproven')
  const bad = backend(async () => ({ status: 'accepted', orcaSessionId: id, requestId: '--bad' }))
  assert.equal(await bad.send(id), 'unknown')
  assert.equal(await bad.wait(id, '--bad'), 'unproven')
})

test('新故障核对中又更改策略，旧回执不再生效且原位置到期释放', async () => {
  const f = await fixture()
  await f.fail()
  await f.clock.advance(5000)
  await f.clock.advance(100)
  let finish!: (result: Incident | null) => void
  f.api.inspect = () => new Promise(resolve => { finish = resolve })
  const inspecting = f.fail()
  await f.configure({ key: 'delay', value: '60' })
  finish(f.incidents.get(id)!)
  await inspecting
  await f.clock.advance(activeLifetime)
  assert.deepEqual(f.sent, [id])
  assert.deepEqual((await f.state()).rows, [])
  assert.equal(f.clock.tasks.size, 0)
})

test('CLI 只读取唯一的本机聊天末帧，结构化代码与正文冲突时保守处理，不返回原始内容', async () => {
  const place = { kind: 'chat', hostId: 'local', state: 'done', agent: 'codex', orcaSessionId: id,
    paneKey: pane(id), updatedAt: 1_800_000_000_000, worktreeId: 'demo' }
  const inspect = (error: object) => backend(async ([kind]) => kind === 'show'
    ? { kind: 'chat', orcaSessionId: id, places: [place] }
    : { kind: 'chat', orcaSessionId: id, agent: 'codex', state: 'done', entries: [{ kind: 'error', error }] }
  ).inspect(id, pane(id))
  const incident = await inspect({ status: 503, message: 'mock payload only' })
  assert.equal(incident?.failure.retry, true)
  assert.equal(JSON.stringify(incident).includes('mock payload only'), false)
  assert.equal((await inspect({ status: 401, message: 'HTTP 503' }))?.failure.retry, true)
  assert.equal((await inspect({ status: 503, message: '等待用户确认' }))?.failure.retry, false)
  assert.equal((await inspect({ code: 'ECONNRESET', message: '已取消' }))?.failure.retry, false)
  const f = await fixture()
  const first = await inspect({ status: 503, message: 'first' })
  const second = await inspect({ status: 503, message: 'second' })
  f.incidents.set(id, first!)
  await f.emit(f.event())
  f.incidents.set(id, second!)
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [])
})
