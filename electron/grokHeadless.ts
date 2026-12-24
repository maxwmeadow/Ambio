import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { StringDecoder } from 'node:string_decoder'
import { effortLabel, type ModelOption } from '../src/shared/agentDelivery.ts'
import type { DriverLauncher } from './agentDrivers.ts'

/**
 * Asks Grok Build about itself and the signed-in account over ACP, before any
 * session, which spends nothing. The methods are the ones in xAI's published
 * source (1.x); 2.x keeps those other apps use. None has been run signed in
 * here, so every caller copes with a Grok that refuses.
 */

/** Grok also reads Claude Code's settings; this keeps them from widening what it may do. */
export const GROK_ENV = { _GROK_CLAUDE_MARKER_OVERRIDE: '1' } as const

const MAX_BYTES = 4 << 20

export interface GrokConnection {
  /** Grok's answer to `initialize`. */
  initialized: any
  models?: any
  /** The answer to one request, or undefined when Grok refused it. */
  ask(method: string, params?: object): Promise<any>
  /** The same, for a caller that needs to know why. */
  request(method: string, params?: object): Promise<any>
}

/** The models Grok lists when it connects, with the thinking levels of each. */
export function grokModelState(initialized: any): any {
  const state = initialized?._meta?.modelState
  return Array.isArray(state?.availableModels) && state.availableModels.length ? state : undefined
}

/** A request refused because nobody is signed in. */
export function grokSignInRequired(error: unknown): boolean {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error
  return cause instanceof Error && 'code' in cause && cause.code === -32000 && /auth|sign(?:ed)?[ -]?in|log(?:ged)?[ -]?in|session expired/i.test(cause.message)
}

/** Runs `use` with Grok connected; undefined when it would not connect or did not finish in time. */
export function askGrok<T>(launcher: DriverLauncher & { bundledNode?: boolean }, use: (grok: GrokConnection) => Promise<T>, timeoutMs = 20_000): Promise<T | undefined> {
  return new Promise(resolve => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...GROK_ENV }
    if (launcher.bundledNode) env.ELECTRON_RUN_AS_NODE = '1'
    else delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(launcher.command, [...launcher.args, 'agent', '--no-leader', 'stdio'], { cwd: tmpdir(), env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    const decoder = new StringDecoder('utf8')
    const waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>()
    let buffer = '', nextId = 1, done = false
    const finish = (value?: T) => {
      if (done) return
      done = true
      clearTimeout(timer)
      for (const { reject } of waiting.values()) reject(new Error('Grok closed.'))
      waiting.clear()
      child.stdin?.end()
      child.kill()
      resolve(value)
    }
    const request = (method: string, params: object = {}) => new Promise<any>((resolve, reject) => {
      if (done) { reject(new Error('Grok closed.')); return }
      const id = nextId++
      waiting.set(id, { resolve, reject })
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
    // Grok wraps some of its own answers in a result with room for an error.
    const ask = (method: string, params?: object) => request(method, params).then(answer => answer?.error ? undefined : answer?.result ?? answer, () => undefined)
    const timer = setTimeout(() => finish(), timeoutMs)
    child.stdin?.on('error', () => {})
    child.once('error', () => finish())
    child.once('close', () => finish())
    child.stdout?.on('data', chunk => {
      if (done) return
      buffer += decoder.write(chunk)
      if (buffer.length > MAX_BYTES) { finish(); return }
      const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? ''
      for (const line of lines) {
        let message: any
        try { message = JSON.parse(line) } catch { continue }
        if (message?.method !== undefined) {
          // Nothing it might ask for is needed here.
          if (message.id !== undefined) child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Not available' } })}\n`)
          continue
        }
        const answered = waiting.get(message?.id)
        if (!answered) continue
        waiting.delete(message.id)
        if (message.error) answered.reject(Object.assign(new Error(String(message.error.message ?? 'Refused')), { code: message.error.code }))
        else answered.resolve(message.result)
      }
    })
    child.once('spawn', () => {
      void request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'ambio', title: 'Ambio', version: '1' } })
        .then(initialized => use({ initialized, models: grokModelState(initialized), ask, request })).then(finish, () => finish())
    })
  })
}

/** Grok's own four levels, for a model that has them without listing them. */
const LEVELS = ['low', 'medium', 'high', 'xhigh']

/** Grok's model list, each model with the thinking levels it offers, lowest first. */
export function grokAccountModels(state: any): ModelOption[] {
  const listed: any[] = Array.isArray(state?.availableModels) ? state.availableModels : []
  return listed.flatMap(model => {
    if (typeof model?.modelId !== 'string' || !/^[\w.:@/-]{1,100}$/.test(model.modelId)) return []
    const meta = model._meta ?? {}
    const offered: string[] = meta.supportsReasoningEffort !== true ? []
      : (Array.isArray(meta.reasoningEfforts) ? meta.reasoningEfforts : []).map((level: any) => typeof level === 'string' ? level : level?.value).filter((level: unknown) => typeof level === 'string' && /^\w{1,40}$/.test(level))
    const order = ['none', 'minimal', ...LEVELS, 'max']
    const levels = meta.supportsReasoningEffort !== true ? [] : offered.length ? [...new Set(offered)].sort((a, b) => order.indexOf(a) - order.indexOf(b)) : LEVELS
    return [{
      id: model.modelId, label: typeof model.name === 'string' && model.name ? model.name : model.modelId,
      ...(levels.length ? { thinkingLevels: levels.map(id => ({ id, label: effortLabel(id) })) } : {}),
      ...(levels.includes(meta.reasoningEffort) ? { defaultThinking: meta.reasoningEffort } : {}),
    }]
  })
}
