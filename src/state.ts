import { validId } from './cli'
import { maxList } from './policy'
import type { Entry, Row } from './protocol'

// turn=0 表示没有可验证的主代理时间。旧版本的回退时间仅作为去重下界。
export type Stamp = { at: number; turn: number; touched: number; count?: number; working?: number }
export type State = { rows: Row[]; muted: string[]; selected: string[]; history: Entry[]; seen: Record<string, Stamp> }
// 给面板推送的 256 KiB 上限留出余量；已排队的任务不能被新任务挤掉。
export const maxActive = 96
export const maxRecent = 512
export const maxHistory = 80
const validList = (list: string[]) => Array.isArray(list) && list.length <= maxList &&
  list.every(validId) && new Set(list).size === list.length

const phases = ['scheduled','sending','accepted','running','attention','resolved','skipped']
const integer = (n: number) => Number.isSafeInteger(n) && n >= 0
const short = (s: string, length: number) => typeof s === 'string' && s.length <= length
function validEntry(e: Entry): boolean {
  return !!e && validId(e.id) && short(e.title,96) && short(e.agent,32) && short(e.project,80)
    && short(e.reason,80) && phases.includes(e.phase) && integer(e.at) && e.at <= 8.64e15
    && integer(e.count) && e.count <= 5
    && (e.episode === undefined || validId(e.episode))
    && (e.attempts === undefined || integer(e.attempts))
}
export function restore(raw: unknown): State {
  const state = raw as State
  if (raw == null) return { rows: [], history: [], muted: [], selected: [], seen: {} }
  if (!Array.isArray(state.rows) || state.rows.length > maxActive ||
      state.rows.some(r => !validEntry(r) || !integer(r.token) || !integer(r.due)) ||
      new Set(state.rows.map(r => r.id)).size !== state.rows.length ||
      !Array.isArray(state.history) || state.history.length > maxHistory || !state.history.every(validEntry) ||
      !validList(state.muted) || (state.selected !== undefined && !validList(state.selected)) ||
      !state.seen || typeof state.seen !== 'object' || Array.isArray(state.seen) ||
      Object.keys(state.seen).length > maxRecent ||
      Object.entries(state.seen).some(([id,s])=>!validId(id) || !s || !integer(s.at) || !integer(s.turn) || !integer(s.touched) ||
        s.count !== undefined && (!integer(s.count) || s.count > 5) ||
        s.working !== undefined && !integer(s.working)))
    throw new Error('无法读取会话续航记录')
  // 旧记录只有排除列表；新模式必须由用户逐条选入，不从历史推断。
  return structuredClone({ ...state, selected: state.selected ?? [] })
}
