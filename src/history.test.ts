import { assert, test } from 'orca/testing'
import { episodes } from './history'
import { restore } from './state'
import { fixture, id, other } from './worker-fixture'
import type { Entry, Phase, Row } from './protocol'

const item = (phase: Phase, at: number, count = 0, key = id): Entry =>
  ({ id: key, title: '同名会话', agent: 'Codex', project: '演示', reason: phase, phase, at, count })

test('旧记录按会话分开，终态切断后续轮次；同毫秒和交错事件按写入顺序展示', () => {
  const events = [
    item('scheduled', 1), item('scheduled', 2, 0, other), item('accepted', 2, 1),
    item('running', 2, 1), item('attention', 3, 1), item('skipped', 3, 1),
    item('scheduled', 3, 1), item('resolved', 4, 1, other), item('resolved', 5, 2)
  ].reverse()
  const snapshot = structuredClone(events)
  const grouped = episodes(events, [])
  assert.deepEqual(grouped.map(g => [g.latest.id, g.outcome, g.attempts, g.events.length]), [
    [id,'resolved',1,2], [other,'resolved',1,2], [id,'skipped',1,5]
  ])
  assert.deepEqual(grouped[2].events.map(e => e.phase), ['scheduled','accepted','running','attention','skipped'])
  assert.deepEqual(events, snapshot)
})

test('已归档的提醒不误标为待处理；明确编号和旧记录互不合并', () => {
  const previous = item('attention', 1)
  const entry = { ...item('attention', 1), episode: other, attempts: 0 }
  const row: Row = { ...entry, due: 0, token: 3 }
  const entries = [entry, { ...item('running', 1), episode: id }, previous]
  assert.deepEqual(episodes(entries, [row]).map(g => g.outcome), ['attention','archived','archived'])
  assert.equal(episodes(entries, [])[0].outcome, 'archived')
  assert.equal(episodes([entry], [{ ...row, episode: id }])[0].outcome, 'archived')
  assert.equal(episodes([previous, previous].map(e => ({ ...e })), [])[0].events.length, 1)
  const accepted = { ...item('accepted', 2, 2), attempts: 1, episode: other }
  assert.equal(episodes([accepted], [{ ...row, ...accepted }])[0].outcome, 'active')
  assert.equal(episodes([accepted], [])[0].attempts, 1)
  const waiting = item('scheduled', 5, 2)
  assert.equal(episodes([waiting], [{ ...waiting, token: 5, phase: 'sending', due: 15, at: 15 }])[0].outcome, 'active')
})

test('兼容无过程编号的本地历史，拒绝损坏的新增元数据', () => {
  const state = { ...restore(null), history: [item('attention', 1)] }
  assert.deepEqual(restore(state), state)
  for (const invalid of [{ episode: 'not-an-id' }, { attempts: -1 }, { attempts: 1.5 }]) {
    assert.throws(() => restore({ ...state, history: [{ ...state.history[0], ...invalid }] }))
  }
})

test('新记录跨轮核对、不重置重试策略，手工忽略不会变成成功', async () => {
  const f = await fixture()
  try {
    await f.fail()
    const start = await f.state()
    const first = start.rows[0].episode
    assert.ok(first)
    assert.equal(start.rows[0].attempts, 0)
    await f.clock.advance(5_000)
    await f.clock.advance(1)
    await f.fail(id, '等待用户确认')
    const middle = await f.state()
    assert.equal(middle.rows[0].episode, first)
    assert.equal(middle.rows[0].attempts, 1)
    await f.worker.request('relay.act', { op: 'dismiss', id, token: middle.rows[0].token })
    await f.clock.advance(1)
    await f.fail()
    const next = await f.state()
    assert.ok(next.rows[0].episode !== first)
    assert.equal(next.rows[0].count, 1)
    assert.equal(next.rows[0].attempts, 0)
    assert.equal(next.rows[0].due, f.clock.now() + 15_000)
    const grouped = episodes(next.history, next.rows)
    assert.deepEqual(grouped.map(g => [g.outcome, g.attempts]), [['active', 0], ['skipped', 1]])
    assert.equal(grouped[1].reason, '已忽略本次提醒')
    await f.worker.request('relay.clear', { through: f.clock.now() })
    await f.clock.advance(15_000)
    const after = await f.state()
    assert.equal(after.history.length, 1)
    assert.equal(after.history[0].episode, next.rows[0].episode)
    assert.equal(episodes(after.history, after.rows)[0].attempts, 1)
    assert.deepEqual(f.sent, [id, id])
  } finally {
    await f.worker.deactivate()
  }
})
