import { execFile } from 'node:child_process'
import { env } from 'node:process'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { classify, type Failure } from './policy'
import type { Catalog, Chat } from './protocol'

type Json = Record<string, unknown>
export type Target = Chat & { pane: string; workspace: string; updated: number }
export type Incident = { target: Target; failure: Failure }
export type Receipt = 'accepted' | 'refused' | 'unknown'
export interface Backend {
  list(): Promise<Catalog>
  inspect(id: string, pane: string): Promise<Incident | null>
  send(id: string): Promise<Receipt>
}
const guid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
const idPattern = new RegExp('^' + guid + '$', 'i')
const panePattern = new RegExp('^structured-agent-session-(' + guid + '):' + guid + '$', 'i')
export function localId(pane: string) { return panePattern.exec(pane)?.[1] }
export function validId(id: unknown): id is string { return typeof id === 'string' && idPattern.test(id) }
function object(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {}
}
function label(value: unknown, fallback = '') {
  return typeof value === 'string' ? value.replace(/[\s\u0000-\u001f]+/g, ' ').trim().slice(0, 96) || fallback : fallback
}
function parseChat(p: Json): Target | null {
  const id = p.orcaSessionId
  if (p.hostId !== 'local' || p.kind !== 'chat' || !validId(id) ||
      typeof p.paneKey !== 'string' || localId(p.paneKey) !== id ||
      typeof p.worktreeId !== 'string' || !p.worktreeId || !label(p.agent) || label(p.agent).length > 32 ||
      typeof p.updatedAt !== 'number' || !Number.isSafeInteger(p.updatedAt) || p.updatedAt <= 0) return null
  const project = label(p.repo), folder = label(p.workspace)
  return {
    id, title: label(p.title, '未命名会话'), agent: label(p.agent),
    project: [project, folder !== project ? folder : ''].filter(Boolean).join(' / ').slice(0, 80) || '本机',
    workspace: p.worktreeId, pane: p.paneKey, updated: p.updatedAt
  }
}
export function summary(c: Chat): Chat {
  return { id: c.id, title: c.title, project: c.project, agent: c.agent }
}
// Orca 的子进程中该值有时只是命令名，不能直接当路径使用，也不从当前目录查找。
export function resolveCli(source: Record<string,string | undefined> = env, exists = existsSync) {
  const dirs = [source.LOCALAPPDATA && join(source.LOCALAPPDATA, 'Programs'), source.ProgramFiles]
  const candidates = [source.ORCA_CLI_COMMAND?.trim(),
    ...dirs.filter(Boolean).map(base => join(base!, 'Orca', 'resources', 'bin', 'orca.exe'))]
  const exe = candidates.find(p => !!p && isAbsolute(p) && exists(p))
  if (!exe) throw new Error('未找到本机 Orca CLI')
  return exe
}
type Invoke = (args: string[]) => Promise<Json>
const invoke: Invoke = args => new Promise((resolve, reject) => {
  execFile(resolveCli(), ['agent', ...args, '--environment', 'local', '--json'], {
    encoding: 'utf8', timeout: 10_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, shell: false
  }, (error, output) => {
    try {
      if (error) throw error
      const reply = JSON.parse(output)
      if (!reply.ok || !reply.result) throw new Error()
      resolve(reply.result)
    } catch {
      // 不把原始回包或错误内容带到日志和通知。
      reject(new Error('无法核对 Orca 返回的状态'))
    }
  })
})
export const address = (id: string) => {
  if (!validId(id)) throw new Error('无效的本机会话')
  return 'orca_session_id:' + id
}
export function backend(run: Invoke = invoke): Backend {
  return {
    async list() {
      const data = await run(['list'])
      if (!Array.isArray(data.agents)) throw new Error('列表不可用')
      const unique = new Map<string, Target | null>()
      for (const entry of data.agents) {
        const p = object(entry)
        if (validId(p.orcaSessionId)) {
          const id = p.orcaSessionId
          unique.set(id, unique.has(id) ? null : parseChat(p))
        }
      }
      const chats = [...unique.values()].filter((x): x is Target => !!x)
        .sort((a, b) => b.updated - a.updated).map(summary)
      return { chats: chats.slice(0, 300), truncated: data.truncated === true || chats.length > 300 }
    },
    async inspect(id, pane) {
      const to = address(id)
      if (localId(pane) !== id) return null
      const place = await run(['show', to])
      if (place.kind !== 'chat' || place.orcaSessionId !== id ||
          !Array.isArray(place.places) || place.places.length !== 1) return null
      const p = object(place.places[0])
      const target = parseChat(p)
      if (!target || target.pane !== pane || target.id !== id || p.state !== 'done') return null
      const read = await run(['read', to, '--limit', '1'])
      if (read.kind !== 'chat' || read.agent !== target.agent || read.orcaSessionId !== id ||
          (read.state != null && read.state !== 'done') || !Array.isArray(read.entries) || read.entries.length !== 1) return null
      const tail = object(read.entries[0])
      if (tail.kind !== 'error') return null
      return { target, failure: classify([tail.text, tail.error].filter(x => typeof x === 'string').join(' ')) }
    },
    async send(id) {
      try {
        const receipt = await run(['send', address(id), '继续'])
        if (receipt.orcaSessionId && receipt.orcaSessionId !== id) return 'unknown'
        return receipt.status === 'accepted' || receipt.status === 'refused' ? receipt.status : 'unknown'
      } catch { return 'unknown' }
    }
  }
}
