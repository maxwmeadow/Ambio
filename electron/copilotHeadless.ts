import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import type { DriverLauncher } from './agentDrivers.ts'

/**
 * Asks Copilot CLI about the signed-in account over its headless connection
 * (`copilot --headless --stdio`: JSON-RPC with Content-Length headers), which
 * needs no session and spends no request. Checked on 1.0.98 and 1.0.129.
 */

const MAX_BYTES = 4 << 20

/** `connected` is false for a Copilot that has no such connection; `result` is absent when it refused the question. */
export interface CopilotAnswer { connected: boolean; result?: unknown }

export function askCopilot(launcher: DriverLauncher & { bundledNode?: boolean }, method: string, params: object = {}, timeoutMs = 20_000): Promise<CopilotAnswer> {
  return new Promise(resolve => {
    const env = { ...process.env }
    if (launcher.bundledNode) env.ELECTRON_RUN_AS_NODE = '1'
    else delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(launcher.command, [...launcher.args, '--headless', '--stdio'], { cwd: tmpdir(), env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    let buffer = Buffer.alloc(0), connected = false, done = false
    const finish = (result?: unknown) => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.stdin?.end()
      child.kill()
      resolve({ connected, ...(result !== undefined ? { result } : {}) })
    }
    const send = (id: number, name: string, params: object) => {
      const body = JSON.stringify({ jsonrpc: '2.0', id, method: name, params })
      child.stdin?.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
    }
    const receive = (message: { id?: unknown; method?: unknown; result?: unknown; error?: unknown }) => {
      // Notices such as account.authChanged carry account details and are not read.
      if (message.method !== undefined) return
      if (message.id === 1) {
        if (message.error) { finish(); return }
        connected = true
        send(2, method, params)
      } else if (message.id === 2) finish(message.error ? undefined : message.result)
    }
    const timer = setTimeout(() => finish(), timeoutMs)
    child.stdin?.on('error', () => {})
    child.once('error', () => finish())
    child.once('close', () => finish())
    child.stdout?.on('data', (chunk: Buffer) => {
      if (done) return
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > MAX_BYTES) { finish(); return }
      while (!done) {
        const end = buffer.indexOf('\r\n\r\n')
        if (end < 0) return
        const length = Number(/content-length:\s*(\d+)/i.exec(buffer.toString('latin1', 0, end))?.[1])
        if (!Number.isFinite(length)) { finish(); return }
        if (buffer.length < end + 4 + length) return
        const body = buffer.toString('utf8', end + 4, end + 4 + length)
        buffer = buffer.subarray(end + 4 + length)
        try { receive(JSON.parse(body)) } catch { finish(); return }
      }
    })
    child.once('spawn', () => send(1, 'connect', { supportedTaskKinds: [] }))
  })
}

/** An ACP session refused because no account is signed in. */
export function copilotSignInRequired(error: unknown): boolean {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error
  return cause instanceof Error && 'code' in cause && cause.code === -32000 && /authentication required/i.test(cause.message)
}
