import { Chevron, DisclosureSummary } from './ui/Chevron'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { DeliveryEvent, DeliveryHost, DeliveryRun } from '../../shared/agentDelivery'
import { normalizeThinkingText, type ChatPart } from '../../shared/agentChat'
import type { AgentFileStep, AgentFileTarget } from '../../shared/agentFileActivity'
import { AgentSignIn } from './AgentSignIn'
import { UsageLimitNotice, useResumeEntries } from './UsageLimitNotice'
import { AgentMessageContent } from './AgentMessageContent'
import { ConnectorLogo } from './ConnectorLogo'
import { hasConnectorLogo } from './connectorMarks'
import { InboxIcon } from './InboxIcon'
import { activityBeforeAnswer, activityBlocks, activityWhileWorking, inputSummary, isGenericTool, isLiveStep, projectPath, statusLabel, STEP_VERBS, toolActivityLabel, toolGroupSummary, toolRow, toolWords } from './agentActivity'
import '../styles/agentTurn.css'

/**
 * One agent turn in the conversation, the same for every agent: while it
 * works, what it says and does streams into the card its answer will fill;
 * once it answers, that work folds into a "Worked for …" disclosure above the
 * answer (DECISIONS 2026-11-06). Delivery runs and Ambio chat both render
 * through it, so no agent's turn reads as a report from somewhere else.
 */

/** One thing an agent said or did, whichever kind of agent it was. */
export interface WorkItem {
  key: string
  kind: 'text' | 'thinking' | 'tool' | 'error' | 'sent'
  text: string
  status?: string
  exitCode?: number | null
  /** What a tool was asked, where it says more than the row. */
  input?: string
  output?: string
  diff?: string
  fileTargets?: AgentFileTarget[]
  signIn?: DeliveryEvent['signIn']
  runId?: string
  /** Text or reasoning still being streamed. */
  live?: boolean
}

export const FileStepFocusContext = createContext<Pick<AgentFileStep, 'itemId' | 'runId'> | null>(null)
const isFocusedStep = (item: WorkItem, focus: Pick<AgentFileStep, 'itemId' | 'runId'> | null) =>
  !!focus && item.key === focus.itemId && item.runId === focus.runId

// A tool call that failed used to be reported as an error of its own, its
// label shown raw outside the steps; it is the failed step it always was.
export const deliveryWorkItems = (events: DeliveryEvent[], offset = 0, runId?: string): WorkItem[] =>
  events.map((event, index) => {
    const failedTool = event.kind === 'error' && !!event.id
    return { key: event.id ?? `${event.at}:${offset + index}`, kind: failedTool ? 'tool' : event.kind, text: event.text, status: failedTool ? event.status ?? 'failed' : event.status, exitCode: event.exitCode, input: event.input, output: event.output, diff: event.diff, live: event.live, fileTargets: event.fileTargets, signIn: event.signIn, runId }
  })

export const chatWorkItems = (parts: ChatPart[]): WorkItem[] => parts.map(part => {
  if (part.kind !== 'tool') return { key: part.id, kind: part.kind === 'reasoning' ? 'thinking' : 'text', text: part.text, live: part.live }
  const name = part.tool?.startsWith('ambio_') ? `Ambio · ${part.tool.slice('ambio_'.length)}` : part.tool ?? 'Tool'
  return { key: part.id, kind: 'tool', text: part.toolTarget ? `${name} · ${part.toolTarget}` : name, status: part.state, input: part.input, output: part.text, fileTargets: part.fileTargets }
})

/** A duration as a person says it: "40s", "3 min", "1 h 5 min". */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/**
 * The same timeline streams live and remains available on the finished turn.
 */
function AgentWork({ items, rootPath, working = false, mapLinks }: { items: WorkItem[]; rootPath?: string; working?: boolean; mapLinks?: boolean }) {
  if (!items.length) return null
  return <ol className="ambio-inbox__activity ambio-turn__work" aria-label="What the agent is doing">
    {activityBlocks(items).map(block => block.kind === 'group'
      ? <li key={block.key} data-kind="steps"><AgentSteps items={block.items} rootPath={rootPath} working={working} /></li>
      : <li key={block.item.key} data-kind={block.item.kind} data-live={working && block.item.kind === 'text' && block.item.live ? 'true' : undefined}>
        <TimelineEntry item={block.item} rootPath={rootPath} working={working} mapLinks={mapLinks} />
      </li>)}
  </ol>
}

function TimelineEntry({ item, rootPath, working, mapLinks }: { item: WorkItem; rootPath?: string; working: boolean; mapLinks?: boolean }) {
  switch (item.kind) {
    case 'tool': return <ToolLine item={item} rootPath={rootPath} revealed working={working} />
    case 'thinking': return <div className="ambio-turn__thinking">
      <span data-live={working && item.live ? 'true' : undefined}>Thinking</span>
      <AgentMessageContent text={normalizeThinkingText(item.text)} mapLinks={false} />
    </div>
    case 'text': {
      return <div className="ambio-turn__update"><span>Update</span><AgentMessageContent text={item.text} mapLinks={mapLinks} /></div>
    }
    case 'sent': return <p><small>You</small>{item.text}</p>
    case 'error': return <p>{toolActivityLabel(projectPath(item.text, rootPath))}</p>
  }
}

/** A group of consecutive tool calls with its details available in place. */
function AgentSteps({ items, rootPath, working }: { items: WorkItem[]; rootPath?: string; working: boolean }) {
  const [open, setOpen] = useState(false)
  const focus = useContext(FileStepFocusContext)
  const containsFocus = items.some(item => isFocusedStep(item, focus))
  useEffect(() => { if (containsFocus) setOpen(true) }, [focus, containsFocus])
  const running = working
    ? items.findLast(item => isLiveStep(item) && statusLabel(item.status ?? '') === 'running') ?? items.findLast(isLiveStep)
    : undefined
  const summary = toolGroupSummary(items)
  return <div className="ambio-turn__steps" data-open={open ? 'true' : undefined} data-live={running ? 'true' : undefined}>
    <button type="button" className="ambio-turn__steps-toggle" aria-expanded={open} data-running={running ? 'true' : undefined} onClick={() => setOpen(!open)}>
      <Chevron size={11} expanded={open} />
      <span className="ambio-turn__steps-title">{summary.title}</span>
      {running && !open
        ? <span className="ambio-turn__group-counts" data-live="true">{toolActivityLabel(projectPath(running.text, rootPath))}</span>
        : summary.detail && <span className="ambio-turn__group-counts" data-live={running ? 'true' : undefined}>{summary.detail}</span>}
    </button>
    {/* Closing eases the run shut instead of dropping everything below it at once. */}
    <div className="ambio-turn__step-reveal" data-open={open ? 'true' : undefined}><div>
      <ol className="ambio-turn__step-list">
        {items.map(item => <li key={item.key} data-kind={item.kind}>
          <ToolLine item={item} rootPath={rootPath} revealed={open} working={working} />
        </li>)}
      </ol>
    </div></div>
  </div>
}

const FILE_STEPS = new Set(['Read', 'Edit', 'List'])
const FILE_STEP_VERBS = { read: 'Read', write: 'Write', edit: 'Edit', add: 'Add', delete: 'Remove' }

/** A path's last part and the folder before it, or nothing when it is not a path. */
function splitPath(path: string): { name: string; folder: string } | undefined {
  // A command ("sed -n 1,5p src/a.ts") is not a path.
  if (/\s-\w/.test(path)) return undefined
  const match = /^(.*[\\/])([^\\/]+)$/.exec(path.trim())
  if (!match || /\s/.test(match[2]) && !/\.\w+$/.test(match[2])) return undefined
  return { name: match[2], folder: match[1].replace(/[\\/]+$/, '') || match[1] }
}

/** A name without its leading verb ("Edit a.ts" under Edit reads "a.ts"), unless that is all it is. */
function withoutVerb(name: string, verb: string): string {
  const match = /^(\S+)\s+(\S.*)$/.exec(name)
  return match && match[1].toLowerCase().startsWith(verb.toLowerCase()) ? match[2] : name
}

/** Duplicate parts of a row: agy names the same file twice, once relative and once absolute. */
function sameFile(a: string, b: string): boolean {
  const last = (path: string) => path.replace(/\\/g, '/').split('/').filter(Boolean).pop()?.toLowerCase() ?? ''
  return /\./.test(last(a)) && last(a) === last(b)
}

/** Reveal confirmed reply text progressively after the work has closed. */
function TurnAnswer({ text, reveal, mapLinks }: { text: string; reveal: boolean; mapLinks?: boolean }) {
  const [end, setEnd] = useState(reveal ? 0 : text.length)
  useEffect(() => {
    if (!reveal) return
    const boundaries = Array.from(text.matchAll(/\S+\s*/gu), match => match.index + match[0].length)
    const stride = Math.max(1, Math.ceil(boundaries.length / 36))
    let count = stride
    setEnd(boundaries[count - 1] ?? text.length)
    const timer = setInterval(() => {
      count += stride
      setEnd(boundaries[count - 1] ?? text.length)
      if (count >= boundaries.length) clearInterval(timer)
    }, 25)
    return () => clearInterval(timer)
  }, [text, reveal])
  return <AgentMessageContent text={reveal ? text.slice(0, end) : text} mapLinks={mapLinks} />
}

/**
 * One step: the word for what it did, then what it acted on, said once.
 * Nothing is shown for a step that finished; one still going says so, and
 * one that failed says how. A step with more to it (what it was asked, what
 * came back, what it changed) opens in place.
 */
function ToolLine({ item, rootPath, revealed, working }: { item: WorkItem; rootPath?: string; revealed: boolean; working: boolean }) {
  const [open, setOpen] = useState(false)
  const focus = useContext(FileStepFocusContext)
  const focused = isFocusedStep(item, focus)
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!focused || !revealed) return
    setOpen(true)
    const frame = requestAnimationFrame(() => {
      const target = row.current?.querySelector<HTMLButtonElement>('.ambio-turn__tool') ?? row.current
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [focused, focus, revealed])
  const tool = toolRow(item.text, rootPath)
  const status = item.status ? statusLabel(item.status) : undefined
  // Drivers join a row's parts with a separator; each part is its own piece here.
  const parts = [tool.tool, ...(tool.target ? tool.target.split(' \u00b7 ') : [])].map(part => part.trim()).filter(Boolean)
  const said = parts.filter((part, index) => !parts.slice(0, index).some(earlier => earlier === part || sameFile(earlier, part)))
  // "Bash", "Read", "Shell" only repeat the step's word; their target says what it did.
  const fileOperation = item.fileTargets?.[0]?.operation
  const verb = fileOperation ? FILE_STEP_VERBS[fileOperation] : STEP_VERBS[tool.badge]
  const named = (tool.badge === 'Ambio' ? [toolWords(tool.tool), ...said.slice(1)]
    : said.length > 1 && isGenericTool(said[0]) ? said.slice(1) : said)
    // "Edit fixture.txt", "Reading src/app.ts": the leading word is the step's own.
    .map((part, index) => index === 0 && tool.badge !== 'Ambio' && tool.badge !== 'Tool' ? withoutVerb(part, verb) : part)
  // A file is named by its name; the folder it is in follows, quieter, so a
  // narrow panel still shows which file it was.
  const file = named.length === 1 && FILE_STEPS.has(tool.badge) ? splitPath(named[0]) : undefined
  const structuredPath = item.fileTargets?.length === 1 ? projectPath(item.fileTargets[0].path, rootPath) : undefined
  const structuredFile = structuredPath ? splitPath(structuredPath) : undefined
  const name = structuredFile?.name ?? structuredPath ?? file?.name ?? named[0] ?? tool.tool
  const about = structuredFile?.folder ?? (structuredPath ? '' : file ? file.folder : named.length > 1 ? named.slice(1).join(', ') : tool.badge === 'Ambio' ? inputSummary(item.input) : '')
  const failed = status === 'failed' || status === 'declined' || status === 'error' || (item.exitCode != null && item.exitCode !== 0)
  const state = failed ? (item.exitCode != null && item.exitCode !== 0 ? `failed, exit ${item.exitCode}` : status === 'declined' ? 'declined' : 'failed')
    : status === 'running' || status === 'waiting' ? working ? status : 'interrupted' : ''
  const live = state === 'running' || state === 'waiting'
  const more = !!(item.input || item.output || item.diff)
  const line = <>
    <span className="ambio-turn__verb" data-badge={fileOperation ? fileOperation === 'read' ? 'read' : 'edit' : tool.badge.toLowerCase()}>{verb}</span>
    <span className="ambio-turn__what">
      {tool.subagent !== undefined && <span className="ambio-turn__subagent" title="Done by a subagent">{tool.subagent || 'Subagent'}</span>}
      <span className="ambio-turn__tool-name" data-live={live ? 'true' : undefined} title={file ? named[0] : undefined}>{name}</span>
      {about && <span className="ambio-turn__target" title={about}>{about}</span>}
    </span>
    {state && <span className="ambio-turn__state" data-failed={failed || undefined}>{state}</span>}
  </>
  if (!more) return <div ref={row} tabIndex={focused ? -1 : undefined} className="ambio-turn__tool" data-live={live ? 'true' : undefined}><span className="ambio-turn__chevron-space" aria-hidden="true" />{line}</div>
  return <div ref={row} className="ambio-turn__tool-item" data-open={open || undefined}>
    <button type="button" className="ambio-turn__tool" data-live={live ? 'true' : undefined} aria-expanded={open} onClick={() => setOpen(!open)}>
      <Chevron size={10} expanded={open} />{line}
    </button>
    {open && <div className="ambio-turn__tool-detail">
      {item.input && <section><h4>Asked</h4><pre>{item.input}</pre></section>}
      {item.diff && <section><h4>Changes</h4><pre>{item.diff}</pre></section>}
      {item.output && <section><h4>{failed ? 'Error' : 'Answer'}</h4><pre>{item.output}</pre></section>}
    </div>}
  </div>
}

const isAmbioClient = (clientId: string) =>
  clientId === 'ambio-chat' || clientId === 'chat-setup' || clientId.startsWith('chat:')

/** Resolve a client id from a host id or display label for logo lookup. */
export function resolveTurnClientId(hosts: readonly DeliveryHost[], raw?: string): string | undefined {
  if (!raw) return undefined
  return hosts.find(host => host.id === raw || host.label === raw)?.id ?? raw
}

/** Render the client's logo when bundled, or Ambio's generic agent icon otherwise. */
export function TurnLogo({ clientId, className = 'ambio-turn__logo' }: { clientId?: string; className?: string }) {
  if (clientId && (hasConnectorLogo(clientId) || isAmbioClient(clientId))) {
    return <ConnectorLogo clientId={clientId} className={className} />
  }
  return <InboxIcon name="agent" size={16} />
}

/**
 * The turn's card: the agent's name, then its work streaming while it works,
 * folded away once it answers, then the answer. `footer` follows the work
 * (usage, the run's output); `status` says how a turn without an answer ended.
 */
export function AgentTurnCard({ agent, clientId, bare, working, stopped, stopping, completed, startedAt, lastAt, items, rootPath, answer, status, footer, actions, className, mapLinks }: {
  agent: string
  /** The client, shown by its logo. */
  clientId?: string
  /** Inside something that already names the agent (a team's task): no card or heading of its own. */
  bare?: boolean
  className?: string
  working: boolean
  stopped?: boolean
  stopping?: boolean
  completed?: boolean
  startedAt?: number
  /** The latest sign of life, for how long the work took. */
  lastAt?: number
  items: WorkItem[]
  rootPath?: string
  /** Setup renders turns before there is a canvas to link to. */
  mapLinks?: boolean
  /** The agent's answer; its work folds away above it. */
  answer?: { text: string; onCopy?: () => void; copied?: boolean }
  status?: ReactNode
  footer?: ReactNode
  actions?: ReactNode
}) {
  // A clock, so a long turn reads as alive or as stuck instead of as nothing.
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!working) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [working])
  const hasAnswer = !!answer
  const [answerMode, setAnswerMode] = useState<'pending' | 'reveal' | 'ready'>(working ? 'pending' : 'ready')
  const focus = useContext(FileStepFocusContext)
  const fold = useRef<HTMLDetailsElement>(null)
  const foldBody = useRef<HTMLDivElement>(null)
  // The saved reply can arrive before the final activity snapshot. Keep
  // unclassified trailing prose out of the disclosure until it closes.
  const replyWork = activityBeforeAnswer(items, answer?.text)
  const work = working || answerMode === 'pending' && (completed || hasAnswer)
    ? activityWhileWorking(replyWork) : replyWork
  const containsFocus = work.some(item => isFocusedStep(item, focus))
  useLayoutEffect(() => {
    if (!working) return
    if (fold.current) fold.current.open = true
    setAnswerMode('pending')
  }, [working])
  useEffect(() => { if (containsFocus && fold.current) fold.current.open = true }, [focus, containsFocus])
  useLayoutEffect(() => {
    if (working || !hasAnswer || answerMode !== 'pending') return
    const disclosure = fold.current
    const body = foldBody.current
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const finish = () => {
      if (disclosure) {
        if (body?.contains(document.activeElement)) disclosure.querySelector('summary')?.focus({ preventScroll: true })
        disclosure.open = false
      }
      setAnswerMode(reduced ? 'ready' : 'reveal')
    }
    if (!disclosure?.open || !body?.offsetHeight || reduced) { finish(); return }
    body.style.overflow = 'hidden'
    const collapse = body.animate([{ height: `${body.offsetHeight}px` }, { height: '0px' }],
      { duration: 220, easing: 'ease-out', fill: 'forwards' })
    void collapse.finished.then(finish, () => {})
    return () => { collapse.cancel(); body.style.removeProperty('overflow') }
  }, [working, hasAnswer, answerMode])
  const steps = work.filter(item => item.kind === 'tool').length
  const took = startedAt ? elapsed((working ? now : lastAt ?? startedAt) - startedAt) : ''
  const workedFor = startedAt !== undefined && lastAt !== undefined ? elapsed(lastAt - startedAt) : ''
  const quietFor = lastAt ? now - lastAt : 0
  const waitingForUpdate = working && !answer && !stopping && quietFor > 60000 &&
    !items.some(item => isLiveStep(item) || item.kind === 'text' && item.live)
  const summary = [workedFor ? `Worked for ${workedFor}` : 'Work', steps ? `${steps} ${steps === 1 ? 'step' : 'steps'}` : ''].filter(Boolean).join(', ')
  // The same disclosure stays mounted through the handoff, allowing its
  // live contents to fold closed instead of disappearing on completion.
  const hasWork = work.length > 0 || !!footer
  const showDisclosure = working || (hasWork || hasAnswer && answerMode === 'pending') && (hasAnswer || answerMode === 'pending')
  const signIn = !working ? work.find(item => item.signIn)?.signIn : undefined
  return <section className={`${bare ? 'ambio-turn ambio-turn--bare' : 'ambio-inbox__reply ambio-turn'}${className ? ` ${className}` : ''}`} data-state={stopped ? 'stopped' : working ? 'working' : answer ? 'answered' : 'ended'} aria-label={`${agent}${working ? ' working' : ''}`}>
    {!bare && <div className="ambio-inbox__reply-heading">
      <TurnLogo clientId={clientId} /><strong>{agent}</strong>
      {(working || stopped) && <span className="ambio-turn__working" role="status" title={waitingForUpdate ? `Last update ${elapsed(quietFor)} ago` : undefined}>{stopped ? 'Stopped' : stopping ? 'Stopping…' : waitingForUpdate ? 'Waiting for an update' : took ? `Working for ${took}` : 'Working'}</span>}
      {answer?.onCopy && !working && answerMode !== 'pending' && <button type="button" className="ambio-inbox__copy-reply" aria-label={answer.copied ? 'Reply copied' : 'Copy reply'} onClick={answer.onCopy}><InboxIcon name={answer.copied ? 'check' : 'copy'} size={13} />{answer.copied ? 'Copied' : 'Copy'}</button>}
    </div>}
    {showDisclosure ? <details ref={fold} className="ambio-turn__fold">
      <DisclosureSummary>{working ? <span className="ambio-turn__working-summary" data-live="true">Working…</span> : summary}</DisclosureSummary>
      <div ref={foldBody} className="ambio-turn__fold-body">
        <AgentWork items={work} rootPath={rootPath} working={working} mapLinks={mapLinks} />
        {working && !items.length && <p className="ambio-turn__starting" data-live="true">Starting…</p>}
        {footer && <div className="ambio-turn__footer">{footer}</div>}
      </div>
    </details> : !hasAnswer && <AgentWork items={work} rootPath={rootPath} mapLinks={mapLinks} />}
    {status && !hasAnswer && <p className="ambio-inbox__turn-status" data-state="ended">{status}</p>}
    {(actions || footer && !showDisclosure) && <div className="ambio-turn__footer">{actions}{!showDisclosure && footer}</div>}
    {signIn && <AgentSignIn hostId={signIn} surface="turn" />}
    {answer && !working && answerMode !== 'pending' && <TurnAnswer text={answer.text} reveal={answerMode === 'reveal'} mapLinks={mapLinks} />}
  </section>
}

/**
 * A turn an agent Ambio started answers: its run's events streaming in while
 * it works, then folded above the reply. Without a run (an agent outside
 * Ambio replied) it is just the reply.
 */
export function AgentRunTurn({ run, opening, hosts, events = [], reply, onRetry, onCopy, copied, details, bare }: {
  run?: DeliveryRun; hosts: DeliveryHost[]; events?: DeliveryEvent[]
  opening?: { hostId: string; startedAt: number }
  reply?: { agent: string; body: string }
  onRetry?: () => void; onCopy?: () => void; copied?: boolean
  details?: ReactNode
  bare?: boolean
}) {
  const [requestedAt] = useState(opening?.startedAt)
  const hostId = run?.hostId ?? opening?.hostId ?? reply?.agent ?? ''
  const resolvedHost = hosts.find(host => host.id === hostId || host.label === hostId)
  const label = resolvedHost?.label ?? reply?.agent ?? hostId
  const clientId = resolvedHost?.id ?? (hostId || undefined)
  const working = run ? run.state === 'starting' || run.state === 'running' || run.state === 'stopping' : !!opening && !reply
  const lastAt = run ? events.reduce((latest, event) => Math.max(latest, event.at), run.startedAt) : undefined
  const wasStopped = !reply && run?.state === 'stopped'
  // Out of usage is not an error: say when it resets and that Ambio continues then.
  const outOfUsage = !working && !reply && run?.failure?.class === 'usage_limit' ? run.failure : undefined
  const resumes = useResumeEntries(run?.workspaceId)
  const plan = outOfUsage ? resumes.find(entry => entry.threadId === run?.threadId) : undefined
  const ended = outOfUsage ? <UsageLimitNotice agent={label} failure={outOfUsage} entry={plan} />
    : run && !working && !reply && !wasStopped
    ? run.state === 'completed' ? `${label} finished without replying.`
        : `${label} stopped without an answer.`
    : undefined
  const signInHost = events.find(event => event.kind === 'error' && event.signIn)?.signIn
  // Try again would return this failed run (WORK.md agent-turn-retry-receipt); after
  // signing in, the person sends the message again from the composer.
  const retry = onRetry && !signInHost && !outOfUsage && <button type="button" className="ambio-inbox__turn-action" onClick={onRetry}>Try again</button>
  const footer = run && <>
    {run.usage && <small>{run.usage.scope === 'thread' ? 'Thread total: ' : ''}{run.usage.inputTokens.toLocaleString()} input, {run.usage.outputTokens.toLocaleString()} output tokens{run.usage.cachedInputTokens ? `, ${run.usage.cachedInputTokens.toLocaleString()} cached` : ''}</small>}
    {/* The raw log is for after the fact; while it works, the stream is the output. */}
    {!working && <button type="button" className="ambio-inbox__turn-link" onClick={() => window.ambio.showInFolder(run.logPath)}>Show output</button>}
  </>
  return <AgentTurnCard agent={label} clientId={clientId} bare={bare} working={working} stopped={wasStopped} stopping={run?.state === 'stopping'} completed={run?.state === 'completed'} startedAt={working ? opening?.startedAt ?? requestedAt ?? run?.startedAt : run?.startedAt} lastAt={lastAt} items={deliveryWorkItems(events, 0, run?.key)} rootPath={run?.rootPath}
    answer={reply ? { text: reply.body, onCopy, copied } : undefined} status={ended} footer={details ? <>{footer}{details}</> : footer}
    actions={!working && !reply && !wasStopped ? retry : undefined} />
}
