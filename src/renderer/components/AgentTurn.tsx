import { modelName } from '../../shared/agentVersions'
import { agentName } from '../../shared/agentDelivery'
import { Chevron, DisclosureSummary } from './ui/Chevron'
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { DeliveryEvent, DeliveryHost, DeliveryRun } from '../../shared/agentDelivery'
import { normalizeThinkingText } from '../../shared/agentChat'
import type { AgentFileStep } from '../../shared/agentFileActivity'
import { AgentSignIn } from './AgentSignIn'
import { UsageLimitNotice, useResumeEntries } from './UsageLimitNotice'
import { AgentMessageContent } from './AgentMessageContent'
import { ConnectorLogo } from './ConnectorLogo'
import { hasConnectorLogo, isAmbioClientId } from './connectorMarks'
import { InboxIcon } from './InboxIcon'
import { MessageTools } from './MessageTools'
import { SavedNotes } from './MemoryPanel'
import { activityBlocks } from '../../shared/agentActivity'
import { questionAnswers } from '../../shared/agentQuestions'
import { AnswerRecord } from './PinnedQuestion'
import { saidRequest, turnNotice } from '../../shared/agentSessions'
import { AgentLetter, TurnNotice } from './SessionLinks'
import { useNow } from './ui/useNow'
import { answeredInTurn, betweenSteps, deliveryWorkItems, elapsed, errorLine, stepGroup, stepLabel, stepView, tasksReturned, thinkingMark, thinkingSince, turnEnding, turnFolds, turnWork, workSummary, type NextTurn, type TurnEnding, type WorkItem } from '../../shared/turnPresentation'
import type { BackgroundTask } from '../../shared/backgroundTasks'
import '../styles/agentTurn.css'

/**
 * One agent turn in the conversation, the same for every agent: while it
 * works, what it says and does streams into the card its answer will fill;
 * once it answers, that work folds into a "Worked for …" disclosure above the
 * answer (DECISIONS 2026-11-06). Delivery runs and Ambio chat both render
 * through it, so no agent's turn reads as a report from somewhere else. What
 * it says comes from src/shared/turnPresentation.ts, which the phone renders
 * from too.
 */

export const FileStepFocusContext = createContext<Pick<AgentFileStep, 'itemId' | 'runId'> | null>(null)
/** Steps whose command or subagent still runs in the background after the reply. */
const BackgroundStepsContext = createContext<ReadonlySet<string>>(new Set())
const NO_STEPS: ReadonlySet<string> = new Set()
/** A lead's finished delegations, each as its line, for the work it came back in the middle of. */
export const FinishedTasksContext = createContext<ReadonlyMap<string, ReactNode>>(new Map())
const isFocusedStep = (item: WorkItem, focus: Pick<AgentFileStep, 'itemId' | 'runId'> | null) =>
  !!focus && item.key === focus.itemId && item.runId === focus.runId

/**
 * The same timeline streams live and remains available on the finished turn.
 */
function AgentWork({ items, agent, rootPath, working = false, mapLinks }: { agent: string; items: WorkItem[]; rootPath?: string; working?: boolean; mapLinks?: boolean }) {
  const finished = useContext(FinishedTasksContext)
  if (!items.length) return null
  const returned = tasksReturned(items, new Set(finished.keys()))
  return <ol className="ambio-inbox__activity ambio-turn__work" aria-label="What the agent is doing">
    {activityBlocks(items).map(block => block.kind === 'group'
      ? <li key={block.key} data-kind="steps"><AgentSteps items={block.items} rootPath={rootPath} working={working} /></li>
      : returned.has(block.item.key) ? <li key={block.item.key} data-kind="tasks">{returned.get(block.item.key)!.map(id => <Fragment key={id}>{finished.get(id)}</Fragment>)}</li>
      : <li key={block.item.key} data-kind={block.item.kind} data-live={working && block.item.kind === 'text' && block.item.live ? 'true' : undefined}>
        <TimelineEntry item={block.item} agent={agent} rootPath={rootPath} working={working} mapLinks={mapLinks} />
      </li>)}
  </ol>
}

/** What reached the agent mid-turn, and who said it: the person, another session or a team's lead. */
function SentWords({ text: sent }: { text: string }) {
  const { text, from, lead } = saidRequest(sent)
  // The person's words look the same wherever they were said.
  return from || lead ? <AgentLetter text={text} from={from} /> : <div className="ambio-inbox__user"><span className="ambio-inbox__entry-label">YOU</span><p>{text}</p></div>
}

function TimelineEntry({ item, agent, rootPath, working, mapLinks }: { item: WorkItem; agent: string; rootPath?: string; working: boolean; mapLinks?: boolean }) {
  switch (item.kind) {
    case 'tool': return <ToolLine item={item} rootPath={rootPath} revealed working={working} />
    case 'thinking': return <div className="ambio-turn__thinking">
      <div className="ambio-turn__thinking-body" data-live={working && item.live ? 'true' : undefined}>
        <AgentMessageContent text={normalizeThinkingText(item.text)} mapLinks={false} />
      </div>
    </div>
    case 'text': {
      return <div className="ambio-turn__update"><AgentMessageContent text={item.text} mapLinks={mapLinks} /></div>
    }
    case 'sent': {
      const answers = questionAnswers(item.text)
      return answers ? <div className="ambio-turn__answered">{answers.map(answer => <AnswerRecord key={answer.id} answer={answer} agent={agent} />)}</div>
        // A finished background task, or news from another session: nobody's words.
        : turnNotice(item.text) ? <TurnNotice text={item.text} />
          : <SentWords text={item.text} />
    }
    case 'compacted': return <p className="ambio-inbox__notice">{item.text}</p>
    case 'error': return <p>{errorLine(item.text, rootPath)}</p>
  }
}

/** A group of consecutive tool calls with its details available in place. */
function AgentSteps({ items, rootPath, working }: { items: WorkItem[]; rootPath?: string; working: boolean }) {
  const [open, setOpen] = useState(false)
  const focus = useContext(FileStepFocusContext)
  const containsFocus = items.some(item => isFocusedStep(item, focus))
  useEffect(() => { if (containsFocus) setOpen(true) }, [focus, containsFocus])
  const background = useContext(BackgroundStepsContext)
  const summary = stepGroup(items, rootPath, working)
  const still = !summary.running ? items.findLast(item => background.has(item.key)) : undefined
  const running = summary.running ?? (still && stepLabel(still, rootPath))
  return <div className="ambio-turn__steps" data-open={open ? 'true' : undefined} data-live={running ? 'true' : undefined}>
    <button type="button" className="ambio-turn__steps-toggle" aria-expanded={open} data-running={running ? 'true' : undefined} onClick={() => setOpen(!open)}>
      <Chevron size={10} expanded={open} />
      <span className="ambio-turn__steps-title">{summary.title}</span>
      {running && !open
        ? <span className="ambio-turn__group-counts" data-live="true" title={running}>{running}</span>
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

/** Whether a one-line row cuts any of its words short. */
function useClipped(row: RefObject<HTMLDivElement | null>, watch: boolean): boolean {
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const what = watch ? row.current?.querySelector('.ambio-turn__what') : undefined
    if (!what) return
    const measure = () => setClipped([...what.children].some(part => part.scrollWidth > part.clientWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(what)
    return () => observer.disconnect()
  }, [row, watch, clipped])
  return clipped
}

/**
 * One step (turnPresentation.stepView), on one line. A step with more to it,
 * or more words than fit, opens in place.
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
      const target = row.current?.querySelector<HTMLElement>('.ambio-turn__tool') ?? row.current
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [focused, focus, revealed])
  const step = stepView(item, rootPath, working)
  const live = step.live || useContext(BackgroundStepsContext).has(item.key)
  const clipped = useClipped(row, !step.details.length && !open)
  const line = <>
    <span className="ambio-turn__verb" data-badge={step.badge}>{step.verb}</span>
    <span className="ambio-turn__what">
      {step.subagent !== undefined && <span className="ambio-turn__subagent" title="Done by a subagent">{step.subagent}</span>}
      <span className="ambio-turn__tool-name" data-live={live ? 'true' : undefined} title={step.fullName ?? step.name}>{step.name}</span>
      {step.about && <span className="ambio-turn__target" title={step.about}>{step.about}</span>}
      {step.state && <span className="ambio-turn__state" data-failed={step.failed || undefined}>{step.state}</span>}
    </span>
  </>
  if (!step.details.length && !clipped) return <div ref={row} className="ambio-turn__tool-item">
    <div tabIndex={focused ? -1 : undefined} className="ambio-turn__tool" data-live={live ? 'true' : undefined}><span className="ambio-turn__chevron-space" aria-hidden="true" />{line}</div>
  </div>
  return <div ref={row} className="ambio-turn__tool-item" data-open={open || undefined}>
    <button type="button" className="ambio-turn__tool" data-live={live ? 'true' : undefined} aria-expanded={open} onClick={() => setOpen(!open)}>
      <Chevron size={10} expanded={open} />{line}
    </button>
    {open && !!step.details.length && <div className="ambio-turn__tool-detail">
      {step.details.map(section => <section key={section.label}><h4>{section.label}</h4><pre>{section.text}</pre></section>)}
    </div>}
  </div>
}

/** Resolve a client id from a host id or display label for logo lookup. */
export function resolveTurnClientId(hosts: readonly DeliveryHost[], raw?: string): string | undefined {
  if (!raw) return undefined
  return hosts.find(host => host.id === raw || host.label === raw)?.id ?? raw
}

/** Render the client's logo when bundled, or Ambio's generic agent icon otherwise. */
export function TurnLogo({ clientId, className = 'ambio-turn__logo' }: { clientId?: string; className?: string }) {
  if (clientId && (hasConnectorLogo(clientId) || isAmbioClientId(clientId))) {
    return <ConnectorLogo clientId={clientId} className={className} />
  }
  return <InboxIcon name="agent" size={16} />
}

/**
 * The turn's card: the agent's name, then its work streaming while it works,
 * folded away once it answers, then the answer. `footer` follows the work
 * (usage, the run's output); `status` says how a turn without an answer ended.
 */
export function AgentTurnCard({ agent, model, clientId, working, stopped, stopping, completed, startedAt, lastAt, heardAt, thinkingAt, items, rootPath, answer, ending, status, footer, actions, className, mapLinks, answeredAt, onFork, background, saved, compacting }: {
  /** The notes the turn saved to its client's memory. */
  saved?: ReactNode
  agent: string
  /** The exact model it ran, where the client says. */
  model?: string
  /** The agent is summarizing the conversation to free its context. */
  compacting?: boolean
  /** What this turn left running after its reply: the folded work says so and keeps moving. */
  background?: { count: number; steps: ReadonlySet<string> }
  /** The client, shown by its logo. */
  clientId?: string
  className?: string
  working: boolean
  stopped?: boolean
  stopping?: boolean
  completed?: boolean
  startedAt?: number
  /** The latest sign of life, for how long the work took. */
  lastAt?: number
  /** When the agent last reported anything, where its events are dated. */
  heardAt?: number
  /** When it began the thinking it may be at (turnPresentation.thinkingSince), where its events are dated. */
  thinkingAt?: number
  items: WorkItem[]
  rootPath?: string
  /** Setup renders turns before there is a canvas to link to. */
  mapLinks?: boolean
  /** The agent's answer; its work folds away above it. */
  answer?: { text: string }
  /** When the agent answered, shown where the heading ends. */
  answeredAt?: number
  /** Start a new conversation from this one, up to this answer. */
  onFork?: () => void
  /** How a turn without an answer ended (turnPresentation.turnEnding); its error is not repeated in the work. */
  ending?: TurnEnding
  /** Said in place of the ending, where it needs more than words (Continue now). */
  status?: ReactNode
  footer?: ReactNode
  actions?: ReactNode
}) {
  // A clock, so a long turn reads as alive or as stuck instead of as nothing.
  const now = useNow(working)
  const hasAnswer = !!answer
  const folds = turnFolds(hasAnswer, ending)
  const [answerMode, setAnswerMode] = useState<'pending' | 'reveal' | 'ready'>(working ? 'pending' : 'ready')
  const focus = useContext(FileStepFocusContext)
  const fold = useRef<HTMLDetailsElement>(null)
  const foldBody = useRef<HTMLDivElement>(null)
  // The saved reply can arrive before the final activity snapshot. Keep
  // unclassified trailing prose out of the disclosure until it closes.
  const finished = useContext(FinishedTasksContext)
  const work = turnWork(items, { answer: answer?.text, ending, teamTasks: new Set(finished.keys()), settling: working || answerMode === 'pending' && (completed || folds) })
  const containsFocus = work.some(item => isFocusedStep(item, focus))
  useLayoutEffect(() => {
    if (!working) return
    if (fold.current) fold.current.open = true
    setAnswerMode('pending')
  }, [working])
  useEffect(() => { if (containsFocus && fold.current) fold.current.open = true }, [focus, containsFocus])
  useLayoutEffect(() => {
    if (working || !folds || answerMode !== 'pending') return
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
  }, [working, folds, answerMode])
  const took = startedAt ? elapsed((working ? now : lastAt ?? startedAt) - startedAt) : ''
  // Since when it has said nothing new: the last event's time, or when its items last changed here.
  const newest = items.at(-1)
  const said = `${items.length}:${newest?.key}:${newest?.status}:${newest?.text.length}`
  const changed = useRef({ said, at: now })
  if (changed.current.said !== said) changed.current = { said, at: Date.now() }
  const quietFor = Math.max(0, now - (heardAt ?? changed.current.at))
  const mark = thinkingMark(items)
  const thought = useRef({ mark, at: now })
  if (thought.current.mark !== mark) thought.current = { mark, at: Date.now() }
  const thinkingFor = Math.max(0, now - (thinkingAt ?? thought.current.at))
  const summary = workSummary(work, startedAt, lastAt)
  // The same disclosure stays mounted through the handoff, allowing its
  // live contents to fold closed instead of disappearing on completion.
  const hasWork = work.length > 0 || !!footer
  const still = !working && !!background?.count
  const showDisclosure = working || still || (hasWork || hasAnswer && answerMode === 'pending') && (folds || answerMode === 'pending')
  // As a question names it, without how it was started ("Claude Code CLI").
  const heard = clientId ? agentName(clientId) : agent.replace(/ CLI$/, '')
  // Something always says what it is doing, also when no step does.
  const between = !working || stopping || compacting ? undefined : items.length ? betweenSteps(items, heard, quietFor, thinkingFor) : 'Starting…'
  const signIn = !working ? items.find(item => item.signIn)?.signIn : undefined
  return <section className={`ambio-inbox__reply ambio-turn${className ? ` ${className}` : ''}`} data-state={stopped ? 'stopped' : working ? 'working' : answer ? 'answered' : 'ended'} aria-label={`${agent}${working ? ' working' : ''}`}>
    <div className="ambio-inbox__reply-heading">
      <TurnLogo clientId={clientId} /><strong>{agent}</strong>{model && <span className="ambio-turn__model">{model}</span>}
      {(working || stopped) && <span className="ambio-turn__working" role="status">{stopped ? 'Stopped' : stopping ? 'Stopping…' : took ? `Working for ${took}` : 'Working'}</span>}
      {!working && !stopped && !!answeredAt && <time className="ambio-turn__time" title={new Date(answeredAt).toLocaleString()} dateTime={new Date(answeredAt).toISOString()}>{new Date(answeredAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>}
    </div>
    {showDisclosure ? <details ref={fold} className="ambio-turn__fold">
      <DisclosureSummary>{working ? <span className="ambio-turn__working-summary" data-live="true">Working…</span>
        : still ? <span className="ambio-turn__working-summary" data-live="true">{background!.count === 1 ? '1 background task running' : `${background!.count} background tasks running`}</span>
          : summary}</DisclosureSummary>
      <div ref={foldBody} className="ambio-turn__fold-body">
        <BackgroundStepsContext.Provider value={still ? background!.steps : NO_STEPS}>
          <AgentWork items={work} agent={heard} rootPath={rootPath} working={working} mapLinks={mapLinks} />
        </BackgroundStepsContext.Provider>
        {between && <p className="ambio-turn__starting" data-live="true">{between}</p>}
        {footer && <div className="ambio-turn__footer">{footer}</div>}
      </div>
    </details> : !folds && <AgentWork items={work} agent={heard} rootPath={rootPath} mapLinks={mapLinks} />}
    {/* What the person answered mid-turn stays in sight when the work folds away. */}
    {!working && answerMode !== 'pending' && answeredInTurn(items, answer?.text).map(({ answer: given, said }) => <div key={given.id} className="ambio-turn__answered">
      <AnswerRecord answer={given} agent={heard} />{said && <AgentMessageContent text={said} mapLinks={mapLinks} />}
    </div>)}
    {working && compacting && <p className="ambio-turn__starting" role="status" data-live="true">Compacting the conversation…</p>}
    {(status || ending?.text) && !hasAnswer && <p className="ambio-inbox__turn-status" data-state="ended" data-tone={ending?.tone}>{status ?? ending?.text}</p>}
    {(actions || footer && !showDisclosure) && <div className="ambio-turn__footer">{actions}{!showDisclosure && footer}</div>}
    {signIn && <AgentSignIn hostId={signIn} surface="turn" />}
    {answer && !working && answerMode !== 'pending' && <TurnAnswer text={answer.text} reveal={answerMode === 'reveal'} mapLinks={mapLinks} />}
    {!working && answerMode !== 'pending' && saved}
    {answer && !working && answerMode !== 'pending' && <MessageTools text={answer.text} what="reply" onFork={onFork} />}
  </section>
}

/**
 * A turn an agent Ambio started answers: its run's events streaming in while
 * it works, then folded above the reply. Without a run (an agent outside
 * Ambio replied) it is just the reply.
 */
export function AgentRunTurn({ run, next, opening, hosts, events = [], reply, onRetry, retryDisabled, onFork, details, background }: {
  run?: DeliveryRun; hosts: DeliveryHost[]; events?: DeliveryEvent[]
  /** The tasks this turn started that still run. */
  background?: BackgroundTask[]
  opening?: { hostId: string; startedAt: number }
  /** How the conversation's next turn went, once it has one. */
  next?: NextTurn
  reply?: { agent: string; body: string; createdAt?: number }
  onRetry?: () => void; retryDisabled?: boolean; onFork?: () => void
  details?: ReactNode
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
  const plan = outOfUsage && !next ? resumes.find(entry => entry.threadId === run?.threadId) : undefined
  const items = deliveryWorkItems(events, 0, run?.key)
  // Stopped is said by the heading; anything else that ended without an answer says how, as the phone does.
  const ending = run && !wasStopped ? turnEnding({ agent: label, outcome: run.state, answered: !!reply, failure: run.failure, items, detail: run.detail, resume: plan, next }) : undefined
  const usage = outOfUsage && !next && <UsageLimitNotice failure={outOfUsage} entry={plan} />
  // A turn that only compacted did what it was asked.
  const compactedOnly = run?.state === 'completed' && items.some(item => item.kind === 'compacted')
  const retry = onRetry && !outOfUsage && !compactedOnly && <button type="button" className="ambio-inbox__turn-action" disabled={retryDisabled} onClick={onRetry}>Try again</button>
  const steps = background?.flatMap(task => task.step ? [task.step] : [])
  const still = background?.length ? { count: background.length, steps: new Set(steps) } : undefined
  return <AgentTurnCard background={still} compacting={run?.context?.compacting} agent={label} model={run?.usedModel && modelName(run.usedModel)} clientId={clientId} working={working} stopped={wasStopped} stopping={run?.state === 'stopping'} completed={run?.state === 'completed'} startedAt={working ? opening?.startedAt ?? requestedAt ?? run?.startedAt : run?.startedAt} lastAt={lastAt} heardAt={lastAt} thinkingAt={thinkingSince(events)} items={items} rootPath={run?.rootPath}
    answer={reply ? { text: reply.body } : undefined} answeredAt={reply?.createdAt} onFork={reply ? onFork : undefined} ending={ending} status={usage || undefined} footer={details || undefined}
    saved={!!run?.memory?.length && <SavedNotes run={run} />}
    actions={!working && !reply && !wasStopped ? retry : undefined} />
}
