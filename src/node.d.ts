// worker 只需这几个 Node 接口，插件无外部运行时依赖。
declare module 'node:child_process' {
  export function execFile(file: string, args: string[], opts: {
    encoding: 'utf8'; timeout: number; maxBuffer: number; windowsHide: boolean; shell: false
  }, callback: (error: Error | null, stdout: string) => void): unknown
}
declare module 'node:path' {
  export function join(...parts: string[]): string
  export function isAbsolute(file: string): boolean
}
declare module 'node:fs' { export function existsSync(path: string): boolean }
declare module 'node:process' { export const env: Record<string,string | undefined> }
