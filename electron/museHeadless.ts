import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { StringDecoder } from 'node:string_decoder'
import { MuseClient } from './museClient.ts'
import type { DriverLauncher } from './agentDrivers.ts'

const MAX_BYTES = 4 << 20

/** Asks Muse about itself over its own protocol, with no model turn; undefined when it would not answer in time. */
export function askMuse<T>(launcher: DriverLauncher & { bundledNode?: boolean }, use: (client: MuseClient) => Promise<T>,
  { cwd = tmpdir(), args = [], timeoutMs = 20_000 }: { cwd?: string; args?: string[]; timeoutMs?: number } = {}): Promise<T | undefined> {
  return new Promise(resolve => {
    const env: NodeJS.ProcessEnv = { ...process.env }
    if (launcher.bundledNode) env.ELECTRON_RUN_AS_NODE = '1'
    else delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(launcher.command, [...launcher.args, 'serve', ...args], { cwd, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    const client = new MuseClient({ cwd, prompt: '', readOnly: true, mcpServers: [], send: line => child.stdin?.write(`${line}\n`), onSession: () => {}, onEvent: () => {} })
    const decoder = new StringDecoder('utf8')
    let buffer = '', done = false
    const finish = (value?: T) => {
      if (done) return
      done = true
      clearTimeout(timer)
      client.close()
      child.stdin?.end()
      child.kill()
      resolve(value)
    }
    const timer = setTimeout(() => finish(), timeoutMs)
    child.stdin?.on('error', () => {})
    child.once('error', () => finish())
    child.once('close', () => finish())
    child.stdout?.on('data', chunk => {
      buffer += decoder.write(chunk)
      if (buffer.length > MAX_BYTES) { finish(); return }
      const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? ''
      for (const line of lines) client.receive(line)
    })
    child.once('spawn', () => { void use(client).then(finish, () => finish()) })
  })
}
