// The part of node:sqlite the host store uses. @types/node is pinned to Node
// 20 to match Electron 31, which has no node:sqlite; delete this file when
// `release-electron-upgrade` moves @types/node to the new Electron's Node.
declare module 'node:sqlite' {
  type SQLInputValue = null | number | bigint | string | Uint8Array
  type SQLOutputValue = null | number | bigint | string | Uint8Array
  interface StatementResultingChanges { changes: number | bigint; lastInsertRowid: number | bigint }
  interface StatementSync {
    run(...parameters: SQLInputValue[]): StatementResultingChanges
    get(...parameters: SQLInputValue[]): Record<string, SQLOutputValue> | undefined
    all(...parameters: SQLInputValue[]): Record<string, SQLOutputValue>[]
  }
  class DatabaseSync {
    constructor(location: string, options?: { open?: boolean; readOnly?: boolean })
    exec(sql: string): void
    prepare(sql: string): StatementSync
    close(): void
  }
}
