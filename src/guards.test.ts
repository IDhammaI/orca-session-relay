import { assert, test } from 'orca/testing'
import { fixture, id, other } from './worker-fixture'
import { defaults } from './policy'
import type { Snapshot, Update } from './protocol'

type Fixture = Awaited<ReturnType<typeof fixture>>

// 只在首次发送登记时插入动作，不能在宿主回调里等待同一个串行事务。
function duringWrite(f: Fixture, work: () => void | Promise<void>) {
  let first = true
  f.host.respond('storage.set', async () => {
    if (first) {
      first = false
      await work()
    }
    return { ok: true }
  })
}

test('宿主设置在发送登记期间变化：暂停、仅提醒、范围或重试策略均立即阻断', async () => {
  for (const [key, value] of [['enabled', false], ['mode', 'notify'], ['scope', 'selected'],
    ['delay', '180'], ['limit', 2]] as const) {
    const f = await fixture()
    await f.fail()
    duringWrite(f, () => f.orca.settings.set(key, value))
    await f.clock.advance(5000)
    assert.deepEqual(f.sent, [], key)
    const snap = await f.state()
    assert.equal(snap.config[key], value)
    assert.deepEqual(snap.rows, [])
    assert.equal(f.clock.tasks.size, 0)
  }
})

test('登记期间漏掉宿主事件、时钟前跳或回拨、末次读取异常时不发', async () => {
  for (const change of ['silent', 'late', 'early', 'broken']) {
    const f = await fixture()
    await f.fail()
    duringWrite(f, () => {
      if (change === 'silent') f.host.respond('settings.get', { settings: { ...defaults, enabled: false } })
      if (change === 'late') f.clock.time += 61_000
      if (change === 'early') f.clock.time -= 1
      if (change === 'broken') f.host.respond('settings.get', () => { throw new Error() })
    })
    await f.clock.advance(5000)
    assert.deepEqual(f.sent, [], change)
    const snap = await f.state()
    if (change === 'broken') assert.match(snap.warning, /暂停/)
    else assert.deepEqual(snap.rows, [])
  }
})

test('面板在登记过程中取消、排除或关闭监测：原按钮仍可撤销未提交给 Orca 的发送', async () => {
  for (const op of ['cancel', 'mute', 'disable'] as const) {
    const f = await fixture()
    await f.fail()
    const { rows, policyId } = await f.state()
    let action!: Promise<Snapshot>
    duringWrite(f, () => {
      action = op === 'disable'
        ? f.worker.request('relay.config', { key: 'enabled', value: false, expected: policyId })
        : f.worker.request('relay.act', { id, op, token: rows[0].token })
    })
    await f.clock.advance(5000)
    assert.deepEqual(f.sent, [], op)
    assert.deepEqual((await action).rows, [])
    assert.equal(f.clock.tasks.size, 0)
  }
})

test('仅开关通知不影响已安排的发送，快速暂停再开启也不残留失效的等待项', async () => {
  const f = await fixture()
  await f.fail()
  duringWrite(f, () => f.orca.settings.set('notify', false))
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [id])
  await f.fail(other)
  await Promise.all([f.orca.settings.set('enabled', false), f.orca.settings.set('enabled', true)])
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [id])
  assert.equal((await f.state()).rows.some(r => r.phase === 'scheduled'), false)
})

test('旧窗口不能把已变为全部自动重试的监测误开启，即便没有收到推送', async () => {
  const f = await fixture({ enabled: false, mode: 'notify', scope: 'selected' })
  const original = (await f.state()).policyId
  await f.configure({ key: 'mode', value: 'retry' })
  await f.configure({ key: 'scope', value: 'all' })
  for (const expected of [original, undefined, '']) {
    const next = await f.worker.request('relay.config', { key: 'enabled', value: true, expected } as Update)
    assert.equal(next.conflict, true)
    assert.equal(next.config.enabled, false)
    assert.equal(next.config.scope, 'all')
  }
  assert.equal(f.host.data().settings.enabled, false)
})

test('名单先增后删、worker 重启、宿主设置事件未到都使确认失效', async () => {
  for (const reason of ['list', 'restart', 'silent']) {
    const f = await fixture({ enabled: false, scope: 'selected' })
    const { policyId } = await f.state()
    let worker = f.worker
    if (reason === 'list') {
      await worker.request('relay.act', { id, op: 'select' })
      await worker.request('relay.act', { id, op: 'deselect' })
    } else if (reason === 'restart') {
      await worker.deactivate()
      worker = await f.mount()
    } else f.host.respond('settings.get', { settings: { ...defaults, scope: 'all' } })
    const snap = await worker.request('relay.config', { key: 'enabled', value: true, expected: policyId })
    assert.equal(snap.conflict, true)
    assert.equal(snap.config.enabled, false)
    assert.equal(f.host.callsOf('settings.set').length, 0)
    await worker.deactivate()
  }
})

test('写入期间宿主扩大监测范围，冲突回读会暂停，绝不按更宽的范围自动发送', async () => {
  const f = await fixture({ enabled: false, scope: 'selected' })
  let live = { ...defaults, scope: 'selected' as 'selected' | 'all' }
  f.host.respond('settings.get', () => ({ settings: { ...live } }))
  f.host.respond('settings.set', ({ value }: { value: boolean }) => {
    live = { ...live, enabled: value, scope: 'all' }
    return { ok: true }
  })
  const next = await f.configure({ key: 'enabled', value: true })
  assert.equal(next.conflict, true)
  assert.equal(next.config.enabled, false)
  assert.equal(live.enabled, false)
  await f.fail(other)
  await f.clock.advance(5000)
  assert.deepEqual(f.sent, [])
})
