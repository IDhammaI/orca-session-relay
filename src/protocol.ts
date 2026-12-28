export type Config = {
  enabled: boolean
  scope: 'all' | 'selected'
  mode: 'retry' | 'notify'
  limit: number
  delay: 'backoff' | '15' | '30' | '60' | '180'
  notify: boolean
}
export type Change = { [K in keyof Config]: { key: K; value: Config[K] } }[keyof Config]
export type Update = Change & { expected: string }
export type Phase = 'scheduled' | 'sending' | 'accepted' | 'running' | 'attention' | 'resolved' | 'skipped'
export type Chat = { id: string; title: string; project: string; agent: string }
export type Entry = Chat & {
  at: number; phase: Phase; reason: string; count: number
  // 仅用于展示一次恢复过程。旧记录没有这两个字段，count 仍由重试策略维护。
  episode?: string; attempts?: number
}
export type Row = Entry & { due: number; token: number }
export type Snapshot = {
  config: Config; rows: Row[]; muted: string[]; selected: string[]; history: Entry[]; delays: number[]
  started: number; revision: number; policyId: string; warning: string; capacity: boolean; at: number
}
export type Action = { id: string; op: 'mute' | 'unmute' | 'select' | 'deselect' | 'dismiss' | 'cancel'; token?: number }
export type Catalog = { chats: Chat[]; truncated: boolean }
declare module 'orca' {
  interface PluginRequests {
    'relay.get': { output: Snapshot }
    'relay.config': { input: Update; output: Snapshot & { conflict?: true } }
    'relay.sessions': { output: Catalog }
    'relay.act': { input: Action; output: Snapshot }
    'relay.clear': { input: { through: number }; output: Snapshot }
  }
  interface PluginPanelEvents { 'relay.changed': Snapshot }
}
