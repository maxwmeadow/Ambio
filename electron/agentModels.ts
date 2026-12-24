import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import type { ModelOption } from '../src/shared/agentDelivery.ts'
import type { DriverLauncher } from './agentDrivers.ts'
import { askCopilot } from './copilotHeadless.ts'
import { askGrok, grokAccountModels } from './grokHeadless.ts'
import { askMuse } from './museHeadless.ts'
import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk'
import { readClaudeModels } from './claudeAgentSdk.ts'
import { CodexAppServer, codexAccessLevels, effortLabel } from './codexAppServer.ts'

/**
 * The models each agent Ambio runs can be asked to use, read the way that
 * agent itself publishes them. An agent with no list here is run with its own
 * default; the picker is not offered for it.
 *
 * Claude Code: the list it gives its SDK when it starts, with real version names.
 * Its aliases (`opus`) follow the newest version it knows; the rest are exact.
 * A version too old to say gives the aliases alone.
 * Codex: the model list it caches for its own picker (~/.codex/models_cache.json).
 * Copilot CLI: what the signed-in account is offered (`models.list` over its
 * headless connection). A Copilot too old for that gives the choices `copilot
 * help config` lists, which are every model there is.
 * Grok Build: what it lists when it connects, before any session.
 * Antigravity CLI: the saved catalog in antigravityCatalog.ts.
 */

// Used when Claude Code cannot be asked. `claude --effort` steps a level a
// model lacks down to the highest it has, so every alias offers them. No
// default: unchosen, Claude Code keeps the user's own effort setting.
const CLAUDE_EFFORT = ['low', 'medium', 'high', 'xhigh', 'max'].map(id => ({ id, label: effortLabel(id) }))
const CLAUDE_ALIASES: ModelOption[] = [
  { id: 'fable', label: 'Fable', thinkingLevels: CLAUDE_EFFORT },
  { id: 'opus', label: 'Opus', thinkingLevels: CLAUDE_EFFORT },
  { id: 'sonnet', label: 'Sonnet', thinkingLevels: CLAUDE_EFFORT },
  { id: 'haiku', label: 'Haiku', thinkingLevels: CLAUDE_EFFORT },
]

/**
 * Claude Code's own list as menu choices. `configured` is the model the
 * person's Claude Code settings name, which is what no choice runs with.
 */
export function claudeModels(listed: Array<Pick<ModelInfo, 'value' | 'resolvedModel' | 'displayName' | 'supportsEffort' | 'supportedEffortLevels'>>, configured?: string): ModelOption[] {
  const offered = listed.filter(model => validModel(model?.value) && typeof model.displayName === 'string')
  const fallback = offered.find(model => model.value === 'default')
  const inUse = configured ? offered.find(model => model.value === configured || model.resolvedModel === configured) : fallback
  const choices = offered.filter(model => model.value !== 'default')
  const used = choices.find(model => model.value === inUse?.value) ?? choices.find(model => !!inUse?.resolvedModel && model.resolvedModel === inUse.resolvedModel)
  return choices.map(model => {
    const levels = model.supportsEffort === false ? [] : (model.supportedEffortLevels ?? []).filter(level => /^\w{1,40}$/.test(level))
    // An alias resolves to another name; an exact model is its own.
    const moves = !!model.resolvedModel && model.resolvedModel !== model.value && !/\d/.test(model.value)
    return {
      id: model.value, label: model.displayName, detail: moves ? 'Moves to newer versions' : model.value,
      ...(model === used ? { isDefault: true } : {}),
      ...(levels.length ? { thinkingLevels: levels.map(id => ({ id, label: effortLabel(id) })) } : {}),
    }
  })
}

/** The model Claude Code's own settings choose, when they name one. */
function configuredClaudeModel(home: string): string | undefined {
  if (process.env.ANTHROPIC_MODEL) return process.env.ANTHROPIC_MODEL
  try {
    const { model } = JSON.parse(fs.readFileSync(join(process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'), 'settings.json'), 'utf8')) as { model?: unknown }
    return typeof model === 'string' && model ? model : undefined
  } catch { return undefined }
}

/** A model name a flag can carry safely. */
export function validModel(model: unknown): model is string {
  return typeof model === 'string' && /^[\w.:@/-]{1,100}$/.test(model)
}

export function codexModels(cache: string): ModelOption[] {
  try {
    const body = JSON.parse(cache) as { models?: Array<{ slug?: string; display_name?: string; visibility?: string; priority?: number }> }
    return (body.models ?? [])
      .filter(model => validModel(model.slug) && model.visibility !== 'hide')
      .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
      .map(model => ({ id: model.slug!, label: model.display_name || model.slug! }))
  } catch { return [] }
}

/** Copilot's `models.list`: the models this account may use, without those its organisation turned off. */
export function copilotAccountModels(result: any): ModelOption[] {
  const models: any[] = Array.isArray(result?.models) ? result.models : []
  const offered = models.filter(model => validModel(model?.id) && model.policy?.state !== 'disabled')
  return [...new Map(offered.map(model => [model.id as string, { id: model.id as string, label: typeof model.name === 'string' && model.name ? model.name : model.id as string }])).values()]
}

async function copilotOffered(launcher: DriverLauncher): Promise<ModelOption[]> {
  const { connected, result } = await askCopilot(launcher, 'models.list')
  return connected ? copilotAccountModels(result) : copilotModels(await readAgentOutput(launcher, ['help', 'config']))
}

/** The quoted choices listed under `model` in `copilot help config`. */
export function copilotModels(help: string): ModelOption[] {
  const lines = help.split(/\r?\n/)
  const start = lines.findIndex(line => /^\s*`model`:/.test(line))
  if (start < 0) return []
  const models: ModelOption[] = []
  for (const line of lines.slice(start + 1)) {
    const choice = /^\s+-\s+"([^"]+)"\s*$/.exec(line)
    if (choice) { if (validModel(choice[1])) models.push({ id: choice[1], label: choice[1] }); continue }
    if (models.length && !line.trim()) break
    if (/^\s*`[a-zA-Z]+`:/.test(line)) break
  }
  return models
}

/** What Grok lists when it connects, each model with its thinking levels; `grok models` gives an older one's names. */
async function grokOffered(launcher: DriverLauncher): Promise<ModelOption[]> {
  const listed = await askGrok(launcher, async ({ models, ask }) => models ?? await ask('_x.ai/models/list'))
  const models = grokAccountModels(listed)
  return models.length ? models : grokModels(await readAgentOutput(launcher, ['models']))
}

/** Native `grok models` catalog, excluding headings and sign-in messages. */
export function grokModels(output: string): ModelOption[] {
  return output.split(/\r?\n/).flatMap(line => {
    const match = /^\s*[-*]\s+(\S+)(?:\s+\(default\))?\s*$/.exec(line)
    return match && validModel(match[1]) ? [{ id: match[1], label: match[1] }] : []
  })
}

/** Muse's own list of models, each with its thinking levels, without a session or a turn. */
async function museModels(launcher: DriverLauncher): Promise<ModelOption[]> {
  const models = await askMuse(launcher, client => client.models(), { timeoutMs: 30_000 }) ?? []
  return models.filter(model => validModel(model?.modelId)).map(model => {
    const tiers: unknown[] = Array.isArray(model.reasoningEffortVariants) ? model.reasoningEffortVariants.map((entry: any) => entry?.tier) : []
    const levels = [...new Set(tiers.length ? tiers : Array.isArray(model.variants) ? model.variants : [])].filter((level): level is string => typeof level === 'string' && /^\w{1,40}$/.test(level))
    return {
      id: model.modelId, label: model.displayLabel || model.modelId,
      ...(levels.length ? { thinkingLevels: levels.map(id => ({ id, label: effortLabel(id) })) } : {}),
      ...(levels.includes(model.defaultReasoningEffort) ? { defaultThinking: model.defaultReasoningEffort } : {}),
    }
  })
}

export function readAgentOutput(launcher: DriverLauncher, args: string[], requireSuccess = false, extraEnv?: Readonly<Record<string, string>>): Promise<string> {
  return new Promise(resolve => {
    // Nothing is written to it: some CLIs (agy) read stdin even when told what to do.
    const child = spawn(launcher.command, [...launcher.args, ...args], { cwd: tmpdir(), windowsHide: true, env: { ...process.env, ...extraEnv, ...(launcher.bundledNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(launcher.command) })
    let output = ''
    const timer = setTimeout(() => child.kill(), 30000)
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', chunk => { if (output.length < 1 << 20) output += chunk })
    child.on('error', () => { clearTimeout(timer); resolve(requireSuccess ? '' : output) })
    child.on('close', code => { clearTimeout(timer); resolve(requireSuccess && code !== 0 ? '' : output) })
  })
}

const cache = new Map<string, { lookup: Promise<ModelOption[]>; expires: number; refreshing: boolean }>()

/** Discovery does not create a thread or send a model prompt. */
const CODEX_RETRY_MS = 60000
const codexCatalogs = new Map<string, { expires: number; userAgent?: string; settled?: boolean; lookup: Promise<{ models: ModelOption[]; userAgent: string }> }>()
export function inspectCodex(launcher: DriverLauncher & { bundledNode?: boolean }): Promise<{ models: ModelOption[]; userAgent: string }> {
  const key = JSON.stringify(launcher)
  const known = codexCatalogs.get(key)
  if (known && known.expires > Date.now()) return known.lookup
  const lookup = new Promise<{ models: ModelOption[]; userAgent: string }>(resolve => {
    const env = { ...process.env }
    if (launcher.bundledNode) env.ELECTRON_RUN_AS_NODE = '1'
    else delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(launcher.command, [...launcher.args, 'app-server'], { cwd: tmpdir(), env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    let userAgent = ''
    const client = new CodexAppServer({ cwd: tmpdir(), prompt: '', readOnly: true, send: line => child.stdin?.write(`${line}\n`), onSession: () => {}, onEvent: () => {}, onServer: version => { userAgent = version } })
    let buffer = ''
    const decoder = new StringDecoder('utf8')
    let finished = false
    const finish = (models: ModelOption[]) => {
      if (finished) return
      finished = true; clearTimeout(timer); client.close(); child.stdin?.end(); child.kill(); resolve({ models: models.filter(model => validModel(model.id)), userAgent })
    }
    const timer = setTimeout(() => finish([]), 15000)
    child.stdin?.on('error', () => {})
    child.once('error', () => finish([])); child.once('close', () => finish([]))
    child.stdout.on('data', chunk => {
      buffer += decoder.write(chunk)
      const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? ''
      if (buffer.length > 1 << 20) { finish([]); return }
      for (const line of lines) client.receive(line)
    })
    child.once('spawn', () => { void client.models().then(finish, () => finish([])) })
  })
  codexCatalogs.set(key, { expires: Date.now() + 300000, lookup })
  void lookup.then(result => {
    const entry = codexCatalogs.get(key)
    if (entry?.lookup !== lookup) return
    entry.settled = true
    // A server that would not start is tried again after a minute, not on
    // every host-list read (which would start one per poll).
    if (!result.userAgent) entry.expires = Date.now() + CODEX_RETRY_MS
    else entry.userAgent = result.userAgent
  })
  return lookup
}
export async function codexAppServerModels(launcher: DriverLauncher): Promise<ModelOption[]> { return (await inspectCodex(launcher)).models }
/** Whether a host-list read is still waiting on Codex's server for its levels. */
export function codexAccessPending(launcher: DriverLauncher): boolean {
  const entry = codexCatalogs.get(JSON.stringify(launcher))
  return !entry || !entry.settled
}
/** Host-list reads never wait for a process: a cold lookup runs in the background. */
export function codexAvailableAccess(launcher: DriverLauncher) {
  const entry = codexCatalogs.get(JSON.stringify(launcher))
  if (entry && entry.expires > Date.now()) return codexAccessLevels(entry.userAgent ?? '')
  void inspectCodex(launcher)
  return codexAccessLevels('')
}

/**
 * Bounded catalog caching, separated by the actual executable selection.
 * `fresh` asks the agent again now (the user's Refresh models): an update
 * installed in place keeps the same executable, so nothing else would notice
 * it before the cache expires. Codex's own server lookup is asked again too.
 */
export function listModels(hostId: string, launcher: DriverLauncher | undefined, home: string, { fresh = false } = {}): Promise<ModelOption[]> {
  const key = JSON.stringify([hostId, launcher?.command, launcher?.args, home])
  const known = cache.get(key)
  // Refreshes asked for together share one fresh lookup.
  if (known && (fresh ? known.refreshing : known.expires > Date.now())) return known.lookup
  if (fresh && hostId === 'codex' && launcher) codexCatalogs.delete(JSON.stringify(launcher))
  const lookup = (async (): Promise<ModelOption[]> => {
    if (hostId === 'claude-code') {
      const offered = launcher ? claudeModels(await readClaudeModels(launcher, tmpdir()).catch(() => []), configuredClaudeModel(home)) : []
      return offered.length ? offered : CLAUDE_ALIASES
    }
    if (hostId === 'codex') {
      const live = launcher ? await codexAppServerModels(launcher) : []
      if (live.length) return live
      try { return codexModels(fs.readFileSync(join(process.env.CODEX_HOME ?? join(home, '.codex'), 'models_cache.json'), 'utf8')) } catch { return [] }
    }
    if (!launcher) return []
    if (hostId === 'grok') return grokOffered(launcher)
    if (hostId === 'muse') return museModels(launcher)
    if (hostId === 'copilot-cli') return copilotOffered(launcher)
    return []
  })()
  const entry = { lookup, expires: Date.now() + 300000, refreshing: fresh }
  cache.set(key, entry)
  // A lookup that found nothing is tried again next time.
  const discard = () => { if (cache.get(key) === entry) cache.delete(key) }
  void lookup.then(models => {
    entry.refreshing = false
    // So is one that only had the names Ambio falls back to.
    if (!models.length || models === CLAUDE_ALIASES) discard()
  }, discard)
  return lookup
}
