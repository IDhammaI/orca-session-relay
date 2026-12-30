import { afterEach, assert, hostError, mockHost, mount, mountWorker, test, type MockRequests, type TestPanel } from 'orca/testing'
import * as panelModule from './panel'
import * as workerModule from './worker'
import { defaults, schedule } from './policy'
import type { Action, Change, Chat, Phase, Row, Snapshot } from './protocol'

let panel: TestPanel | undefined
afterEach(async () => {
  if (!panel) return
  const p = panel
  panel = undefined
  await p.unmount()
  assert.deepEqual(p.errors, [])
  assert.deepEqual(p.warnings, [])
  assert.deepEqual(p.refusals, [])
})

const now = 1_800_000_000_000
const tab = { label: '会话监测视图' }
const power = { label: '会话监测' }
const filter = { label: '会话筛选' }
const member = (n: number) => ({ testId: 'scope-' + chat(n).id })
const button = (text: string) => ({ type: 'Button', text })
const chat = (n: number): Chat => ({
  id: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  agent: 'Codex', title: '示例 ' + n, project: '项目'
})
const row = (n: number, phase: Phase): Row => ({
  ...chat(n), phase, reason: '请求超时', count: 1, at: now - n,
  token: n, due: phase === 'scheduled' ? now + 5_000 : 0
})
function data(changes: Partial<Snapshot> = {}): Snapshot {
  return { config: { ...defaults }, delays: schedule(defaults), rows: [], history: [], muted: [], selected: [],
    revision: 1, started: now, policyId: 'test', warning: '', capacity: false, at: now, ...changes }
}

async function start(requests: MockRequests, theme: 'dark' | 'light' = 'dark') {
  panel = await mount(panelModule, { host: mockHost({ requests }), theme })
  return panel
}

test('首页默认暂停，开启前确认且可取消，设置与首页共享实际 worker 回执', async () => {
  const host = mockHost()
  const worker = await mountWorker(workerModule, { host })
  try {
    const p = panel = await mount(panelModule, { host })
    assert.equal(p.valueOf(power), false)
    await p.toggle(power)
    assert.ok(p.find({ text: /只向原会话发送/ }))
    assert.equal((await worker.request('relay.get')).config.enabled, false)
    await p.press(button('取消'))
    assert.equal(p.valueOf(power), false)
    await p.toggle(power)
    await p.press(button('开启重试'))
    assert.equal(p.valueOf(power), true)
    assert.equal(host.data().settings.enabled, true)
    await p.press(button('设置'))
    assert.equal(p.valueOf(power), true)
    await p.toggle(power)
    await p.press(button('返回'))
    assert.equal(p.valueOf(power), false)
    assert.equal(host.data().settings.enabled, false)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('重试设置、通知和两种模式，切回自动发送需确认', async () => {
  let snap = data()
  const changes: Change[] = []
  const p = await start({
    'relay.get': snap,
    'relay.config': change => {
      changes.push(change)
      const config = { ...snap.config, [change.key]: change.value }
      return snap = { ...snap, config, delays: schedule(config), revision: snap.revision + 1 }
    }
  }, 'light')
  await p.press(button('设置'))
  const mode = { label: '中断处理方式' }
  const limit = { label: '重试上限' }
  const delay = { label: '重试间隔' }
  assert.equal(p.valueOf(limit), '3')
  await p.select(limit, '5')
  for (const text of ['5 秒', '15 秒', '30 秒', '1 分钟', '2 分钟']) assert.ok(p.find({ text }))
  await p.select(delay, '180')
  assert.ok(p.find({ text: '每次等待 3 分钟 · 最多重试 5 次' }))
  await p.select(mode, 'notify')
  assert.equal(p.find(limit)?.disabled, true)
  assert.equal(p.find(delay)?.disabled, true)
  await p.toggle({ label: '桌面通知' })
  await p.toggle(power)
  await p.press(button('开启提醒'))
  await p.select(mode, 'retry')
  await p.press(button('取消'))
  assert.equal(p.valueOf(mode), 'notify')
  await p.select(mode, 'retry')
  await p.press(button('开启重试'))
  assert.equal(p.valueOf(delay), '180')
  assert.equal(p.find(limit)?.disabled, false)
  assert.deepEqual(changes.map(c => c.key), ['limit', 'delay', 'mode', 'notify', 'enabled', 'mode'])
  assert.deepEqual(snap.config, { enabled: true, scope: 'all', limit: 5, mode: 'retry', delay: '180', notify: false })
})

test('首页按实际策略展示 1～5 次重试，固定间隔只显示一行，仅提醒不显示步骤', async () => {
  const p = await start({ 'relay.get': data() })
  for (let limit = 1; limit <= 5; limit++) {
    const config = { ...defaults, enabled: true, limit }
    await p.post('relay.changed', data({ revision: limit + 1, config, delays: schedule(config) }))
    if (limit === 1) assert.ok(p.find({ text: '等待 5 秒后重试 1 次' }))
    assert.equal(p.findAll({ text: /^第 \d 次$/ }).length, limit === 1 ? 0 : limit)
  }
  assert.ok(p.find({ text: '2 分钟' }))
  const fixed = { ...defaults, delay: '180' as const, limit: 5, enabled: true }
  await p.post('relay.changed', data({ revision: 7, config: fixed, delays: schedule(fixed) }))
  assert.equal(p.findAll({ text: /3 分钟/ }).length, 1)
  assert.ok(p.find({ text: '每次等待 3 分钟 · 最多重试 5 次' }))
  await p.post('relay.changed', data({ revision: 8, config: { ...fixed, mode: 'notify', notify: false } }))
  assert.equal(p.find({ text: /3 分钟|原会话重试|第 \d 次/ }), null)
  assert.ok(p.find({ text: /仅在面板显示，不自动发送消息/ }))
  await p.press(button('调整策略'))
  assert.equal(p.valueOf({ label: '中断处理方式' }), 'notify')
})

test('外部设置更新会撤销旧确认，过期推送被忽略，worker 重启可从低版本继续', async () => {
  const base = data({ revision: 9 })
  const p = await start({ 'relay.get': base })
  await p.toggle(power)
  const next = data({ revision: 10, config: { ...defaults, mode: 'notify' } })
  await p.post('relay.changed', next)
  assert.equal(p.find(button('开启重试')), null)
  await p.post('relay.changed', base)
  await p.press({ label: '刷新面板' })
  assert.ok(p.find({ text: /仅提醒 · 面板和桌面/ }))
  await p.post('relay.changed', data({ started: now + 1, config: { ...defaults, enabled: true } }))
  await p.post('relay.changed', next)
  assert.equal(p.valueOf(power), true)
})

test('设置写入未生效不会显示保存成功，需刷新后再操作', async () => {
  const p = await start({ 'relay.get': data(), 'relay.config': data() })
  await p.press(button('设置'))
  await p.toggle({ label: '桌面通知' })
  assert.ok(p.find({ text: /变更未生效/ }))
  assert.equal(p.find(power)?.disabled, true)
  assert.equal(p.find({ text: '设置已保存' }), null)
  await p.press(button('刷新核对'))
  assert.equal(p.find(power)?.disabled, false)
  assert.equal(p.valueOf({ label: '桌面通知' }), true)
})

test('动态按优先级显示，取消和处理携带原任务编号，不影响其他会话', async () => {
  const rows = [row(1, 'running'), row(2, 'scheduled'), row(3, 'attention'), row(4, 'sending'), row(5, 'accepted')]
  let snap = data({ rows, config: { ...defaults, enabled: true } })
  const sent: Action[] = []
  const p = await start({
    'relay.get': snap,
    'relay.act': action => {
      sent.push(action)
      return snap = { ...snap, revision: snap.revision + 1, rows: snap.rows.filter(r => r.id !== action.id) }
    }
  })
  assert.deepEqual(p.findAll({ type: 'ListItem' }).map(i => i.key), [3, 2, 4, 5, 1].map(n => chat(n).id))
  assert.ok(p.find({ text: '等待原会话响应' }))
  assert.ok(p.find({ type: 'RelativeTime' }))
  await p.press(button('取消重试'))
  await p.press(button('忽略本次提醒'))
  assert.deepEqual(sent, [{ id: chat(2).id, token: 2, op: 'cancel' }, { id: chat(3).id, token: 3, op: 'dismiss' }])
  assert.equal(p.findAll({ type: 'ListItem' }).length, 3)
})

test('按需读取会话，跨页搜索，同名区分，切换主题和进出设置不丢筛选', async () => {
  const chats = Array.from({ length: 300 }, (_, i) => chat(i + 1))
  chats[0].title = chats[1].title
  chats[2].title = '很长的标题'.repeat(19)
  let calls = 0
  const actions: Action[] = []
  let snap = data({ muted: [chat(400).id] })
  const p = await start({
    'relay.get': snap,
    'relay.sessions': () => { calls++; return { chats, truncated: true } },
    'relay.act': action => {
      actions.push(action)
      const muted = action.op === 'mute' ? [...snap.muted, action.id] : snap.muted.filter(id => id !== action.id)
      return snap = { ...snap, revision: snap.revision + 1, muted }
    }
  })
  assert.equal(calls, 0)
  await p.select(tab, 'sessions')
  assert.equal(calls, 1)
  assert.equal(p.findAll({ type: 'ListItem' }).length, 40)
  assert.ok(p.find({ text: /#000002/ }))
  assert.ok(p.find({ text: /最近的部分聊天/ }))
  await p.press(button('下一页'))
  assert.ok(p.find({ text: '示例 41' }))
  await p.type({ label: '搜索会话' }, '示例 300')
  assert.equal(p.findAll({ type: 'ListItem' }).length, 1)
  assert.equal(p.valueOf(member(300)), true)
  await p.toggle(member(300))
  assert.equal(p.valueOf(member(300)), false)
  await p.select(filter, 'listed')
  await p.press(button('设置'))
  await p.emit('theme', { colorScheme: 'light' })
  await p.press(button('返回'))
  assert.equal(p.valueOf({ label: '搜索会话' }), '示例 300')
  assert.equal(p.valueOf(filter), 'listed')
  await p.toggle(member(300))
  assert.ok(p.find({ label: '没有匹配的会话' }))
  await p.press(button('清除搜索'))
  assert.ok(p.find({ text: /未列出的会话/ }))
  await p.toggle(member(400))
  assert.deepEqual(actions, [
    { op: 'mute', id: chat(300).id }, { op: 'unmute', id: chat(300).id }, { op: 'unmute', id: chat(400).id }
  ])
  assert.ok(p.find({ label: '没有暂停的会话' }))
})

test('清空记录需确认，按点击时的时间截断，保留之后的新记录和当前任务', async () => {
  const first = data({ history: [row(1, 'resolved'), row(2, 'skipped')], rows: [row(4, 'attention')] })
  const latest = { ...first, revision: 2, history: [{ ...row(3, 'resolved'), at: now }, ...first.history] }
  const calls: number[] = []
  const p = await start({
    'relay.get': first,
    'relay.clear': ({ through }) => {
      calls.push(through)
      return { ...latest, revision: 3, history: latest.history.filter(item => item.at > through) }
    }
  })
  await p.select(tab, 'history')
  await p.type({ label: '搜索记录' }, '示例 2')
  assert.equal(p.findAll({ type: 'ListItem' }).length, 1)
  await p.press(button('清空记录'))
  await p.press(button('取消'))
  assert.deepEqual(calls, [])
  await p.press(button('清空记录'))
  await p.post('relay.changed', latest)
  await p.press(button('确认清空'))
  assert.deepEqual(calls, [now - 1])
  await p.press(button('清除搜索'))
  assert.ok(p.find({ text: '示例 3' }))
  await p.select(tab, 'inbox')
  assert.ok(p.find({ text: '示例 4' }))
})

test('初始化和目录读取失败可重试，不把失败显示成空列表', async () => {
  let attempts = 0, lists = 0
  const p = await start({
    'relay.get': () => {
      if (!attempts++) throw hostError('unavailable')
      return data()
    },
    'relay.sessions': () => {
      if (!lists++) throw hostError('timeout')
      return { chats: [chat(1)], truncated: false }
    }
  })
  assert.ok(p.find({ label: '无法读取监测状态' }))
  await p.press(button('重新加载'))
  await p.select(tab, 'sessions')
  assert.ok(p.find({ label: '无法读取本机会话' }))
  await p.press(button('重试'))
  assert.ok(p.find({ text: '示例 1' }))
  assert.equal(lists, 2)
})

test('队列满、存储故障、未知回执时不会显示虚假成功', async () => {
  const snap = data({ rows: [row(1, 'attention')], capacity: true })
  const p = await start({ 'relay.get': snap, 'relay.act': () => { throw hostError('timeout') } })
  assert.ok(p.find({ text: /恢复队列已满/ }))
  await p.press(button('忽略本次提醒'))
  assert.ok(p.find({ text: /未能确认操作结果/ }))
  await p.press(button('刷新核对'))
  await p.post('relay.changed', { ...snap, revision: 2, warning: '记录保存失败' })
  assert.equal(p.find(button('忽略本次提醒'))?.disabled, true)
  await p.press(button('设置'))
  for (const label of ['会话监测', '监测范围', '桌面通知', '中断处理方式', '重试上限', '重试间隔']) {
    assert.equal(p.find({ label })?.disabled, true)
  }
})

test('选择范围后空名单不监测，从管理名单加入、筛选和移出指定会话', async () => {
  const host = mockHost({ requests: { 'relay.sessions': { chats: [chat(1), chat(2)], truncated: false } } })
  const worker = await mountWorker(workerModule, { host })
  try {
    const p = panel = await mount(panelModule, { host })
    await p.press(button('设置'))
    const scope = { label: '监测范围' }
    await p.select(scope, 'selected')
    assert.equal(host.data().settings.scope, 'selected')
    await p.press(button('返回'))
    assert.ok(p.find({ label: '还没选择会话' }))
    assert.equal(p.find(button('管理名单')), null)
    await p.press(button('选择会话'))
    assert.equal(p.valueOf(member(1)), false)
    await p.toggle(member(1))
    assert.equal(p.valueOf(member(1)), true)
    assert.deepEqual((await worker.request('relay.get')).selected, [chat(1).id])
    await p.select(filter, 'listed')
    assert.equal(p.findAll({ type: 'ListItem' }).length, 1)
    await p.press(button('设置'))
    await p.press(button('管理名单'))
    assert.equal(p.valueOf(tab), 'sessions')
    assert.equal(p.findAll({ type: 'ListItem' }).length, 2)
    await p.toggle(power)
    assert.ok(p.find({ text: /只监测已选的 1 个/ }))
    await p.press(button('开启重试'))
    await p.toggle(member(1))
    assert.deepEqual((await worker.request('relay.get')).selected, [])
    await p.select(scope, 'all')
    await p.press(button('取消'))
    assert.equal(p.valueOf(scope), 'selected')
    await p.select(scope, 'all')
    await p.press(button('切换范围'))
    assert.equal(p.valueOf(scope), 'all')
    await p.toggle(member(2))
    assert.deepEqual((await worker.request('relay.get')).muted, [chat(2).id])
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('会话目录暂不可用时，仍可按已保存的 ID 移出白名单', async () => {
  const id = chat(5).id
  const snap = data({ config: { ...defaults, scope: 'selected' }, selected: [id] })
  const ops: Action[] = []
  const p = await start({
    'relay.get': snap,
    'relay.sessions': () => { throw hostError('unavailable') },
    'relay.act': action => {
      ops.push(action)
      return { ...snap, selected: [], revision: 2 }
    }
  })
  await p.select(tab, 'sessions')
  assert.ok(p.find({ text: /未列出的会话 · 00000005/ }))
  assert.equal(p.valueOf(member(5)), true)
  await p.toggle(member(5))
  assert.deepEqual(ops, [{ id, op: 'deselect' }])
  assert.equal(p.find(member(5)), null)
  assert.ok(p.find(button('重试')))
})

test('等待用户确认时另一面板修改名单会撤销旧确认', async () => {
  const snap = data({ config: { ...defaults, enabled: true }, selected: [chat(1).id] })
  const p = await start({ 'relay.get': snap })
  await p.press(button('设置'))
  await p.select({ label: '监测范围' }, 'selected')
  assert.ok(p.find(button('切换范围')))
  await p.post('relay.changed', { ...snap, revision: 2, policyId: 'changed', selected: [chat(2).id] })
  assert.equal(p.find(button('切换范围')), null)
  assert.equal(p.valueOf({ label: '监测范围' }), 'all')
  assert.ok(p.find({ text: /状态已更新/ }))
})

test('一个范围切换只显示一次确认，保留原列表、搜索和当前标签，切页则撤销', async () => {
  const snap = data({ config: { ...defaults, enabled: true }, rows: [row(3,'scheduled')] })
  const p = await start({ 'relay.get': snap, 'relay.sessions': { chats: [chat(1),chat(2)], truncated: false } })
  await p.select(tab, 'sessions')
  await p.type({ label: '搜索会话' }, '示例 2')
  await p.select({ label: '监测范围' }, 'selected')
  assert.equal(p.valueOf(tab), 'sessions')
  assert.equal(p.findAll(button('切换范围')).length, 1)
  assert.ok(p.find({ text: /将取消 1 个等待中的重试/ }))
  assert.ok(p.find({ text: /名单为空/ }))
  assert.equal(p.find(member(2))?.disabled, true)
  assert.equal(p.find({ text: /请先暂停其他/ }), null)
  await p.press(button('取消'))
  assert.equal(p.valueOf({ label: '搜索会话' }), '示例 2')
  assert.equal(p.find(member(2))?.disabled, false)
  await p.select({ label: '监测范围' }, 'selected')
  await p.select(tab, 'history')
  assert.equal(p.find(button('切换范围')), null)
  assert.ok(p.find({ label: '暂无恢复记录' }))
  await p.press(button('查看动态'))
  assert.equal(p.valueOf(tab), 'inbox')
})

test('目录刷新失败保留上次成功的列表，重试后换成新数据', async () => {
  let reads = 0
  const p = await start({
    'relay.get': data(),
    'relay.sessions': () => {
      if (++reads === 2) throw hostError('timeout')
      return { chats: [chat(reads)], truncated: false }
    }
  })
  await p.select(tab, 'sessions')
  await p.select(tab, 'inbox')
  await p.select(tab, 'sessions')
  assert.ok(p.find({ label: '无法读取本机会话' }))
  assert.ok(p.find({ text: '示例 1' }))
  await p.press(button('重试'))
  assert.ok(p.find({ text: '示例 3' }))
  assert.equal(p.find({ text: '示例 1' }), null)
  assert.equal(p.find({ label: '无法读取本机会话' }), null)
})

test('确认携带发起时的策略版本，后台拒绝时展示实际设置并要求重新确认', async () => {
  const before = data({ config: { ...defaults, mode: 'notify', scope: 'selected' } })
  const after = data({ revision: 2, policyId: 'new' })
  let expected = ''
  const p = await start({
    'relay.get': before,
    'relay.config': change => {
      expected = change.expected
      return { ...after, conflict: true }
    }
  })
  await p.toggle(power)
  await p.press(button('开启提醒'))
  assert.equal(expected, before.policyId)
  assert.equal(p.valueOf(power), false)
  assert.ok(p.find({ text: /请核对后重新确认/ }))
  assert.equal(p.find({ text: '已开启监测' }), null)
  await p.toggle(power)
  assert.ok(p.find(button('开启重试')))
})

test('单项提醒不挤掉活动与策略；查看详情仅在面板显示，忽略只操作对应任务', async () => {
  const task = row(1, 'attention')
  const done = row(2, 'resolved')
  const first = data({ rows: [task], history: [task, done], config: { ...defaults, enabled: true } })
  const request: Action[] = []
  const p = await start({
    'relay.get': first,
    'relay.act': action => {
      request.push(action)
      return { ...first, revision: 2, rows: [], history: [{ ...task, phase: 'skipped' as const }, ...first.history] }
    }
  })
  assert.ok(p.find({ text: '监测中' }))
  assert.equal(p.find({ text: /状态更新/ }), null)
  assert.equal(p.findAll({ text: task.title }).length, 1)
  assert.ok(p.find({ text: '最近活动' }))
  assert.ok(p.find({ text: done.title }))
  assert.ok(p.find({ text: '重试策略' }))
  await p.press(button('会话详情'))
  assert.equal(p.valueOf({ label: '会话 ID' }), task.id)
  assert.ok(p.find(button('暂停此会话监测')))
  assert.deepEqual(request, [])
  await p.press(button('忽略本次提醒'))
  assert.deepEqual(request, [{ id: task.id, op: 'dismiss', token: task.token }])
  assert.ok(p.find({ text: '已忽略本次提醒' }))
  assert.equal(p.find({ label: '会话 ID' }), null)
  await p.press(button('查看记录'))
  assert.equal(p.valueOf(tab), 'history')
  assert.equal(p.findAll({ type: 'ListItem' }).length, 2)
})

test('历史按过程搜索中间原因、展开看顺序，过滤结果不缩小清空范围', async () => {
  const history = [
    { ...row(1,'resolved'), at: now, reason: '原请求已完成' },
    { ...row(1,'running'), at: now - 1, reason: '正在处理' },
    { ...row(1,'scheduled'), at: now - 2, reason: '连接中断', count: 0 },
    { ...row(1,'skipped'), at: now - 3, reason: '已取消本次重试', count: 0 }
  ]
  const snap = data({ history })
  const p = await start({ 'relay.get': snap })
  await p.select(tab, 'history')
  assert.ok(p.find({ text: '2 次恢复 · 4 条事件' }))
  assert.equal(p.findAll({ text: '示例 1' }).length, 2)
  const type = { label: '筛选结果' }
  await p.select(type, 'resolved')
  await p.type({ label: '搜索记录' }, '正在处理')
  assert.ok(p.find({ text: '1 次恢复 · 3 条事件' }))
  assert.ok(p.find({ text: /重试 1 次 · 连接中断/ }))
  await p.press({ label: '展开过程 · 示例 1' })
  assert.ok(p.find({ text: '正在处理' }))
  assert.ok(p.find({ text: '原请求已完成' }))
  await p.post('relay.changed', { ...snap, revision: 2, history: [row(2,'skipped'), ...history] })
  assert.ok(p.find({ label: '收起过程 · 示例 1' }))
  await p.press(button('清空记录'))
  assert.ok(p.find({ text: /全部 5 条事件，包括搜索和筛选范围外/ }))
  await p.press(button('取消'))
  await p.select(type, 'skipped')
  assert.ok(p.find({ label: '没有匹配的记录' }))
  await p.press(button('清除搜索'))
  assert.ok(p.find({ text: '2 次恢复 · 2 条事件' }))
  await p.select(type, 'attention')
  await p.press(button('查看全部'))
  assert.equal(p.findAll({ type: 'ListItem' }).length, 3)
})

test('39 个本机会话无需翻页，满额名单只能释放，未选择范围的名单不会影响开关', async () => {
  const chats = Array.from({ length: 39 }, (_, i) => chat(i + 1))
  const selected = [chat(2).id]
  const muted = Array.from({ length: 300 }, (_, i) => chat(i ? i + 100 : 1).id)
  const base = data({ muted, selected })
  const p = await start({ 'relay.get': base, 'relay.sessions': { chats, truncated: false } })
  await p.select(tab, 'sessions')
  assert.ok(p.find({ text: /名单已满/ }))
  assert.ok(p.find({ text: /开关只调整名单/ }))
  assert.equal(p.find(member(1))?.disabled, false)
  assert.equal(p.valueOf(member(1)), false)
  assert.equal(p.find(member(2))?.disabled, true)
  assert.equal(p.find(member(2))?.props.checked, true)
  await p.post('relay.changed', { ...base, revision: 2, config: { ...defaults, scope: 'selected' } })
  assert.equal(p.find(button('下一页')), null)
  assert.equal(p.findAll({ type: 'ListItem' }).length, 39)
  assert.equal(p.valueOf(member(1)), false)
  assert.equal(p.valueOf(member(2)), true)
  assert.equal(p.find(member(2))?.disabled, false)
  await p.select(filter, 'listed')
  assert.equal(p.findAll({ type: 'ListItem' }).length, 1)
  assert.equal(p.valueOf(member(2)), true)
})

test('满队列、双名单和长中文标题不超过面板消息上限，可展开全部 80 条事件', async () => {
  const make = (n: number): Row => ({
    ...row(n, 'attention'), title: '题'.repeat(96), project: '项'.repeat(80), agent: '助'.repeat(32),
    reason: '因'.repeat(80), episode: chat(n + 800).id, attempts: 3, token: now + n
  })
  const rows = Array.from({ length: 96 }, (_, i) => make(i + 1))
  const history = Array.from({ length: 80 }, (_, i) =>
    ({ ...rows[0], phase: i ? 'running' as const : 'attention' as const, at: rows[0].at - i }))
  const list = Array.from({ length: 300 }, (_, i) => chat(i + 100).id)
  const snap = data({ rows, history, capacity: true, muted: list, selected: list })
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
  assert.ok(bytes(snap) < 256 * 1024)
  const p = await start({ 'relay.get': snap })
  assert.equal(p.findAll({ type: 'ListItem' }).length, 5)
  await p.press(button('下一页'))
  assert.ok(p.find({ testId: rows[5].id }))
  await p.select(tab, 'history')
  assert.ok(p.find({ text: '1 次恢复 · 80 条事件' }))
  await p.press({ label: /^展开过程/ })
  assert.equal(p.findAll({ text: '运行中' }).length, 79)
  assert.ok(bytes(p.tree()) < 512 * 1024)
})

test('侧栏支持选择无限重试与输入 1～999 自定义重试次数', async () => {
  let snap = data()
  const changes: Change[] = []
  const p = await start({
    'relay.get': snap,
    'relay.config': change => {
      changes.push(change)
      const config = { ...snap.config, [change.key]: change.value }
      return snap = { ...snap, config, delays: schedule(config), revision: snap.revision + 1 }
    }
  })
  await p.press(button('设置'))
  const limit = { label: '重试上限' }
  const delay = { label: '重试间隔' }
  await p.select(limit, '0')
  assert.ok(p.find({ text: '第 6 次起每次等待 2 分钟 · 无限重试' }))
  await p.select(delay, '15')
  assert.ok(p.find({ text: '每次等待 15 秒 · 无限重试' }))
  await p.toggle(power)
  assert.ok(p.find({ text: /不限重试次数/ }))
  await p.press(button('取消'))

  await p.select(limit, 'custom')
  const customInput = { label: '自定义次数（1～999，0 为无限）' }
  await p.type(customInput, 'abc', { replace: true })
  assert.equal(p.find(customInput)?.props.invalid, true)
  assert.equal(p.find(button('应用'))?.disabled, true)
  await p.type(customInput, '25', { replace: true })
  assert.equal(p.find(customInput)?.props.invalid, false)
  assert.equal(p.find(button('应用'))?.disabled, false)
  await p.press(button('应用'))
  assert.equal(snap.config.limit, 25)
  assert.equal(p.valueOf(limit), 'custom')
  assert.ok(p.find({ text: '每次等待 15 秒 · 最多重试 25 次' }))
  await p.type(customInput, '120', { replace: true, submit: true })
  assert.equal(snap.config.limit, 120)
  assert.ok(p.find({ text: '每次等待 15 秒 · 最多重试 120 次' }))
  assert.deepEqual(changes.map(c => [c.key, c.value]), [['limit', 0], ['delay', '15'], ['limit', 25], ['limit', 120]])
})
