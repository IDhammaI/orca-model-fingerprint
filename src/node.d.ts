// Worker 只用到这几个 Node 内置接口。
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function writeFileSync(path: string, data: string, encoding: 'utf8'): void
  export function mkdirSync(path: string, options: { recursive: true }): void
  export function statSync(path: string): { size: number; mtimeMs: number }
}
declare module 'node:os' { export function homedir(): string }
declare module 'node:path' { export function join(...parts: string[]): string }
declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(path: string, options?: { readOnly?: boolean })
    prepare(sql: string): { all(...params: (string | number)[]): Record<string, unknown>[] }
    close(): void
  }
}
declare module 'node:process' { export const env: Record<string, string | undefined> }
