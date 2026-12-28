import type { OrcaWorkerApi, PluginEvents } from 'orca/worker'
import type { Action, Chat, Config, Change, Row, Snapshot, Phase } from './protocol'
import { localId, summary, validId, type Backend, type Incident, type Receipt } from './cli'
import { defaults, configOf, inScope, maxList, schedule, valid } from './policy'
import { maxActive, maxHistory, maxRecent, restore, type Stamp } from './state'

type Status = PluginEvents['agent.status.changed']
export type Clock = {
  now(): number
  later(fn: () => Promise<void>, delay: number): () => void
}
const realClock: Clock = {
  now: Date.now,
  later(fn, delay) {
    const timer = setTimeout(() => { void fn() }, delay)
    return () => clearTimeout(timer)
  }
}
const key = 'relay.state.v1'
const maxAge = 120_000

export class Engine {
  private config: Config = { ...defaults }
  private state = restore(null)
  private revision = 0
  private sequence = 0
  private warning = ''
  private stopped = false
  private queue = Promise.resolve()
  private tickets = new Map<string, number>()
  private stops = new Map<string, () => void>()
  private recent = new Map<string, { at: number; type: string }>()
  private started = 0
  private trackingFrom = 0
  private includedAt = new Map<string, number>()

  constructor(private orca: OrcaWorkerApi, private api: Backend, private clock = realClock) {}

  // 只串行化短事务，等待 CLI 期间仍可取消，其他会话独立计时。
  private transaction<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work)
    this.queue = next.then(() => {}, () => {})
    return next
  }

  async start() {
    this.started = this.clock.now()
    this.trackingFrom = this.started
    try {
      this.state = restore(await this.orca.storage.get(key))
      this.config = configOf(await this.orca.settings.get())
    } catch {
      this.halt('设置或记录读取失败。请检查插件存储后重新加载。')
      return
    }
    this.sequence = Math.max(this.clock.now(), ...this.state.rows.map(r => r.token))
    // worker 重启不能证明先前的发送结果，绝不重放旧任务。
    for (const r of [...this.state.rows]) {
      if (!this.covers(r.id)) this.record(r, 'skipped', '已移出监测范围', r.count)
      else if (r.phase !== 'attention') this.record(r, 'attention', '监测曾中断，请核对原会话', r.count)
    }
    try { await this.commit() } catch { /* 存储异常已通过状态栏和面板显示。 */ }
  }

  dispose() {
    this.stopped = true
    this.fence()
  }

  private fence(id?: string) {
    if (id) {
      this.tickets.delete(id)
      this.stops.get(id)?.()
      this.stops.delete(id)
    } else {
      this.tickets.clear()
      for (const stop of this.stops.values()) stop()
      this.stops.clear()
    }
  }

  private covers(id: string) {
    return inScope(this.config.scope, this.state, id)
  }
  private since(id: string) {
    return Math.max(this.trackingFrom, this.includedAt.get(id) ?? 0)
  }
  private current(id: string, ticket: number) {
    return !this.stopped && !this.warning && this.config.enabled && this.covers(id)
      && this.tickets.get(id) === ticket
  }
  private row(id: string) { return this.state.rows.find(r => r.id === id) }
  private record(chat: Chat, phase: Phase, reason: string, count: number, due = 0) {
    const at = this.clock.now()
    const entry = { ...summary(chat), phase, reason, count, at }
    const row = { ...entry, due, token: ++this.sequence }
    this.state.rows = this.state.rows.filter(r => r.id !== chat.id)
    if (phase !== 'resolved' && phase !== 'skipped') this.state.rows.unshift(row)
    if (phase !== 'sending') this.state.history.unshift(entry)
    this.state.history.length = Math.min(maxHistory, this.state.history.length)
    return row
  }

  snapshot(): Snapshot {
    return structuredClone({
      config: this.config, delays: schedule(this.config), rows: this.state.rows,
      history: this.state.history, muted: this.state.muted, selected: this.state.selected, at: this.clock.now(),
      started: this.started, revision: this.revision, warning: this.warning, capacity: this.state.rows.length >= maxActive
    })
  }
  private halt(message: string) {
    this.fence()
    this.warning = message
    for (const r of [...this.state.rows]) {
      if (r.phase === 'scheduled' || r.phase === 'sending') {
        this.record(r, 'attention', '监测已暂停，请核对原会话', r.count)
      }
    }
    this.publish()
  }
  private async persist() {
    if (this.warning) throw new Error('监测已暂停')
    try {
      await this.orca.storage.set(key, this.state)
    } catch {
      this.halt('记录保存失败，已暂停发送。请检查 Orca 插件存储后重新加载。')
      throw new Error('无法保存会话状态')
    }
  }
  private publish() {
    if (this.stopped) return this.snapshot()
    this.revision++
    const snap = this.snapshot()
    try { this.orca.panels.post('relay.changed', snap) } catch { this.orca.log('面板未同步，请刷新') }
    const attention = snap.rows.filter(x => x.phase === 'attention').length
    const paused = !this.config.enabled || !!this.warning
    const empty = this.config.scope === 'selected' && !this.state.selected.length
    const text = paused ? '续航已暂停' : empty ? '未选会话' : attention ? '待处理 ' + attention : this.config.mode === 'retry' ? '会话续航' : '只提醒'
    void this.orca.host.call('statusBar.update', {
      id: 'relay', text, tone: paused || empty ? 'neutral' : attention ? 'warning' : 'success',
      tooltip: this.warning || ('会话续航 · ' + text)
    }).catch(() => {})
    return snap
  }
  private async commit() {
    await this.persist()
    return this.publish()
  }
  private async notify(reason: string) {
    if (!this.config.notify || !this.config.enabled || this.stopped || this.warning) return
    try {
      const response = await this.orca.host.call('notifications.show', { title: '会话续航 · 需要处理', body: reason })
      if (!response.delivered) this.orca.log('桌面通知未送达，详情可在面板查看')
    } catch { this.orca.log('桌面通知不可用') }
  }

  async read() { return this.transaction(async () => this.snapshot()) }

  private async settings(change?: Change) {
    try {
      if (change) await this.orca.settings.set(change.key, change.value)
      return configOf(await this.orca.settings.get())
    } catch {
      this.halt('无法确认监测设置，已暂停发送。请检查设置后重新加载。')
      throw new Error('设置不可用')
    }
  }

  configure(change?: Change) {
    if (change && !valid(change)) throw new Error('无效的设置')
    if (change && change.key !== 'notify' && this.config[change.key] !== change.value) this.fence()
    return this.transaction(async () => {
      if (this.warning) throw new Error('请先恢复插件存储')
      const next = await this.settings(change)
      const old = this.config
      this.config = next
      if ((!old.enabled && next.enabled) || old.scope !== next.scope) {
        this.trackingFrom = this.clock.now()
        this.includedAt.clear()
      }
      if (old.enabled !== next.enabled || old.mode !== next.mode || old.scope !== next.scope ||
          old.limit !== next.limit || old.delay !== next.delay) {
        this.fence()
        for (const r of [...this.state.rows]) {
          if (!this.covers(r.id)) this.record(r, 'skipped', '已移出监测范围', r.count)
          else if (r.phase === 'scheduled') this.record(r, 'skipped', '策略已变更，本次重试已取消', r.count)
          else if (!next.enabled && r.phase !== 'attention')
            this.record(r, 'skipped', '监测已暂停，请在原会话确认进度', r.count)
        }
        return this.commit()
      }
      return this.publish()
    })
  }

  act(action: Action) {
    if (!action || !validId(action.id)) throw new Error('无效的会话')
    const { op, id } = action
    if ((op === 'mute' && this.config.scope === 'all' && this.state.muted.length < maxList) ||
        (op === 'deselect' && this.config.scope === 'selected')) this.fence(id)
    if (op === 'cancel' && this.row(id)?.phase === 'scheduled' && this.row(id)?.token === action.token) this.fence(id)
    return this.transaction(async () => {
      if (this.warning) throw new Error('请先恢复插件存储')
      const row = this.row(id)
      if (op === 'mute' || op === 'unmute' || op === 'select' || op === 'deselect') {
        const selected = op === 'select' || op === 'deselect'
        if (this.config.scope !== (selected ? 'selected' : 'all')) throw new Error('监测范围已变更')
        const list = selected ? this.state.selected : this.state.muted
        const add = op === 'select' || op === 'mute'
        if (list.includes(id) === add) return this.snapshot()
        if (add && list.length >= maxList) throw new Error('名单已满')
        if (add) list.push(id)
        else list.splice(list.indexOf(id), 1)
        if (!this.covers(id)) {
          this.fence(id)
          this.includedAt.delete(id)
          if (row) this.record(row, 'skipped', selected ? '已移出监测范围' : '已暂停此会话', row.count)
        } else {
          // 刚纳入的会话不补做旧中断；超过事件有效期的时间戳可以释放。
          const now = this.clock.now()
          for (const [other, at] of this.includedAt) if (at < now - maxAge) this.includedAt.delete(other)
          this.includedAt.set(id, now)
        }
      } else {
        if (!row || row.token !== action.token ||
            !(op === 'cancel' && row.phase === 'scheduled' || op === 'dismiss' && row.phase === 'attention'))
          throw new Error('记录已更新，请刷新')
        this.fence(id)
        this.record(row, 'skipped', op === 'cancel' ? '已取消本次重试' : '已标记处理', row.count)
      }
      return this.commit()
    })
  }

  clear(through: number) {
    if (!Number.isSafeInteger(through)) throw new Error('清理时间无效')
    return this.transaction(async () => {
      if (this.warning) throw new Error('请先恢复插件存储')
      this.state.history = this.state.history.filter(r => r.at > through)
      return this.commit()
    })
  }

  async status(event: Status) {
    const id = localId(event.paneKey)
    if (!id || this.stopped || this.warning || !this.config.enabled || !this.covers(id)) return
    const at = event.receivedAt
    const now = this.clock.now()
    if (!Number.isSafeInteger(at) || at < Math.max(this.since(id), now - maxAge) || at > now + 5000) return
    const main = event.mainAgent
    const turn = main && Number.isSafeInteger(main.stateStartedAt) && main.stateStartedAt > 0 ? main.stateStartedAt : at
    const outcome = main?.outcome
    const type = event.state + (outcome || '')
    const last = this.recent.get(id)
    if (last && (last.at > at || last.at === at && last.type === type)) return
    const prev = this.state.seen[id]
    if (prev && (prev.at > at || prev.turn > turn)) return
    const failed = event.state === 'done' && (!main || main.state === 'done') &&
      (outcome === 'failure' || !outcome)
    if (failed && prev && (prev.turn === turn || prev.at === at)) return
    // 重复完成事件没有稳定的 turn 标识时，保留原计时器。到期仍要复核同一故障。
    if (failed && (this.row(id)?.phase === 'scheduled' || !this.room(id))) return

    this.recent.set(id, { at, type })
    if (this.recent.size > 500) this.recent.delete(this.recent.keys().next().value!)
    // 即使旧的 CLI 复核尚未返回，新状态也使旧任务立刻失效。
    this.fence(id)
    if (!failed) {
      if (!this.row(id)) return
      return this.transaction(async () => {
        const row = this.row(id)
        if (!row) return
        if (event.state === 'working') {
          if (row.phase === 'running') return
          this.record(row, 'running', '原会话正在运行', row.phase === 'attention' ? 0 : row.count)
        } else if (outcome === 'success' && event.state === 'done') {
          this.record(row, 'resolved', '原会话已完成', row.count)
        } else {
          const waiting = event.state === 'waiting' || event.state === 'blocked'
          this.record(row, 'skipped', waiting ? '等待人工确认' : '会话已停止或状态变更', row.count)
        }
        await this.commit()
      })
    }
    const ticket = ++this.sequence
    this.tickets.set(id, ticket)
    try {
      await this.onFailure(id, event, { at, turn, touched: 0 }, ticket)
    } finally {
      if (!this.stops.has(id) && this.tickets.get(id) === ticket) this.tickets.delete(id)
    }
  }

  private async onFailure(id: string, event: Status, stamp: Stamp, ticket: number) {
    const { at } = stamp
    const prev = this.state.seen[id]
    let incident: Incident | null
    try { incident = await this.api.inspect(id, event.paneKey) }
    catch {
      if (this.current(id, ticket)) await this.attention(
        { id, title: event.title?.slice(0, 96) || '本机会话', project: '本机', agent: '' },
        ticket, '无法读取会话状态，请检查 Orca', stamp
      )
      return
    }
    if (!this.current(id, ticket)) return
    if (!incident) return this.skip(id, ticket, '当前会话无需重试')
    const { target, failure } = incident
    // 对同一次失败的重复状态事件按标签更新时间去重。
    stamp.touched = target.updated
    if (prev && prev.touched >= target.updated) return
    if (target.id !== id || target.pane !== event.paneKey ||
        target.updated < Math.max(this.since(id), at - maxAge) || target.updated > this.clock.now() + 5000) {
      return this.skip(id, ticket, '会话时间已过期')
    }
    if (!failure.retry || this.config.mode === 'notify') {
      return this.attention(target, ticket, failure.reason, stamp)
    }
    const count = this.row(id)?.count || 0
    if (count >= this.config.limit) {
      return this.attention(target, ticket, failure.reason + '，已达重试上限', stamp)
    }
    await this.transaction(async () => {
      if (!this.current(id, ticket) || !this.room(id)) return
      this.remember(id, stamp)
      const delay = schedule(this.config)[count] * 1000
      const row = this.record(target, 'scheduled', failure.reason, count, this.clock.now() + delay)
      await this.commit()
      if (this.current(id, ticket)) {
        this.stops.set(id, this.clock.later(async () => {
          this.stops.delete(id)
          try { await this.retry(incident, row, ticket) }
          catch { this.orca.log('重试未完成，请核对原会话') }
          finally { if (this.tickets.get(id) === ticket) this.tickets.delete(id) }
        }, delay))
      }
    })
  }

  private room(id: string) {
    return this.state.rows.length < maxActive || !!this.row(id)
  }
  private remember(id: string, stamp: Stamp) {
    this.state.seen[id] = stamp
    for (const [other, saved] of Object.entries(this.state.seen)) {
      if (saved.at < this.clock.now() - maxAge && !this.row(other)) delete this.state.seen[other]
    }
    const ids = Object.keys(this.state.seen)
    if (ids.length > maxRecent) {
      const oldest = ids.filter(other => other !== id && !this.row(other))
        .sort((a,b) => this.state.seen[a].at - this.state.seen[b].at)[0]
      delete this.state.seen[oldest]
    }
  }

  private async skip(id: string, ticket: number, reason: string) {
    await this.transaction(async () => {
      const row = this.row(id)
      if (row && this.current(id, ticket)) {
        this.record(row, 'skipped', reason, row.count)
        await this.commit()
      }
    })
  }

  private async attention(chat: Chat, ticket: number, reason: string, stamp?: Stamp) {
    const committed = await this.transaction(async () => {
      if (!this.current(chat.id, ticket) || !this.room(chat.id)) return false
      if (stamp) this.remember(chat.id, stamp)
      this.record(chat, 'attention', reason, this.row(chat.id)?.count || 0)
      await this.commit()
      return true
    })
    if (committed && this.current(chat.id, ticket)) await this.notify(reason)
  }

  private async retry(initial: Incident, row: Row, ticket: number) {
    const { id } = row
    if (!this.current(id, ticket)) return
    if (this.clock.now() > row.due + 30_000) return this.attention(row, ticket, '等待已超时，未补发')
    let check: Incident | null
    try { check = await this.api.inspect(id, initial.target.pane) }
    catch { return this.attention(row, ticket, '复核失败，未发送') }
    if (!this.current(id, ticket)) return
    if (!check || !check.failure.retry || check.failure.reason !== initial.failure.reason ||
        check.target.workspace !== initial.target.workspace || check.target.updated !== initial.target.updated ||
        check.target.agent !== row.agent || check.target.id !== id || check.target.pane !== initial.target.pane) {
      return this.skip(id, ticket, '会话状态已变化，未发送')
    }
    let receipt: Promise<Receipt> | undefined
    let marker = 0
    await this.transaction(async () => {
      if (!this.current(id, ticket) || this.row(id)?.token !== row.token) return
      const active = await this.settings()
      if (!this.current(id, ticket)) return
      if (!active.enabled || active.mode !== 'retry' || active.limit !== this.config.limit || active.limit <= row.count ||
          active.scope !== this.config.scope || !inScope(active.scope, this.state, id) ||
          active.delay !== this.config.delay || this.clock.now() > row.due + 30_000) {
        this.record(row, 'skipped', '发送条件已变化', row.count)
        await this.commit()
        return
      }
      // 请求前持久登记，存储不可用则停止。不可撤销的发送不占用事务队列。
      marker = this.record(row, 'sending', '正在发送', row.count + 1).token
      await this.persist()
      if (!this.current(id, ticket)) {
        this.record(row, 'skipped', '已取消发送', row.count)
        await this.commit()
        return
      }
      receipt = this.api.send(id).catch(() => 'unknown' as const)
      this.publish()
    })

    if (!receipt) return
    const result = await receipt
    const reason = result === 'accepted' ? '已送达，等待原会话响应'
      : result === 'refused' ? 'Orca 拒绝了本次请求' : '回执未知，请核对原会话'
    const saved = await this.transaction(async () => {
      if (this.row(id)?.token !== marker || this.stopped) return false
      this.record(row, result === 'accepted' ? 'accepted' : 'attention', reason, row.count + 1)
      await this.commit()
      return true
    })
    if (saved && result !== 'accepted' && this.current(id, ticket)) await this.notify(reason)
  }
}
