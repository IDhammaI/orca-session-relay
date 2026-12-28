import type { OrcaWorkerApi, Disposable } from 'orca/worker'
import { backend, type Backend } from './cli'
import { Engine, type Clock } from './engine'

let stop: (() => void) | undefined

export async function connect(orca: OrcaWorkerApi, api: Backend, clock?: Clock) {
  const engine = new Engine(orca, api, clock)
  await engine.start()
  const handlers: Disposable[] = [
    orca.panels.handle('relay.get', () => engine.read()),
    orca.panels.handle('relay.config', change => engine.configure(change)),
    orca.panels.handle('relay.act', action => engine.act(action)),
    orca.panels.handle('relay.clear', ({ through }) => engine.clear(through)),
    orca.panels.handle('relay.sessions', () => engine.list()),
    orca.settings.onDidChange(({ key }) => {
      void engine.settingsChanged(key).catch(() => orca.log('无法同步插件设置'))
    }),
    orca.events.on('agent.status.changed', async event => {
      try { await engine.status(event) }
      catch { orca.log('状态更新失败，请在面板检查监测状态') }
    })
  ]
  return () => {
    engine.dispose()
    for (const handler of handlers) handler.dispose()
  }
}

export default async function activate(orca: OrcaWorkerApi) {
  stop = await connect(orca, backend())
}
export function deactivate() {
  stop?.()
  stop = undefined
}
