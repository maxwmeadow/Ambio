import fs from 'fs'
import { join } from 'path'
import { homedir } from 'os'

// The browser tool drives Ambio's Browser panel through a loopback endpoint the
// app writes to ~/.ambio/browser-endpoint.json while it runs (electron/browserAgent.ts).

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

export interface BrowserToolResult { [key: string]: unknown; content: Content[]; isError?: true }

/** Who is calling, so each agent keeps its own tab: Ambio's thread, else this server's process. */
export function browserCaller(env: NodeJS.ProcessEnv = process.env, pid = process.pid, host = 'unknown'): string {
  return env.AMBIO_THREAD_ID ? `thread:${env.AMBIO_THREAD_ID}` : `${host}:${pid}`
}

export async function browserCall(args: Record<string, unknown>, caller: string, discoveryFile = join(homedir(), '.ambio', 'browser-endpoint.json')): Promise<BrowserToolResult> {
  const failed = (text: string): BrowserToolResult => ({ content: [{ type: 'text', text }], isError: true })
  let endpoint: { url?: string; token?: string }
  try { endpoint = JSON.parse(fs.readFileSync(discoveryFile, 'utf8')) } catch { return failed('Ambio is not open. The browser tool needs the Ambio app running.') }
  if (!endpoint.url || !endpoint.token) return failed('Ambio is not open. The browser tool needs the Ambio app running.')
  const { op, ...rest } = args
  try {
    // The platform fetch: the daemon's token must never reach this endpoint, nor this one the daemon.
    const response = await globalThis.fetch(`${endpoint.url}/browser`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${endpoint.token}` },
      body: JSON.stringify({ op, args: rest, caller }), signal: AbortSignal.timeout(60_000),
    })
    const result = await response.json().catch(() => ({ error: 'Ambio answered without a result.' })) as { text?: string; image?: string; error?: string }
    if (!response.ok || result.error) return failed(result.error ?? 'The browser could not do that.')
    const content: Content[] = [{ type: 'text', text: result.text ?? '' }]
    if (result.image) content.push({ type: 'image', data: result.image, mimeType: 'image/png' })
    return { content }
  } catch (error) {
    return failed(error instanceof Error && error.name === 'TimeoutError' ? 'Ambio did not answer within a minute. The page may be stuck; try op read or open again.' : 'Ambio is not reachable. Make sure the Ambio app is open.')
  }
}
