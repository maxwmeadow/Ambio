import { effortLabel, type ModelOption } from './agentDelivery.ts'

export type ChatProviderKind ='openai' | 'anthropic' | 'google' | 'compatible'
export interface ChatProvider {
  id: string
  name: string
  kind: ChatProviderKind
  /** Managed ChatGPT OAuth connection rather than an API-key service. */
  auth?: 'chatgpt'
  baseUrl: string
  model: string
  /** Tokens the model can hold; unset uses the provider default. */
  contextWindow?: number
  /** Every model the service offered when it was tested; `model` is the default. */
  models?: string[]
  /** Each model's own reasoning levels, where the service lists them (ChatGPT's catalog). */
  thinking?: Record<string, ChatModelThinking>
  hasKey: boolean
  persistentKey: boolean
}
export interface ChatProviderInput {
  id?: string
  name: string
  kind: ChatProviderKind
  baseUrl: string
  model: string
  contextWindow?: number
  models?: string[]
  apiKey?: string
}
export interface ChatConnectionTest { models: string[]; detail: string }
/** A model's reasoning levels, as its service names them, and its own default. */
export interface ChatModelThinking { levels: string[]; default?: string }
export interface ChatConversation {
  id: string
  workspaceId: string
  rootPath: string
  providerId: string
  model: string
  /** The reasoning level the last turn used, for a model that has levels. */
  thinking?: string
  title: string
  /**
   * The latest turn was sent with /plan, so it may not change the project.
   * Every other turn works out whether to answer, plan or change code
   * (DECISIONS 2026-11-23).
   */
  plan: boolean
  createdAt: number
  updatedAt: number
  state: 'idle' | 'working' | 'waiting' | 'interrupted' | 'failed'
  error?: string
  /** Setup mapping is a finite, non-resumable session. */
  mappingAttemptId?: string
  /** The agent named the conversation; its title is no longer the first request. */
  titled?: boolean
  /** Follow-up receipts recorded before submission so a queue can recover safely. */
  sendReceipts?: Record<string, 'submitted' | 'acknowledged'>
  /** Why the last turn stopped short (out of usage, a service error). */
  failure?: import('./agentFailure').AgentFailure
  /** How full the model's context window is. */
  context?: import('./agentContext').ContextReading
}
export interface ChatPart {
  id: string
  fileTargets?: import('./agentFileActivity').AgentFileTarget[]
  /** reasoning: the model's own reasoning, where its service returns it. */
  kind: 'text' | 'tool' | 'reasoning'
  text: string
  tool?: string
  toolTarget?: string
  input?: string
  state?: string
  /** The to-do list this step wrote, whole. */
  todos?: import('./agentTodos').AgentTodoList
  /** The harness is still streaming this reasoning part. */
  live?: boolean
  /** When it was finished, or began. */
  at?: number
}
/** plan: a user message sent with /plan, as the harness recorded it. */
export interface ChatMessage { id: string; role: 'user' | 'assistant'; parts: ChatPart[]; plan?: boolean; createdAt?: number; completedAt?: number; stopped?: boolean }

/** Remove bold markdown markers (`**`) from reasoning prose while keeping code spans intact. */
export function normalizeThinkingText(text: string): string {
  if (!text.includes('**')) return text
  return text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|\*\*/g, match => (match === '**' ? '' : match))
}

/** A model can return its final answer in several adjacent text parts. */
export function chatMessageAnswer(message: ChatMessage | undefined): string {
  const parts = message?.parts ?? []
  let start = parts.length
  while (start > 0 && parts[start - 1].kind === 'text') start--
  return parts.slice(start).map(part => part.text.trim()).filter(Boolean).join('\n\n')
}
export interface ChatApproval { id: string; permission: string; patterns: string[] }
export interface ChatQuestion {
  id: string
  questions: Array<{ header: string; question: string; multiple?: boolean; options: Array<{ label: string; description: string }> }>
}
export interface ChatSnapshot {
  conversation: ChatConversation
  messages: ChatMessage[]
  approvals: ChatApproval[]
  questions: ChatQuestion[]
}
/**
 * model picks one of the service's models for this turn; unset keeps the
 * conversation's. thinking is one of that model's levels; unset keeps the
 * conversation's level while the model has it, else the model's default.
 */
export interface ChatSendInput { conversationId: string; text: string; plan?: boolean; model?: string; thinking?: string; requestId?: string; command?: string
  /** The composer chose a team: this conversation becomes its lead (docs/AGENT_TEAMS_PLAN.md). */
  team?: string
  /** The composer chose Ambio chat alone in a conversation a team leads: the team leads it no more. */
  leaveTeam?: true
  /** Each team member's own access level, by client, as the person set it for that agent. */
  teamAccess?: Record<string, import('./agentDelivery').AgentAccess> }

/** The models a conversation on this service can use, its default first. */
export function chatModels(provider: Pick<ChatProvider, 'model' | 'models'>): string[] {
  return [...new Set([provider.model, ...(provider.models ?? [])])]
}

/** The same models as pickers offer them, each with its own reasoning levels. */
export function chatModelOptions(provider: Pick<ChatProvider, 'model' | 'models' | 'thinking'>): ModelOption[] {
  return chatModels(provider).map(id => {
    const own = provider.thinking?.[id]
    if (!own?.levels.length) return { id, label: id }
    return {
      id, label: id,
      thinkingLevels: own.levels.map(level => ({ id: level, label: effortLabel(level) })),
      ...(own.default && own.levels.includes(own.default) ? { defaultThinking: own.default } : {}),
    }
  })
}

/** Whether a connection can take a message: it has a key, or the service runs on this computer. */
export function chatProviderUsable(provider: Pick<ChatProvider, 'hasKey' | 'baseUrl'>): boolean {
  if (provider.hasKey) return true
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(provider.baseUrl).hostname) } catch { return false }
}

/**
 * A model as a remote client chooses it for Ambio chat: the connection and
 * the model in one id, since a conversation stays on the connection it
 * started on. Model ids may hold slashes, so the separator is "::".
 */
export const chatRouteModel = (providerId: string, model: string) => `${providerId}::${model}`

export function chatRouteModelParts(id: string): { providerId: string; model: string } | null {
  const at = id.indexOf('::')
  return at > 0 && at < id.length - 2 ? { providerId: id.slice(0, at), model: id.slice(at + 2) } : null
}

/** Every model the usable connections offer, as a remote client's model menu lists them, the first connection's default first. */
export function chatRouteModels(providers: readonly ChatProvider[]): ModelOption[] {
  const usable = providers.filter(chatProviderUsable)
  return usable.flatMap(provider => chatModelOptions(provider).map(option => ({
    ...option, id: chatRouteModel(provider.id, option.id), label: usable.length > 1 ? `${option.label} (${provider.name})` : option.label,
  })))
}

/** The level a turn runs at: the one asked for if the model has it, else the model's default; none for a model without levels. */
export function chatThinking(provider: Pick<ChatProvider, 'thinking'>, model: string, ...wanted: Array<string | undefined>): string | undefined {
  const own = provider.thinking?.[model]
  if (!own?.levels.length) return undefined
  return wanted.find(level => level && own.levels.includes(level)) ?? (own.default && own.levels.includes(own.default) ? own.default : undefined)
}
// The harness compacts history against contextWindow, so too small a value
// trims early. Hosted models take 1M; compatible services are often local
// servers configured for less, so they start lower and can be raised.
export const CHAT_PROVIDER_DEFAULTS: Record<ChatProviderKind, { name: string; baseUrl: string; contextWindow: number }> = {
  openai: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', contextWindow: 1000000 },
  anthropic: { name: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', contextWindow: 1000000 },
  google: { name: 'Google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', contextWindow: 1000000 },
  compatible: { name: 'OpenAI-compatible', baseUrl: '', contextWindow: 128000 },
}
export const CHAT_CONTEXT_WINDOW_MIN = 8000
export const CHAT_CONTEXT_WINDOW_MAX = 10000000
export function chatContextWindow(provider: Pick<ChatProvider, 'kind' | 'contextWindow'>): number {
  return provider.contextWindow ?? CHAT_PROVIDER_DEFAULTS[provider.kind].contextWindow
}

/** What starts the map context the desktop adds after a message in Ambio chat. */
export const CHAT_CONTEXT_MARK = '\n\nAttached Ambio context (read-only):\n'
const HANDOFF = /^Check Ambio work order ([\w-]+) for project[^\n]*\n\n/

/** A message to Ambio chat without what the desktop added for the agent, and the work order an older Build turn created. */
export function chatRequest(text: string): { text: string; workOrderId?: string } {
  const handoff = HANDOFF.exec(text)
  const body = handoff ? text.slice(handoff[0].length) : text
  const context = body.indexOf(CHAT_CONTEXT_MARK)
  return { text: context >= 0 ? body.slice(0, context) : body, ...(handoff ? { workOrderId: handoff[1] } : {}) }
}
