export type DeliveryRoute = 'run' | 'open' | 'copy'
export type CodexTransport = 'app-server' | 'exec'
export interface DeliveryUsage { scope?: 'thread'; inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningOutputTokens: number; totalTokens: number }

/**
 * Supported terminal routes, independent of what happens to be installed.
 * `provider` is who the CLI sends project code to, named in setup.
 */
export const CLI_CLIENTS = [
  { id: 'claude-code', label: 'Claude Code CLI', provider: 'Anthropic' },
  { id: 'copilot-cli', label: 'GitHub Copilot CLI', provider: 'GitHub' },
  { id: 'codex', label: 'Codex CLI', provider: 'OpenAI' },
  { id: 'grok', label: 'Grok Build CLI', provider: 'xAI' },
  { id: 'muse', label: 'Muse Code CLI', provider: 'Meta' },
  { id: 'cursor-cli', label: 'Cursor CLI', provider: 'Cursor' },
  { id: 'devin-cli', label: 'Devin CLI', provider: 'Cognition' },
  { id: 'antigravity-cli', label: 'Antigravity CLI', provider: 'Google' },
] as const

/**
 * Clients merged into another. Saved choices, runs, sessions and CLI locations
 * that name one are read as the client that remains.
 */
const RETIRED_CLIENTS: Record<string, string> = {
  // agy 1.5 serves ACP itself; Antigravity CLI uses it for the models it offers.
  'antigravity-acp': 'antigravity-cli',
}

export function currentClientId(id: string): string {
  return RETIRED_CLIENTS[id] ?? id
}

/** A client as the desktop names it, for a place that has no host list of its own (the phone). */
export function clientLabel(id: string): string {
  const current = currentClientId(id)
  if (current === CHAT_DELIVERY) return 'Ambio chat'
  return CLI_CLIENTS.find(client => client.id === current)?.label ?? current
}

/** A client named in a sentence: "Claude Code", not "Claude Code CLI". */
export const agentName = (id: string) => clientLabel(id).replace(/ CLI$/, '')

/** External clients sharing an existing installer's connection files. */
export const SHARED_APP_CLIENTS = [
  { id: 'claude-code-vscode', installer: 'claude-code', label: 'Claude Code in VS Code', modality: 'vscode' },
  { id: 'claude-code-jetbrains', installer: 'claude-code', label: 'Claude Code in JetBrains', modality: 'editor' },
  { id: 'codex-ide', installer: 'codex', label: 'Codex IDE extension', modality: 'vscode' },
  { id: 'codex-app', installer: 'codex', label: 'Codex desktop app', modality: 'desktop' },
  { id: 'copilot', installer: 'copilot-cli', label: 'GitHub Copilot in VS Code', modality: 'vscode' },
] as const

export function installerHostId(id: string): string {
  return SHARED_APP_CLIENTS.find(client => client.id === id)?.installer ?? id
}

export const APP_CLIENTS = [
  { id: 'claude-desktop', label: 'Claude Desktop' },
  { id: 'antigravity', label: 'Antigravity (App & IDE)' },
  { id: 'cursor', label: 'Cursor IDE' },
  { id: 'windsurf', label: 'Windsurf IDE' },
  { id: 'jetbrains', label: 'JetBrains AI Assistant' },
  { id: 'zed', label: 'Zed Editor' },
  ...SHARED_APP_CLIENTS,
] as const

export interface DeliveryHost {
  id: string
  label: string
  route: DeliveryRoute
  available: boolean
  detail: string
  /** The CLI entry file (the script when using bundled Node), never credentials. */
  executablePath?: string
  executableOverride?: string
  discoveryError?: string
  /** The registered native sign-in provider for this CLI. */
  signIn?: import('./agentSignIn').AgentSignInHost
  /** The access levels this agent can be run at; unset runs it with full access only. */
  access?: AgentAccess[]
  /** The levels are still being found out (Codex's server is asked once); read the list again shortly. */
  accessPending?: boolean
  /** It has finished a turn on this computer: proof it starts and is signed in, for a client whose sign-in cannot be asked. */
  worked?: boolean
}

/**
 * How much an agent Ambio runs may do without asking, chosen per agent.
 * Questions go to the conversation's permission card; no answer is a no.
 */
export type AgentAccess = 'confirm' | 'edits' | 'auto' | 'full'

export const AGENT_ACCESS: { id: AgentAccess; label: string; hint: string }[] = [
  { id: 'confirm', label: 'Ask me', hint: 'Reading runs freely; it asks you before it edits a file or runs a command.' },
  { id: 'edits', label: 'Allow edits', hint: 'It edits files in the project freely and asks before it runs a command.' },
  { id: 'auto', label: 'Auto', hint: 'The agent’s own safety check runs ordinary steps and refuses risky ones.' },
  { id: 'full', label: 'Full access', hint: 'Everything runs without asking. Use it on projects and computers you trust.' },
]

export const isAgentAccess = (value: unknown): value is AgentAccess => AGENT_ACCESS.some(level => level.id === value)

/** The most an agent offers without going above a level: how a team's task runs when its route lacks its agent's chosen level. */
export function accessAtMost(ceiling: AgentAccess, offered: readonly string[]): AgentAccess | undefined {
  const top = AGENT_ACCESS.findIndex(level => level.id === ceiling)
  return AGENT_ACCESS.slice(0, top + 1).reverse().find(level => offered.includes(level.id))?.id
}

/**
 * The level suggested when an agent is first chosen, never preselected: the
 * agent's own safety check where it has one, else full access (DECISIONS
 * 2026-11-05).
 */
export function recommendedAgentAccess(levels: AgentAccess[]): AgentAccess | undefined {
  return levels.includes('auto') ? 'auto' : levels.includes('full') ? 'full' : levels[0]
}

/** Where an agent words a level its own way. */
export function agentAccessDescriptions(hostId: string): Partial<Record<AgentAccess, string>> | undefined {
  if (hostId === 'antigravity-cli') return {
    confirm: 'Follows your Antigravity permission settings and asks here when they say to. As installed, it edits files in the project freely and asks before it runs a command.',
    edits: 'It edits files in the project freely, and asks here before it runs a command.',
    auto: 'Antigravity checks each step itself, runs the safe ones and asks here about the rest. Needs its terminal sandbox.',
  }
  if (hostId === 'muse') return {
    confirm: 'Muse edits files and runs ordinary commands inside its sandbox, and asks here about anything risky or outside it.',
    edits: 'Muse edits files in the project freely, and asks here before each command your Muse rules do not already allow.',
    auto: 'The same as Ask me, but Muse’s own reviewer decides, and asks here when it cannot.',
    full: 'Everything runs without asking, outside Muse’s sandbox. Use it on projects and computers you trust.',
  }
  if (hostId === 'copilot-cli') return {
    auto: 'Copilot checks each step itself, runs the ones it judges safe and asks here about the rest.',
  }
  return hostId === 'codex' ? {
    confirm: 'Codex works inside the project sandbox and asks here when an action needs more access. A /plan turn stays read-only.',
    auto: 'Codex keeps the same sandbox; its native safety reviewer decides requests for more access. Routine actions inside the sandbox run without review.',
  } : undefined
}

export interface DeliveryRun {
  codexTransport?: CodexTransport
  command?: import('./agentCommands').CommandCall
  /** The approval policy a native Codex turn ran with, derived from its access level. */
  codexApproval?: 'never' | 'on-request'
  serverVersion?: string
  /** The exact model the client said it ran, whatever was asked for. */
  usedModel?: string
  usage?: DeliveryUsage
  /** How full the agent's context window is, for a client that says. */
  context?: import('./agentContext').ContextReading
  key: string
  workspaceId: string
  messageId: string
  revision: string
  hostId: string
  rootPath: string
  state: 'starting' | 'running' | 'stopping' | 'completed' | 'failed' | 'launch-failed' | 'stopped' | 'interrupted'
  detail: string
  logPath: string
  startedAt: number
  pid?: number
  processIdentity?: string | null
  /** The conversation this run answers. */
  threadId?: string
  /** The host's own session, kept so the conversation's next turn can continue it. */
  sessionId?: string
  /** How an ACP client ran: Copilot CLI can fall back to its print mode. */
  transport?: 'acp' | 'print'
  model?: string
  thinking?: string
  /** The access level the turn was started at, when the person chose one. */
  access?: AgentAccess
  /** The run takes messages while it works (DeliveryRunner.steer). */
  canSteer?: boolean
  /** This run continued the session an earlier turn left behind. */
  resumed?: boolean
  /** What the agent runs in the background: still going with the conversation's latest turn, finished with the turn it finished in. */
  tasks?: import('./backgroundTasks').BackgroundTask[]
  /** What the turn saved to its client's own memory; the text for Undo is kept beside the receipt. */
  memory?: import('./memory').SavedNote[]
  /** The instruction files the client said it loaded. */
  instructionFiles?: string[]
  /** This agent takes no message until its background work ends (a one-shot CLI run). */
  tasksHold?: boolean
  /** The agent's own to-do list as this turn left it; unset when the turn never touched it. */
  todos?: import('./agentTodos').AgentTodoList
  /** Finite setup mapping; never resumed as ordinary work. */
  mappingAttemptId?: string
  /** The agent finished a prompt early and is waiting in the same mapping session. */
  mappingPaused?: boolean
  /** Why the turn stopped short, when it did (out of usage, signed out, a service error). */
  failure?: import('./agentFailure').AgentFailure
  /** The run belongs to a team: the lead's conversation, or one of its tasks (docs/AGENT_TEAMS_PLAN.md). */
  team?: { sessionId: string; taskId?: string }
}

export const MAPPING_DRAFT_GUIDANCE = 'Treat all included repositories as one product. Inspect each before grouping. Trace features across UI, APIs and implementation, and give comparable responsibilities comparable detail. A system may span repositories. Never turn a Git root into a parent just because it is a repository. Check for a whole frontend or backend buried under a catch-all heading. Preserve deliberate human groupings and draw only supported connections. Use Ambio edit_systems to save small chunks as you go. Keep scratch work in memory and avoid long inline shell commands. Do not write any files in the project, including temporary scripts or mapping JSON. If a command fails or a write is refused, proceed using read-only inspection and submit the map through Ambio. Before submitting, call session_status with missingOffset: 0 and check sourceCoverage. Read all missing-file pages using nextOffset as missingOffset before adding the missing files. Recheck from offset 0 after saving more chunks. When session_status lists unhosted systems, set host on each unless that host never ships its code.'

/** One thing a running agent said or did, as the host reported it. */
export interface DeliveryEvent {
  fileTargets?: import('./agentFileActivity').AgentFileTarget[]
  /** Stable provider item identity; later snapshots replace the earlier activity. */
  id?: string
  status?: string
  /** What a tool was asked to do (its arguments), where it says more than the row's label. */
  input?: string
  /** The whole command a shell step runs. Read as it passes for what it touches (shared/shellWork.ts), never stored. */
  command?: string
  output?: string
  diff?: string
  exitCode?: number | null
  at: number
  /** thinking: the agent's own summary of its reasoning, where the host reports one.
   *  sent: a message the user sent into the running turn, once the agent took it in.
   *  compacted: the agent summarized the conversation to free its context. */
  kind: 'text' | 'tool' | 'error' | 'thinking' | 'sent' | 'compacted'
  text: string
  /** Text the agent is still writing; replaced as it grows and dropped when the message is complete. */
  live?: boolean
  /** On an error: the agent is signed out; the turn offers its sign-in. */
  signIn?: import('./agentSignIn').AgentSignInHost
  /** On an error: why the turn stopped, as one shape for every client. */
  failure?: import('./agentFailure').AgentFailure
}

export interface DeliveryRequest {
  codexTransport?: CodexTransport
  codexReview?: boolean
  workspaceId: string
  messageId: string
  hostId: string
  mappingAttemptId?: string
  /** The model to run the agent with; unset uses the agent's own default. */
  model?: string
  thinking?: string
  /** Where an agent Ambio starts works: the project's own checkout (the
   *  default), or a new worktree of its own on an ambio/ branch, so several
   *  can work at once (docs/GIT_AND_PROJECT_SHAPES.md stage 4). A follow-up
   *  turn keeps the worktree its conversation started in. */
  where?: 'here' | 'worktree'
  /** How much the agent may do without asking, for an agent that offers levels (DeliveryHost.access). */
  access?: AgentAccess
  /** Native operation selected for this turn (src/shared/agentCommands.ts). */
  command?: import('./agentCommands').CommandCall
  /** The composer chose a team: this conversation becomes its lead (docs/AGENT_TEAMS_PLAN.md). */
  team?: string
  /** The composer chose one agent in a conversation a team leads: the team leads it no more. */
  leaveTeam?: true
  /** Each team member's own access level, by client, as the person set it for that agent. */
  teamAccess?: Record<string, AgentAccess>
}

/** A model an agent can be asked to use. */
export interface ModelOption {
  id: string
  label: string
  /** Other IDs of the same model, such as one that also names a thinking level. */
  aliases?: string[]
  /** What sets it apart from the others: whether it moves on to newer versions, or the exact model. */
  detail?: string
  /** The model the agent uses when none is chosen. */
  isDefault?: boolean
  thinkingLevels?: Array<{ id: string; label: string }>
  defaultThinking?: string
}

/** An effort level's name as the menu shows it: the service's own values, capitalized ("xhigh" reads "Extra high"). */
export function effortLabel(level: string): string {
  return level === 'xhigh' ? 'Extra high' : level.charAt(0).toUpperCase() + level.slice(1)
}

export interface DeliveryResult {
  detail: string
  run?: DeliveryRun
}

export interface MappingAttempt {
  id: string
  workspaceId: string
  rootId: string
  messageId?: string
  state: 'mapping' | 'submitted' | 'cancelled'
  proposalId?: string
  notes: string[]
  systemCount?: number
  startedAt: number
  submittedAt?: number
  endedAt?: number
}

/** Launcher memory only; never stored in browser state or launch receipts. */
export interface MappingBinding { attempt: MappingAttempt; token: string }

/** The picker value while no agent is chosen: nothing can be sent. */
export const NO_DELIVERY = ''

/**
 * Where a new request goes before the user says otherwise: where they sent
 * the last one in this project, else their default agent, else an agent Ambio
 * runs that is connected to Ambio right now, else one Ambio is installed in,
 * else the first one found.
 * Only agents Ambio runs take a message (DECISIONS 2026-11-16).
 *
 * remembered is null when the user has never chosen here.
 */
export function chooseDeliveryHost({ hosts, remembered, preferred, liveIds, installedIds }: {
  hosts: DeliveryHost[]
  /** The default agent from Settings, for a project where nobody chose another. */
  preferred?: string
  remembered: string | null
  liveIds: string[]
  installedIds: string[]
}): string {
  const runnable = hosts.filter(host => host.route === 'run' && host.available)
  const usable = (id: string) => runnable.some(host => host.id === id)
  if (remembered === CHAT_DELIVERY || remembered?.startsWith(`${CHAT_DELIVERY}:`)) return CHAT_DELIVERY
  // A team (AGENT_TEAMS_PLAN §8): the message box starts it on its first lead that can run.
  if (remembered?.startsWith('team:')) return remembered
  if (remembered && usable(remembered)) return remembered
  if (preferred === CHAT_DELIVERY || preferred && usable(preferred)) return preferred
  const live = liveIds.find(usable)
  if (live) return live
  return (runnable.find(host => installedIds.includes(host.id)) ?? runnable[0])?.id ?? NO_DELIVERY
}

/** The picker value for a conversation with Ambio's own chat agent. */
export const CHAT_DELIVERY = '@chat'

/**
 * How to use the panel with each destination, and what the agent can do from
 * it, written for the person choosing. Behind the info button beside the
 * picker; which ones have been tested is recorded in docs/INBOX_PROTOCOL.md.
 */
export interface DestinationGuide {
  /** What has to be true on this computer before it works. */
  need: string[]
  how: string[]
  can: string[]
}

/**
 * Agents Ambio runs are given every permission they offer, so a turn never
 * stops on a step nobody is there to approve. Said in each of their guides.
 */
const FULL_ACCESS = 'Ambio runs it with your account\u2019s full permissions so it never stops to ask. Use it on projects and computers you trust.'

const STARTED = (name: string, extra = 'It remembers the conversation from one message to the next.'): string[] => [
  `Choose ${name} and send. Ambio starts it in this project for you; nothing else needs to be open.`,
  'What it says and does streams into the conversation as it works; its answer follows, with the work folded above it.',
  `Keep replying in the same conversation. ${extra}`,
]

export const DESTINATION_GUIDE: Record<string, DestinationGuide> = {
  grok: {
    need: ['Grok Build CLI installed and signed in. Nothing needs to be open.'],
    how: STARTED('Grok Build CLI'),
    can: [
      'Edits files and runs commands as your message asks, at the access level you choose. What it needs to ask, it asks in the conversation.',
      'A /plan turn uses Grok’s read-only sandbox to draw a plan for you to approve. On Windows, choose another agent for /plan or guided setup mapping.',
    ],
  },
  muse: {
    need: ['Muse Code CLI installed and signed in. Nothing needs to be open.'],
    how: STARTED('Muse Code CLI'),
    can: ['Edits files and runs commands as your message asks, at the access level you choose. What it needs to ask, it asks in the conversation.', '/plan: is told to read and draw a plan without changing project files; Muse’s configured permissions still apply.'],
  },
  [CHAT_DELIVERY]: {
    need: ['A ChatGPT plan or API connection from Settings → Connections.'],
    how: [
      'Choose a connection and model for a new conversation.',
      'Choose Ambio chat and send. The reply streams in here.',
      'A conversation keeps its connection. You can switch models available on that connection.',
    ],
    can: [
      'Answers questions, plans, or changes your code, as your message asks, asking you before each change it makes.',
      '/plan: draws the change on your map for you to approve, without changing code.',
    ],
  },
  'claude-code': {
    need: ['Claude Code installed on this computer. Sign in here or in Settings → Agents.'],
    how: STARTED('Claude Code'),
    can: [
      'Edits files and runs commands as your message asks, at the access level you choose.',
      '/plan: reads your code and map and can run commands, with its file-editing tools switched off, and draws a plan for you to approve.',
      'You choose how much it may do without asking: Ask me, Allow edits, Auto (Claude’s own safety check) or Full access. Its questions appear in the conversation; no answer within about two minutes is a no.',
      'While it works you can send it more: your message joins the turn under way.',
      'It uses the MCP servers you set up in Claude Code as well as Ambio’s.',
    ],
  },
  codex: {
    need: ['Codex installed on this computer.'],
    how: [...STARTED('Codex'), 'Send corrections while it works. Send /review to have Codex review your current changes and report its findings here.'],
    can: [
      'Full access with no sandbox: it edits files and runs any command without asking, doing what your message asks.',
      '/plan: can read and run anything, and is told to plan without changing files; outside Windows it also runs in a read-only sandbox.',
      'You choose how much it may do without asking. At Ask me it uses a project sandbox and asks here for extra access; a /plan turn keeps its restrictions.',
    ],
  },
  'copilot-cli': {
    need: ['GitHub Copilot CLI installed on this computer and signed in to GitHub. Nothing needs to be open.'],
    how: STARTED('Copilot CLI'),
    can: [
      'Edits files and runs commands as your message asks, at the access level you choose. What it needs to ask, it asks in the conversation.',
      '/plan: can use every tool except writing files while it plans.',
    ],
  },
  'antigravity-cli': {
    need: ['Antigravity CLI installed on this computer, up to date and signed in with Google. Nothing needs to be open.'],
    how: [...STARTED('Antigravity CLI'), 'Send corrections while it works.'],
    can: [
      'Edits files and runs commands as your message asks, at the access level you choose. What it needs to ask, it asks in the conversation.',
      '/plan: works in Antigravity\u2019s plan mode, which does not change files.',
      'Your Antigravity permission settings still apply.',
    ],
  },
  'cursor-cli': {
    need: ['Cursor\u2019s CLI installed on this computer and signed in.', 'Ambio added to Cursor once, from Settings \u2192 Agents.'],
    how: STARTED('Cursor CLI'),
    can: [
      'Edits files and runs commands without asking, doing what your message asks.',
      '/plan: works in Cursor\u2019s plan mode, which does not change files.',
      FULL_ACCESS,
    ],
  },
  'devin-cli': {
    need: ['Devin CLI installed on this computer and signed in. Nothing needs to be open.'],
    how: STARTED('Devin CLI'),
    can: [
      'Everything it asks to do is approved without asking you, and it does what your message asks.',
      '/plan: can run commands while it plans; any change to your files is refused.',
      FULL_ACCESS,
    ],
  },
}

/** Each CLI's own install instructions. */
export const INSTALL_GUIDE: Record<string, string> = {
  'claude-code': 'https://code.claude.com/docs/en/setup',
  codex: 'https://developers.openai.com/codex/cli',
  'antigravity-cli': 'https://antigravity.google/docs/cli',
  'copilot-cli': 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli',
  'cursor-cli': 'https://cursor.com/cli',
  'devin-cli': 'https://docs.devin.ai/cli',
  grok: 'https://docs.x.ai/build/overview',
  muse: 'https://dev.meta.ai/docs/muse-code',
}

/** What starts each CLI in a terminal. */
export const TERMINAL_COMMAND: Record<string, string> = {
  'claude-code': 'claude', codex: 'codex', 'antigravity-cli': 'agy', 'copilot-cli': 'copilot',
  'cursor-cli': 'cursor-agent', 'devin-cli': 'devin', grok: 'grok', muse: 'muse',
}

export type AgentToolSetup = 'configured' | 'missing' | 'unavailable'

/** Whether a CLI that reads Ambio only from an app's settings will find it working there. */
export function toolSetupOf(host: { configured: boolean; unreadablePaths: string[]; problems?: unknown[] } | undefined): AgentToolSetup {
  if (!host) return 'unavailable'
  return host.configured && !host.problems?.length ? 'configured' : host.unreadablePaths.length ? 'unavailable' : 'missing'
}

/**
 * Agents Ambio runs whose CLI has no way to be handed Ambio's MCP server for a
 * run: they read it from their app's own settings, so they only have Ambio's
 * tools once Ambio has been added to that app. Without it the agent starts
 * blind. Every other client gets the server with its run and needs nothing
 * installed.
 */
export const RUN_NEEDS_INSTALL: Record<string, { installer: string; app: string }> = {
  'cursor-cli': { installer: 'cursor', app: 'Cursor' },
}
