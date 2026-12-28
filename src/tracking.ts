import type { Backend, Outcome } from './cli'
import type { Clock } from './engine'
import type { Row } from './protocol'
import type { Slots } from './slots'

export const activeLifetime = 15 * 60_000
export const attentionLifetime = 6 * 60 * 60_000
const intervals = [15_000, 45_000, 4 * 60_000, 9 * 60_000]
export type Result = Exclude<Outcome, 'pending'> | 'expired'
type Watch = {
  row: Row; origin: number; expires: number; expire(): void
  poll?: () => void; requestId?: string; superseded?: boolean
}

// requestId 只在本次 worker 内存中流转；截止计时独立于 CLI，积压也不能无限占位。
export class Tracking {
  private items = new Map<string, Watch>()

  constructor(private api: Backend, private clock: Clock, private slots: Slots,
    private finish: (row: Row, result: Result) => Promise<void>) {}

  forget(id: string) {
    const item = this.items.get(id)
    if (!item) return
    item.expire()
    item.poll?.()
    this.items.delete(id)
  }

  dispose() {
    for (const id of this.items.keys()) this.forget(id)
  }

  supersede(id: string) {
    const item = this.items.get(id)
    if (!item) return
    // 新故障正在核对时不再接受旧回执，但若核对被取消，原位置仍需按时释放。
    item.superseded = true
    item.poll?.()
  }

  matches(row: Row, expiring = false) {
    const item = this.items.get(row.id)
    return item?.row.token === row.token && (expiring || !item.superseded)
  }

  update(row: Row) {
    const { id, phase, token } = row
    const old = this.items.get(id)
    // working 可能先于 send 的响应到达，不丢失同一发送的请求号，也不延长截止时间。
    if (old && (phase === 'accepted' || phase === 'running') && old.row.phase !== 'attention') {
      old.row = row
      return
    }
    this.forget(id)
    if (!['accepted', 'running', 'attention', 'sending'].includes(phase)) return
    const lifetime = phase === 'attention' ? attentionLifetime : activeLifetime
    const expires = row.at + lifetime
    const expire = this.clock.later(async () => {
      if (this.items.get(id) === item) await this.finish(item.row, 'expired')
    }, Math.max(0, Math.min(lifetime, expires - this.clock.now())))
    const item: Watch = { row, origin: token, expires, expire }
    this.items.set(id, item)
  }

  attach(id: string, origin: number, requestId: string) {
    const item = this.items.get(id)
    if (!item || item.superseded || item.origin !== origin || item.requestId) return
    item.requestId = requestId
    this.schedule(item, 0)
  }

  private schedule(item: Watch, step: number) {
    const { id } = item.row
    const delay = intervals[step]
    const current = () => this.items.get(id) === item && !item.superseded && this.clock.now() < item.expires
    if (!delay || this.clock.now() + delay >= item.expires || !current()) return
    item.poll = this.clock.later(async () => {
      if (!current()) return
      await this.slots.run(id, async () => {
        if (!current()) return
        const result = await this.api.wait(id, item.requestId!).catch(() => 'unproven' as const)
        if (!current()) return
        if (result === 'pending') this.schedule(item, step + 1)
        else await this.finish(item.row, result)
      })
    }, delay)
  }
}
