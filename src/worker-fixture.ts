import { mockHost, mountWorker } from 'orca/testing'
import type { PluginEvents, OrcaWorkerApi } from 'orca/worker'
import { connect } from './worker'
import type { Clock } from './engine'
import type { Backend, Incident } from './cli'
import { classify } from './policy'
import type { Change, Config } from './protocol'

export const id = '00000000-0000-4000-8000-000000000001'
export const other = '00000000-0000-4000-8000-000000000002'
export const pane = (key: string) => 'structured-agent-session-' + key + ':' + other
type Status = PluginEvents['agent.status.changed']
class FakeClock implements Clock {
  time = 1_800_000_000_000
  now = () => this.time
  tasks = new Set<{ due: number; run: () => Promise<void> }>()
  later(run: () => Promise<void>, ms: number) {
    const task = { run, due: this.time + ms }
    this.tasks.add(task)
    return () => { this.tasks.delete(task) }
  }
  async advance(ms: number) {
    this.time += ms
    for (const task of [...this.tasks]) {
      if (task.due <= this.time && this.tasks.delete(task)) await task.run()
    }
  }
}

export async function fixture(config: Partial<Config> = { enabled: true }) {
  const clock = new FakeClock()
  const host = mockHost({ settings: config, results: { 'notifications.show': { delivered: true } } })
  const sent: string[] = []
  const checks: string[] = []
  const target = (key = id, at = clock.now()) => ({
    id: key, title: '示例会话', agent: 'codex', project: '项目', workspace: 'demo', pane: pane(key), updated: at
  })
  const incidents = new Map<string, Incident>()
  const api: Backend = {
    async list() { return { chats: [], truncated: false } },
    async inspect(key) { checks.push(key); return structuredClone(incidents.get(key) || null) },
    async send(key) { sent.push(key); return { status: 'accepted', requestId: other } },
    async wait() { return 'pending' }
  }
  let dispose: () => void, orca!: OrcaWorkerApi
  const mount = () => mountWorker({
    default: async w => { orca = w; dispose = await connect(w,api,clock) },
    deactivate: () => dispose()
  }, { host })
  const worker = await mount()
  const state = () => worker.request('relay.get')
  const configure = async (change: Change) => worker.request('relay.config', { ...change, expected: (await state()).policyId })
  const event = (key = id, part: Partial<Status> = {}): Status => ({
    workspaceId: 'demo', paneKey: pane(key), receivedAt: clock.now(), state: 'done',
    mainAgent: { state:'done', outcome:'failure', stateStartedAt:clock.now() }, ...part
  })
  const emit = (e: Status) => worker.emit('agent.status.changed', e)
  const fail = (key = id, text = '503 service unavailable') => {
    incidents.set(key, { target: target(key), failure: classify(text) })
    return emit(event(key))
  }
  return { api, sent, checks, host, orca, clock, worker, state, target, incidents, mount, fail, event, emit, configure }
}
