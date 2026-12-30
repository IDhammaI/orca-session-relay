import type { PluginEvents } from 'orca/worker'
import type { Stamp } from './state'

export type Status = PluginEvents['agent.status.changed']
export const maxAge = 120_000
type Observed = { at: number; turn: number; type: string }
type Decision = { failed: false } | { failed: true; stamp: Stamp; proven: boolean }

export class Incidents {
  private recent = new Map<string, Observed>()

  // receivedAt 是投递时间，不是轮次。元数据刷新、旧事件重投均不能证明新失败。
  observe(id: string, event: Status, prev: Stamp | undefined, since: number, now: number): Decision | null {
    const { receivedAt: at, mainAgent: main, state } = event
    if (!Number.isSafeInteger(at) || at < Math.max(since, now - maxAge) || at > now + 5000) return null
    const turn = main?.stateStartedAt ?? 0
    if (main && (!Number.isSafeInteger(turn) || turn <= 0 || turn > at + 5000)) return null
    const type = state + (main?.outcome || '')
    const last = this.recent.get(id)
    if (last && (at < last.at || at === last.at && type === last.type && turn === last.turn)) return null
    if (prev && prev.at > at || turn && turn < Math.max(prev?.turn ?? 0, last?.turn ?? 0)) return null
    // Claude 的 API 错误或进程退出可能被 Orca 标为 success / interruption / unconfirmed；除取消与替代外均由 CLI 核对末帧。
    const outcome = main?.outcome
    const failed = state === 'done' && (!main || main.state === 'done') &&
      outcome !== 'cancellation' && outcome !== 'superseded'
    let result: Decision = { failed: false }
    if (failed) {
      const working = last?.type.startsWith('working') ? last.at : prev?.working ?? 0
      const resumed = working >= since && working > (prev?.at ?? 0) && working <= at
      const explicit = !!outcome && turn >= since && turn >= at - maxAge
      if (turn && turn < since) return null
      if (prev && (at <= prev.at || turn && turn <= (prev.turn || prev.at))) return null
      if (last && turn && turn === last.turn && last.type.startsWith('done')) return null
      if ((prev || last) && !resumed && (!explicit || last && !last.turn && turn < last.at)) return null
      result = { failed: true, stamp: { at, turn, touched: 0 }, proven: explicit || resumed }
    }
    this.recent.delete(id)
    this.recent.set(id, { at, turn, type })
    if (this.recent.size > 512) this.recent.delete(this.recent.keys().next().value!)
    return result
  }
}
