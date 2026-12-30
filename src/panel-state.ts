import { atom, plugin, read, set, type PanelContext } from 'orca'
import type { Action, Catalog, Change, Config, Snapshot } from './protocol'
import type { Outcome } from './history'
import { maxLimit, valid } from './policy'

export type Section = 'inbox' | 'sessions' | 'history'
type Confirmation =
  | { kind: 'enable'; change: Change; original: Config; expected: string }
  | { kind: 'clear'; through: number; count: number; started: number }

export const snapshot = atom<Snapshot | null>(null)
export const busy = atom<'read' | 'write' | null>(null)
export const problem = atom('')
export const feedback = atom('')
export const confirmation = atom<Confirmation | null>(null)
// 只记住页面位置。搜索词、会话目录和待确认操作不写入持久层。
export const section = atom<Section>('relay.section', 'inbox', { persist: 'workspace' })
export const preferences = atom('relay.preferences', false, { persist: 'workspace' })
export const catalog = atom<Catalog | null>(null)
export const directoryState = atom<'idle' | 'loading' | 'failed'>('idle')
export const listedOnly = atom(false)
export const historyFilter = atom<'all' | Outcome>('all')
export const expanded = atom('')
export const query = atom('')
export const page = atom(0)
export const presetLimits = [1, 2, 3, 4, 5, 10, 20, 50, 0]
export const customLimitOpen = atom(false)
export const customLimitDraft = atom('')
let signal: AbortSignal

export function parseLimitDraft(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d{1,3}$/.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isInteger(value) && value >= 0 && value <= maxLimit ? value : null
}

export function setup(ctx: PanelContext) {
  signal = ctx.signal
  ctx.subscriptions.push(plugin.on('relay.changed', accept))
  void refresh()
}

// 请求结果、主动推送可能交错；新 worker 从头计数，先比较启动时间。
function accept(next: Snapshot) {
  const prev = read(snapshot)
  if (prev && (next.started < prev.started || next.started === prev.started &&
      (next.revision < prev.revision || next.revision === prev.revision && next.at < prev.at))) return
  set(snapshot, next)
  if (prev && prev.config.scope !== next.config.scope) {
    set(listedOnly, false)
    set(page, 0)
  }
  if (!prev || prev.config.limit !== next.config.limit) {
    const custom = !presetLimits.includes(next.config.limit)
    set(customLimitOpen, custom)
    set(customLimitDraft, custom ? String(next.config.limit) : '')
  }
  const pending = read(confirmation)
  if (!pending) return
  const changed = pending.kind === 'enable'
    ? pending.expected !== next.policyId || (Object.keys(pending.original) as (keyof Config)[]).some(k => pending.original[k] !== next.config[k])
    : pending.started !== next.started || !next.history.some(e => e.at <= pending.through)
  if (next.warning || changed) {
    set(confirmation, null)
    set(feedback, '状态已更新，请重新确认。')
  }
}

export function manageChats() {
  showSettings(false)
  selectTab('sessions')
  set(listedOnly, false)
  search('')
}

export function showSettings(open: boolean) {
  set(confirmation, null)
  set(preferences, open)
  set(feedback, '')
  const current = read(snapshot)?.config.limit
  if (current !== undefined) {
    const custom = !presetLimits.includes(current)
    set(customLimitOpen, custom)
    set(customLimitDraft, custom ? String(current) : '')
  }
  if (!open && read(section) === 'sessions' && !read(catalog)) void loadChats()
}

export function selectTab(next: string) {
  if (next === read(section) || !(next === 'sessions' || next === 'inbox' || next === 'history')) return
  set(confirmation, null)
  set(section, next)
  set(feedback, '')
  set(listedOnly, false)
  set(historyFilter, 'all')
  search('')
  if (next === 'sessions') void loadChats()
}

export function search(value: string) {
  set(query, value)
  set(expanded, '')
  set(page, 0)
}

export function toggleDetails(key: string) {
  set(expanded, read(expanded) === key ? '' : key)
}

export async function loadChats() {
  if (read(directoryState) === 'loading') return
  const current = signal
  // 目录仅在面板内存中保留。刷新时继续显示上一份，失败时明示数据来源。
  set(directoryState, 'loading')
  try {
    const result = await plugin.request('relay.sessions', undefined, { signal: current, timeoutMs: 12_000 })
    if (current.aborted) return
    set(catalog, result)
    set(directoryState, 'idle')
  } catch {
    if (!current.aborted) set(directoryState, 'failed')
  }
}

export async function refresh() {
  if (read(busy)) return
  const current = signal
  const previous = read(snapshot)
  set(busy, 'read')
  set(problem, '')
  set(feedback, '')
  try {
    const result = await plugin.request('relay.get', undefined, { signal: current })
    if (current.aborted) return
    accept(result)
    if (read(section) === 'sessions' && !read(preferences)) void loadChats()
  } catch {
    if (!current.aborted && previous === read(snapshot)) set(problem, '读取失败，请确认插件已启用后刷新。')
  } finally {
    if (!current.aborted) set(busy, null)
  }
}

function writable() {
  const data = read(snapshot)
  return data && !data.warning && !read(busy) && !read(problem) && !read(confirmation) ? data : null
}

async function save(request: () => Promise<Snapshot & { conflict?: true }>, confirmed: (data: Snapshot) => boolean, message: string) {
  if (!writable()) return
  const current = signal
  set(busy, 'write')
  set(feedback, '')
  try {
    const { conflict, ...result } = await request()
    if (current.aborted) return
    accept(result)
    const latest = read(snapshot)!
    if (latest.warning) return
    if (conflict) {
      set(feedback, '设置或名单已更新，请核对后重新确认。')
      return
    }
    if (!confirmed(result) || !confirmed(latest)) set(problem, '变更未生效，请刷新核对。')
    else set(feedback, message)
  } catch {
    if (!current.aborted) set(problem, '未能确认操作结果，请刷新核对。')
  } finally {
    if (!current.aborted) set(busy, null)
  }
}

function configure(change: Change, expected: string) {
  const waiting = change.key !== 'notify' && read(snapshot)!.rows.some(r => r.phase === 'scheduled')
  const message = waiting ? '已保存，等待中的重试已取消。' : change.key === 'enabled'
    ? change.value ? '已开启监测' : '已暂停监测' : '设置已保存'
  return save(() => plugin.request('relay.config', { ...change, expected }, { signal }),
    data => data.config[change.key] === change.value, message)
}

export function changeSetting(change: Change) {
  const data = writable()
  if (!data || !valid(change) || data.config[change.key] === change.value) return
  if ((change.key === 'limit' || change.key === 'delay') && data.config.mode !== 'retry') return
  if (change.key === 'enabled' && change.value ||
      data.config.enabled && (change.key === 'scope' || change.key === 'mode' && change.value === 'retry')) {
    set(confirmation, { kind: 'enable', change, original: data.config, expected: data.policyId })
    return
  }
  return configure(change, data.policyId)
}

export function act(action: Action) {
  const { id, op, token } = action
  const data = writable()
  if (!data) return
  if ((op === 'dismiss' || op === 'cancel') && !data.rows.some(r => r.id === id && r.token === token)) {
    set(feedback, '任务状态已更新，请核对。')
    return
  }
  const result = {
    cancel: '已取消本次重试', dismiss: '已忽略本次提醒',
    select: data.config.enabled ? '已加入监测' : '已加入名单，监测仍未开启', deselect: '已移出监测名单',
    mute: '已暂停此会话', unmute: data.config.enabled ? '已恢复此会话的监测' : '已移出暂停列表，监测仍未开启'
  }
  return save(() => plugin.request('relay.act', action, { signal }), next =>
    op === 'mute' || op === 'unmute' ? next.muted.includes(id) === (op === 'mute')
      : op === 'select' || op === 'deselect' ? next.selected.includes(id) === (op === 'select')
      : !next.rows.some(r => r.id === id && r.token === token), result[op])
}

export function askClear() {
  const data = writable()
  if (!data?.history.length) return
  set(confirmation, {
    kind: 'clear', count: data.history.length, started: data.started,
    through: Math.max(...data.history.map(e => e.at))
  })
}

export function confirm(pending: Confirmation) {
  if (pending !== read(confirmation)) return
  set(confirmation, null)
  if (pending.kind === 'enable') return configure(pending.change, pending.expected)
  const { through } = pending
  return save(() => plugin.request('relay.clear', { through }, { signal }),
    data => data.history.every(r => r.at > through), '已清空确认前的记录')
}
