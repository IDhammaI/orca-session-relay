// 每次只准同一会话的一项检查占用 CLI。挂起任务按会话合并，撤销时不启动子进程。
type Pending = { start(): void; cancel(): void }
export const maxParallel = 4

export class Slots {
  private active = new Set<string>()
  private pending = new Map<string, Pending>()

  run<T>(id: string, work: () => Promise<T>): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      this.cancel(id)
      this.pending.set(id, {
        cancel: () => resolve(undefined),
        start: () => {
          this.active.add(id)
          void work().then(resolve, reject).finally(() => {
            this.active.delete(id)
            this.drain()
          })
        }
      })
      this.drain()
    })
  }

  cancel(id?: string) {
    if (id !== undefined) {
      this.pending.get(id)?.cancel()
      this.pending.delete(id)
    } else {
      for (const task of this.pending.values()) task.cancel()
      this.pending.clear()
    }
  }

  private drain() {
    for (const [id, task] of this.pending) {
      if (this.active.size >= maxParallel) break
      if (this.active.has(id)) continue
      this.pending.delete(id)
      task.start()
    }
  }
}
