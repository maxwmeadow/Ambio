/**
 * Slash commands in the message box. Ambio's own act at once (ask for a plan
 * first, start a conversation, attach context). The chosen agent's own (Claude
 * Code commands and skills, Codex skills, an ACP agent's advertised commands,
 * found by electron/agentCommands.ts) run on the conversation's connection.
 * A request on the following lines runs in that same session if the command succeeds.
 */

export interface AgentCommand {
  name: string
  description: string
  inputHint?: string
  /** A Codex skill's SKILL.md, sent with the turn so Codex loads it. */
  path?: string
}

/** An agent command as a remote client sees it: what to type for it, and no path, which stays on the computer. */
export interface AgentCommandView extends Omit<AgentCommand, 'path'> {
  token: string
}

/**
 * The agent command a remote client's message starts with, by the token the
 * host listed for it; the host adds the path.
 */
export function remoteCommandCall(text: string, commands: readonly AgentCommandView[], hostId: string): CommandCall | null {
  const found = commandInput(text)
  const command = found && commands.find(item => item.token === found.prefix + found.name)
  return found && command ? { name: command.name, args: found.args, standalone: !found.remainder, hostId } : null
}

/** A command a message starts with, and what follows it on that line. */
export interface CommandCall {
  name: string
  args: string
  path?: string
  hostId?: string
  standalone?: boolean
}

export interface AgentCommandScope {
  threadId?: string
  codexTransport?: 'app-server' | 'exec'
  transport?: 'acp' | 'print'
  refresh?: boolean
}

export function commandConnection(hostId: string, scope: AgentCommandScope): 'codex' | 'claude' | 'acp' | 'muse' | undefined {
  if (hostId === 'claude-code') return 'claude'
  if (hostId === 'codex' && scope.codexTransport !== 'exec') return 'codex'
  if (hostId === 'muse') return 'muse'
  if (hostId === 'antigravity-cli') return scope.transport === 'acp' ? 'acp' : undefined
  if (['copilot-cli', 'devin-cli', 'grok'].includes(hostId) && scope.transport !== 'print') return 'acp'
}

export function nativeMaintenance(connection: string | undefined, hasSession: boolean): AgentCommand[] {
  const compact = { name: 'compact', description: 'Compact the current conversation’s context' }
  if (connection === 'muse') return hasSession ? [compact] : []
  if (connection !== 'codex') return []
  const review = { name: 'review', description: 'Review the uncommitted changes with Codex' }
  return hasSession ? [review, compact] : [review]
}

/** Ambio's own commands; each acts in the message box and is never sent. */
export const AMBIO_COMMANDS = [
  { name: 'plan', description: 'Plan first: the agent draws a plan for you to approve before changing anything' },
  { name: 'worktree', description: 'Start this conversation in its own worktree' },
  { name: 'new', description: 'Start a new conversation' },
  { name: 'attach', description: 'Attach a sheet, system, file or function' },
  { name: 'mcp', description: 'Add or manage MCP servers for every agent' },
  { name: 'usage', description: 'See how much of this agent’s plan limits is used' },
  { name: 'usage-all', description: 'See the plan limits of every installed agent' },
] as const satisfies readonly AgentCommand[]

export type AmbioCommandName = typeof AMBIO_COMMANDS[number]['name']

/** The command name being typed at the start of the box ("/pla" gives "pla"), or null when none is. */
export function typedCommand(text: string): string | null {
  const found = /^\/([\w:.-]*)$/.exec(text)
  return found ? found[1] : null
}

/**
 * Commands matching what is typed, by name (starting with it first); by
 * description only when `by` asks, which the menu does when no name matches
 * in any group, so "/pl" finds /plan rather than a command about plans.
 */
export function matchCommands<T extends AgentCommand>(query: string, commands: readonly T[], by: 'name' | 'description' = 'name'): T[] {
  const needle = query.toLowerCase()
  if (by === 'description') return commands.filter(command => command.description.toLowerCase().includes(needle))
  const starts = commands.filter(command => command.name.toLowerCase().startsWith(needle))
  const contains = commands.filter(command => !starts.includes(command) && command.name.toLowerCase().includes(needle))
  return [...starts, ...contains]
}

/** The agent command a message starts with ("/plan the cache" gives plan and "the cache"), if it is one of the agent's. */
export function commandInput(text: string) {
  const found = /^([/$])([\w:.-]{1,120})(?:[ \t]+([^\r\n]*))?[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text.trimStart())
  if (!found) return null
  return { prefix: found[1], name: found[2], args: (found[3] ?? '').trim(), remainder: (found[4] ?? '').trim() }
}

const ambioOwns = (name: string) => AMBIO_COMMANDS.some(command => command.name === name)

export function commandToken(command: AgentCommand, hostId?: string): string {
  if (command.path && hostId === 'codex') return `$${command.name}`
  return `/${ambioOwns(command.name) ? `agent:${command.name}` : command.name}`
}

export function commandCall(text: string, commands: readonly AgentCommand[], hostId?: string): CommandCall | null {
  const found = commandInput(text)
  if (!found) return null
  const command = commands.find(item => hostId
    ? commandToken(item, hostId) === found.prefix + found.name || !!item.path && !ambioOwns(item.name) && found.prefix === '/' && found.name === item.name
    : found.prefix === '/' && item.name === found.name)
  if (!command) return null
  return { name: command.name, args: found.args, standalone: !found.remainder, ...(hostId ? { hostId } : {}), ...(command.path ? { path: command.path } : {}) }
}

/** The line that runs a command in an agent that reads slash commands. */
export const commandLine = (call: CommandCall) => `/${call.name}${call.args ? ` ${call.args}` : ''}`

/** A valid command call from the renderer, or undefined. */
export function validCommandCall(value: unknown): CommandCall | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { name, args, path, hostId, standalone } = value as Record<string, unknown>
  if (typeof name !== 'string' || !/^[\w:.-]{1,120}$/.test(name)) return undefined
  if (typeof args !== 'string' || args.length > 4000 || /[\r\n]/.test(args)) return undefined
  if (path !== undefined && (typeof path !== 'string' || path.length > 1024)) return undefined
  if (hostId !== undefined && (typeof hostId !== 'string' || !/^[\w-]{1,80}$/.test(hostId))) return undefined
  if (standalone !== undefined && typeof standalone !== 'boolean') return undefined
  return { name, args, ...(typeof path === 'string' ? { path } : {}), ...(typeof hostId === 'string' ? { hostId } : {}), ...(typeof standalone === 'boolean' ? { standalone } : {}) }
}
