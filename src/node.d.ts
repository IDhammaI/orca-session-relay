// worker 只需这几个 Node 接口，插件无外部运行时依赖。
declare module 'node:child_process' {
  export function execFile(file: string, args: string[], opts: {
    encoding: 'utf8'; timeout: number; maxBuffer: number; windowsHide: boolean; shell: false
  }, callback: (error: (Error & { code?: number | string }) | null, stdout: string) => void): unknown
}
declare module 'node:crypto' {
  export function createHash(algorithm: 'sha256'): { update(text: string): { digest(encoding: 'hex'): string } }
  export function randomUUID(): string
}
declare module 'node:path' {
  export function join(...parts: string[]): string
  export function isAbsolute(file: string): boolean
}
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: URL, encoding: 'utf8'): string
}
declare module 'node:process' { export const env: Record<string,string | undefined> }
