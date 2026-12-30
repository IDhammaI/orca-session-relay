import type { OrcaWorkerApi } from 'orca/worker'
import { Incidents, maxAge, type Status } from './incidents'
import { randomUUID } from 'node:crypto'
import type { Action, Catalog, Chat, Config, Change, Row, Snapshot, Phase, Update } from './protocol'
import { localId, summary, validId, type Backend, type Incident, type Receipt } from './cli'
import { defaults, configOf, delaySeconds, inScope, maxList, reachedLimit, samePolicy, schedule, valid } from './policy'
import { Slots } from './slots'
import { Tracking, attentionLifetime, type Result } from './tracking'
import { maxActive, maxHistory, maxRecent, restore, type Stamp } from './state'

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

export class Engine {
  private config: Config = { ...defaults }
  private policyId = randomUUID()
  private slots = new Slots()
  private catalog?: Promise<Catalog>
  private suspended = 0
  private preparing = new Map<string, number>()
  private state = restore(null)
  private revision = 0
  private sequence = 0
  private warning = ''
  private stopped = false
  private queue = Promise.resolve()
  private tickets = new Map<string, number>()
  private stops = new Map<string, () => void>()
  private incidents = new Incidents()
  private started = 0
  private trackingFrom = 0
  private includedAt = new Map<string, number>()

  private tracking: Tracking
  constructor(private orca: OrcaWorkerApi, private api: Backend, private clock = realClock) {
    this.tracking = new Tracking(api, clock, this.slots, (row, result) => this.finish(row, result))
  }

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
      else if (this.clock.now() - r.at >= attentionLifetime) this.record(r, 'skipped', '旧任务已归档，请核对原会话', r.count)
      else if (r.phase !== 'attention') this.record(r, 'attention', '监测曾中断，请核对原会话', r.count)
      else this.tracking.update(r)
    }
    try { await this.commit() } catch { /* 存储异常已通过状态栏和面板显示。 */ }
  }

  dispose() {
    this.stopped = true
    this.fence()
    this.tracking.dispose()
    this.slots.cancel()
  }

  private fence(id?: string) {
    if (id) this.slots.cancel(id)
    else for (const key of this.tickets.keys()) this.slots.cancel(key)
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
    return !this.stopped && !this.warning && !this.suspended && this.config.enabled && this.covers(id)
      && this.tickets.get(id) === ticket
  }
  private row(id: string) { return this.state.rows.find(r => r.id === id) }
  private record(chat: Chat, phase: Phase, reason: string, count: number, due = 0) {
    const at = this.clock.now()
    const seen = this.state.seen[chat.id]
    if (seen) seen.count = phase === 'resolved' ? 0 : count
    const previous = this.row(chat.id)
    // 展示编号不参与去重或重试决策。已提醒后出现独立故障时另起一组；
    // 旧版活动项继续沿用无编号记录，直到该次处理结束。
    const fresh = !previous || previous.phase === 'attention' && (phase === 'scheduled' || phase === 'attention')
    const episode = fresh ? randomUUID() : previous.episode
    const attempts = fresh ? 0 : (previous.attempts ?? previous.count) +
      (phase === 'sending' ? 1 : previous.phase === 'sending' && count < previous.count ? -1 : 0)
    const entry = { ...summary(chat), phase, reason, count, at,
      ...(episode ? { episode, attempts: Math.max(0, attempts) } : {}) }
    const row = { ...entry, due, token: ++this.sequence }
    this.state.rows = this.state.rows.filter(r => r.id !== chat.id)
    if (phase !== 'resolved' && phase !== 'skipped') this.state.rows.unshift(row)
    if (!this.warning && !this.stopped) this.tracking.update(row)
    if (phase !== 'sending') this.state.history.unshift(entry)
    this.state.history.length = Math.min(maxHistory, this.state.history.length)
    return row
  }

  snapshot(): Snapshot {
    return structuredClone({
      config: this.config, delays: schedule(this.config), rows: this.state.rows,
      history: this.state.history, muted: this.state.muted, selected: this.state.selected, at: this.clock.now(),
      started: this.started, revision: this.revision, policyId: this.policyId,
      warning: this.warning, capacity: this.state.rows.length >= maxActive
    })
  }
  private halt(message: string) {
    this.fence()
    this.tracking.dispose()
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

  private async finish(row: Row, result: Result) {
    const success = result === 'success'
    const reason = success ? '原请求已完成' : row.phase === 'attention' ? '待处理项已归档，请查看原会话'
      : result === 'failed' ? '原请求未成功，请查看原会话' : result === 'expired'
        ? '跟踪超时，请核对原会话，未补发' : '无法确认原请求结果，请核对原会话'
    const alert = await this.transaction(async () => {
      if (this.stopped || this.warning || !this.tracking.matches(row, result === 'expired') ||
          this.row(row.id)?.token !== row.token) return false
      this.record(row, success ? 'resolved' : 'skipped', reason, row.count)
      await this.commit()
      return !success && row.phase !== 'attention'
    }).catch(() => false)
    if (alert) await this.notify(reason)
  }

  list() {
    return this.catalog ??= this.slots.run('catalog', () => this.api.list()).then(data => {
      if (!data) throw new Error('列表不可用')
      return data
    }).finally(() => { this.catalog = undefined })
  }

  private async settings(change?: Change) {
    try {
      if (change) await this.orca.settings.set(change.key, change.value)
      return configOf(await this.orca.settings.get())
    } catch {
      this.halt('无法确认监测设置，已暂停发送。请检查设置后重新加载。')
      throw new Error('设置不可用')
    }
  }

  configure(change: Update) {
    if (!valid(change)) throw new Error('无效的设置')
    return this.sync(change.key !== 'notify' && change.expected === this.policyId &&
      this.config[change.key] !== change.value, change)
  }

  settingsChanged(key: string) {
    return this.sync(key !== 'notify')
  }

  private sync(block: boolean, change?: Update) {
    // 回调入口就使发前检查失效，不等正在写入的事务结束。
    if (block) {
      this.suspended++
      this.fence()
    }
    return this.transaction(async () => {
      try {
        if (this.warning || this.stopped) throw new Error('监测不可用')
        let next = await this.settings()
        let conflict = false
        if (change) {
          // 同时核对面板版本和宿主实际设置，覆盖另一窗口的推送还没到达的情况。
          conflict = change.expected !== this.policyId || !samePolicy(this.config, next) ||
            next.notify !== this.config.notify
          if (!conflict && next[change.key] !== change.value) {
            const intended = { ...next, [change.key]: change.value }
            next = await this.settings(change)
            if (next[change.key] !== change.value || !samePolicy(intended, next)) {
              // 宿主没有原子多键写入。写入期间发生冲突时不得以更宽的范围继续发送。
              if (next.enabled && change.key !== 'notify') {
                next = await this.settings({ key: 'enabled', value: false })
                if (next.enabled) {
                  this.halt('无法确认设置已生效，已暂停发送。请在 Orca 设置中核对。')
                  throw new Error('设置未生效')
                }
              }
              conflict = true
            }
          }
        }
        const snapshot = await this.applyConfig(next, block)
        return conflict ? { ...snapshot, conflict: true as const } : snapshot
      } finally {
        if (block) this.suspended--
      }
    })
  }

  private async applyConfig(next: Config, revoked = false) {
    const old = this.config
    const changed = !samePolicy(old, next)
    if (changed || old.notify !== next.notify) this.policyId = randomUUID()
    this.config = next
    if (!changed && !revoked) return this.publish()
    this.fence()
    if (changed) {
      this.trackingFrom = this.clock.now()
      this.includedAt.clear()
    }
    // 即使回读时已切回原值，也不能留下没有计时器的等待项。
    for (const r of [...this.state.rows]) {
      if (!this.covers(r.id)) this.record(r, 'skipped', '已移出监测范围', r.count)
      else if (r.phase === 'scheduled') this.record(r, 'skipped', '策略已变更，本次重试已取消', r.count)
      else if (!next.enabled && r.phase !== 'attention')
        this.record(r, 'skipped', '监测已暂停，请在原会话确认进度', r.count)
    }
    return this.commit()
  }

  act(action: Action) {
    if (!action || !validId(action.id)) throw new Error('无效的会话')
    const { op, id } = action
    if ((op === 'mute' && this.config.scope === 'all' && this.state.muted.length < maxList) ||
        (op === 'deselect' && this.config.scope === 'selected')) this.fence(id)
    const interrupted = op === 'cancel' && action.token !== undefined && this.preparing.get(id) === action.token
    if (interrupted || op === 'cancel' && this.row(id)?.phase === 'scheduled' && this.row(id)?.token === action.token) this.fence(id)
    return this.transaction(async () => {
      if (this.warning) throw new Error('请先恢复插件存储')
      const row = this.row(id)
      if (interrupted && !row) return this.snapshot()
      if (op === 'mute' || op === 'unmute' || op === 'select' || op === 'deselect') {
        const selected = op === 'select' || op === 'deselect'
        if (this.config.scope !== (selected ? 'selected' : 'all')) throw new Error('监测范围已变更')
        const list = selected ? this.state.selected : this.state.muted
        const add = op === 'select' || op === 'mute'
        if (list.includes(id) === add) return this.snapshot()
        if (add && list.length >= maxList) throw new Error('名单已满')
        if (add) list.push(id)
        else list.splice(list.indexOf(id), 1)
        this.policyId = randomUUID()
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
        this.record(row, 'skipped', op === 'cancel' ? '已取消本次重试' : '已忽略本次提醒', row.count)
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
    // 同一写入也会触发 settings.onDidChange；读回完成后再按新配置处理紧邻的状态。
    if (this.suspended) await this.queue
    if (!id || this.stopped || this.warning || this.suspended || !this.config.enabled || !this.covers(id)) return
    const decision = this.incidents.observe(id, event, this.state.seen[id], this.since(id), this.clock.now())
    if (!decision) return
    const outcome = event.mainAgent?.outcome
    if (decision.failed && (!this.room(id) || !this.tickets.has(id) && !this.row(id) && this.tickets.size >= maxActive)) return
    // 即使旧的 CLI 复核尚未返回，新状态也使旧任务立刻失效。
    this.fence(id)
    if (!decision.failed) {
      if (!this.row(id) && !this.state.seen[id]) return
      return this.transaction(async () => {
        if (this.stopped || this.warning) return
        const row = this.row(id)
        const seen = this.state.seen[id]
        if (seen) {
          if (event.state === 'working') seen.working = event.receivedAt
          else delete seen.working
        }
        if (!row) {
          if (seen && (event.state === 'working' || outcome === 'success')) seen.count = 0
          if (seen) await this.persist()
          return
        }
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
    this.tracking.supersede(id)
    const ticket = ++this.sequence
    this.tickets.set(id, ticket)
    try {
      await this.slots.run(id, async () => {
        if (!this.current(id, ticket)) return
        await this.onFailure(id, event, decision.stamp, ticket, decision.proven)
      })
    } finally {
      if (!this.stops.has(id) && this.tickets.get(id) === ticket) this.tickets.delete(id)
    }
  }

  private async onFailure(id: string, event: Status, stamp: Stamp, ticket: number, proven: boolean) {
    const { at } = stamp
    const prev = this.state.seen[id]
    if (this.clock.now() - at > maxAge) return this.skip(id, ticket, '状态事件已过期')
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
    if (!incident) {
      return event.mainAgent?.outcome === 'success'
        ? this.resolve(id, ticket)
        : this.skip(id, ticket, '当前会话无需重试')
    }
    const { target, failure } = incident
    // 新轮次仍需有更新后的故障来源；更新时间本身不构成新轮次。
    stamp.touched = target.updated
    if (prev && prev.touched >= target.updated) return this.skip(id, ticket, '未确认新的故障')
    if (target.id !== id || target.pane !== event.paneKey || this.clock.now() - at > maxAge ||
        target.updated < Math.max(this.since(id), at - maxAge) || target.updated > this.clock.now() + 5000) {
      return this.skip(id, ticket, '会话时间已过期')
    }
    if (!proven && failure.retry) return this.attention(target, ticket, '无法确认故障轮次，未发送', stamp)
    if (!failure.retry || this.config.mode === 'notify') {
      return this.attention(target, ticket, failure.reason, stamp)
    }
    const count = this.row(id)?.count ?? prev?.count ?? 0
    if (reachedLimit(this.config.limit, count)) {
      return this.attention(target, ticket, failure.reason + '，已达重试上限', stamp)
    }
    await this.transaction(async () => {
      if (!this.current(id, ticket) || !this.room(id)) return
      this.remember(id, stamp)
      const delay = delaySeconds(this.config, count) * 1000
      const row = this.record(target, 'scheduled', failure.reason, count, this.clock.now() + delay)
      await this.commit()
      if (this.current(id, ticket)) {
        this.stops.set(id, this.clock.later(async () => {
          this.stops.delete(id)
          try { await this.slots.run(id, () => this.retry(incident, row, ticket)) }
          catch { this.orca.log('重试未完成，请核对原会话') }
          finally { if (this.tickets.get(id) === ticket) this.tickets.delete(id) }
        }, Math.max(0, row.due - this.clock.now())))
      }
    })
  }

  private room(id: string) {
    return this.state.rows.length < maxActive || !!this.row(id)
  }
  private remember(id: string, stamp: Stamp) {
    this.state.seen[id] = stamp
    const ids = Object.keys(this.state.seen)
    if (ids.length > maxRecent) {
      const oldest = ids.filter(other => other !== id && !this.row(other))
        .sort((a,b) => this.state.seen[a].at - this.state.seen[b].at)[0]
      delete this.state.seen[oldest]
    }
  }

  private async resolve(id: string, ticket: number) {
    await this.transaction(async () => {
      if (!this.current(id, ticket)) return
      const row = this.row(id)
      const seen = this.state.seen[id]
      if (seen) delete seen.working
      if (!row) {
        if (seen) {
          seen.count = 0
          await this.persist()
        }
        return
      }
      this.record(row, 'resolved', '原会话已完成', row.count)
      await this.commit()
    })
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
      const count = this.row(chat.id)?.count ?? this.state.seen[chat.id]?.count ?? 0
      if (stamp) this.remember(chat.id, stamp)
      this.record(chat, 'attention', reason, count)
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
    if (!check || !check.failure.retry || check.failure.reason !== initial.failure.reason || check.frame !== initial.frame ||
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
      if (!samePolicy(active, this.config) || active.mode !== 'retry' || reachedLimit(active.limit, row.count)) {
        await this.applyConfig(active, true)
        return
      }
      // 保留面板上的旧 token 直到真正交给 Orca，登记过程也能接受取消。
      this.preparing.set(id, row.token)
      try {
        marker = this.record(row, 'sending', '正在发送', row.count + 1).token
        await this.persist()
        const final = await this.settings()
        const now = this.clock.now()
        // 最后一次读取后到启动 send 间不让出执行权，不能再排入另一个异步队列。
        if (!this.current(id, ticket) || this.row(id)?.token !== marker ||
            !samePolicy(active, final) || !inScope(final.scope, this.state, id) ||
            now < row.due || now > row.due + 30_000) {
          if (this.stopped) return
          this.record(row, 'skipped', '发送条件已变化，未发送', row.count)
          if (!samePolicy(final, this.config)) await this.applyConfig(final)
          else await this.commit()
          return
        }
        receipt = this.api.send(id).catch(() => 'unknown' as const)
        this.publish()
      } finally {
        this.preparing.delete(id)
      }
    })

    if (!receipt) return
    const result = await receipt
    const accepted = typeof result === 'object'
    const reason = accepted ? '已接收，等待原会话响应'
      : result === 'refused' ? 'Orca 拒绝了本次请求' : '回执未知，请核对原会话'
    const saved = await this.transaction(async () => {
      if (this.stopped || this.warning) return false
      // 原会话可能已转为 working，仍能核对同一次请求，但不能用接收回执覆盖新状态。
      if (accepted) this.tracking.attach(id, marker, result.requestId)
      const pending = this.row(id)
      if (pending?.token !== marker || !this.tracking.matches(pending)) return false
      this.record(row, accepted ? 'accepted' : 'attention', reason, row.count + 1)
      await this.commit()
      return true
    })
    if (saved && !accepted && this.current(id, ticket)) await this.notify(reason)
  }
}
