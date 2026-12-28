import type { Entry, Phase, Row } from './protocol'

export const phaseNames: Record<Phase, string> = {
  attention: '需处理', scheduled: '已安排重试', sending: '发送中', accepted: '已接收',
  running: '运行中', resolved: '已完成', skipped: '已跳过'
}
export const outcomes = {
  resolved: '已完成', attention: '需处理', skipped: '已跳过', active: '进行中', archived: '已归档'
}
export type Outcome = keyof typeof outcomes
export type Episode = {
  key: string; latest: Entry; events: Entry[]; attempts: number; outcome: Outcome; reason: string
}

function closed(phase: Phase) {
  return phase === 'resolved' || phase === 'skipped'
}

// v1.1 及更早的记录没有编号。只沿同一会话尚未结束的状态链推断，不跨越显式编号。
function follows(previous: Entry, next: Entry) {
  if (closed(previous.phase)) return false
  if (previous.episode || next.episode) return previous.episode === next.episode
  return previous.phase !== 'attention' || next.phase !== 'scheduled' && next.phase !== 'attention'
}

function summarize(group: Episode, row: Row | undefined) {
  const { latest, events } = group
  const phase = latest.phase
  if (phase === 'resolved' || phase === 'skipped') group.outcome = phase
  else if (row && row.episode === latest.episode && (row.phase === phase && row.at === latest.at ||
      row.phase === 'sending' && phase === 'scheduled' && row.at >= latest.at))
    group.outcome = phase === 'attention' ? 'attention' : 'active'
  const cause = events.find(e => e.phase === 'scheduled' || e.phase === 'attention')
  group.reason = phase === 'attention' || phase === 'skipped' ? latest.reason : cause?.reason || latest.reason
  // 旧版 count 可能在人工继续时清零，或包含前一轮的尝试；仅统计可见的增量。
  const base = events[0].phase === 'scheduled' ? events[0].count : 0
  group.attempts = latest.attempts ?? Math.max(...events.map(e => e.count)) - base
}

// 存储按新到旧排列，同一毫秒也保留写入顺序。活动任务只用来核对状态，不作为额外的历史事件。
export function episodes(history: Entry[], rows: Row[]): Episode[] {
  const last = new Map<string, Episode>()
  const byLatest = new Set<Episode>()
  const used = new Set<string>()
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]
    let group = last.get(entry.id)
    if (!group || !follows(group.latest, entry)) {
      const base = entry.id + ':' + (entry.episode ?? entry.at)
      let key = base
      for (let suffix = 2; used.has(key); suffix++) key = base + ':' + suffix
      used.add(key)
      group = {
        key, latest: entry, events: [], attempts: 0, outcome: 'archived', reason: ''
      }
      last.set(entry.id, group)
    }
    byLatest.delete(group)
    group.events.push(entry)
    group.latest = entry
    byLatest.add(group)
  }
  const current = new Map(rows.map(r => [r.id, r]))
  return [...byLatest].reverse().map(group => {
    summarize(group, last.get(group.latest.id) === group ? current.get(group.latest.id) : undefined)
    return group
  })
}
