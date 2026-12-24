import { useEffect, useState, type ReactNode } from 'react'
import { AGENT_ACCESS, type DeliveryEvent, type DeliveryHost, type DeliveryRun } from '../../shared/agentDelivery'
import { chatMessageAnswer, type ChatSnapshot } from '../../shared/agentChat'
import { resetWords } from '../../shared/agentFailure'
import { handoffWords, taskStateWords, type TeamMember, type TeamSession, type TeamTask } from '../../shared/agentTeams'
import { AgentRunTurn, AgentTurnCard, TurnLogo } from './AgentTurn'
import { chatWorkItems, elapsed } from '../../shared/turnPresentation'
import { stepInWords } from '../../shared/agentActivity'
import { InboxIcon } from './InboxIcon'
import { Chevron } from './ui/Chevron'
import '../styles/teamView.css'

/**
 * A team conversation in one place (docs/AGENT_TEAMS_PLAN.md §8): who leads,
 * every task with the agent doing it and its live work, and the lead being
 * given results. The lead's own turns render as any conversation's do.
 */

const cleanError = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error)
const live = (task: TeamTask) => task.state === 'starting' || task.state === 'working'

/** A task's state in words: "Out of usage until 9:00 PM" says when it continues. */
export function taskStateText(task: TeamTask): string {
  if (task.state === 'waiting-reset') {
    const until = resetWords(task.waitingUntil)
    return until ? `Out of usage until ${until}` : 'Out of usage'
  }
  return taskStateWords[task.state]
}

/** What an agent is doing now, from its latest step or sentence: "Edit ik.py", "Building the widget." */
export function nowDoing(events: DeliveryEvent[] = []): string | undefined {
  const last = events.findLast(event => event.kind === 'tool' || (event.kind === 'text' && event.text.trim()))
  if (!last) return undefined
  return last.kind === 'text' ? last.text.trim().split(/\r?\n/)[0].replace(/^#+\s*/, '') : stepInWords(last.text)
}

/** The time now, every second while `ticking`. */
function useNow(ticking: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  return now
}

export interface TeamTaskCardProps {
  session: TeamSession
  task: TeamTask
  names: (member: TeamMember) => string
  hosts: DeliveryHost[]
  runs: DeliveryRun[]
  events: Record<string, DeliveryEvent[]>
  /** The answer an agent Ambio runs gave on a turn, from that turn's message. */
  replyOf: (messageId: string) => { agent: string; body: string } | undefined
  /** Questions and approvals the task's agent is waiting on. */
  requests?: (threadId: string) => ReactNode
  /** Open the task's conversation on its own. */
  onOpen: (threadId: string) => void
  /** Whether the row shows the agent's work. Its owner keeps this: the row itself is moved as its task ends. */
  open: boolean
  onToggle: () => void
}

/**
 * One task as a row: the agent's logo, its role, the title and the state. It
 * opens to the agent's work and what came back; a question the agent asks
 * and a failure show without opening it.
 */
export function TeamTaskCard({ session, task, names, hosts, runs, events, replyOf, requests, onOpen, open, onToggle }: TeamTaskCardProps) {
  const attempt = task.attempts.at(-1)
  // The latest attempt that got a conversation: one refused before it ran has none.
  const ran = task.attempts.findLast(item => item.threadId)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const handoff = handoffWords(task, names)
  const access = attempt && accessNote(attempt.access, session.lead.memberAccess?.[attempt.member.client] ?? session.lead.access)
  const doing = attempt?.member ?? session.team.roles.find(role => role.id === task.role)?.candidates[0]
  const body = `team-task-body-${task.id}`
  const working = live(task)
  const clock = useNow(working)
  const run = ran && runs.filter(item => item.threadId === ran.threadId).sort((a, b) => b.startedAt - a.startedAt)[0]
  const doingNow = working ? run ? nowDoing(events[run.key]) : undefined : undefined
  const started = task.attempts[0]?.startedAt ?? task.createdAt
  const took = task.state === 'done' ? elapsed(taskEnded(task) - started) : undefined
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true); setError('')
    try { await action(); return true } catch (failure) { setError(cleanError(failure)); return false } finally { setBusy(false) }
  }
  return <section id={`team-task-${task.id}`} className="ambio-team__task" data-state={task.state} data-open={open || undefined} aria-label={`${task.roleName} task: ${task.title}`}>
    <div className="ambio-team__task-head">
      <button type="button" className="ambio-team__task-toggle" aria-expanded={open} aria-controls={body} title={doing ? names(doing) : undefined} onClick={onToggle}>
        <Chevron expanded={open} size={10} />
        {doing && <TurnLogo clientId={doing.client} className="ambio-team__logo" />}
        <span className="ambio-team__role" title={task.roleName}>{task.roleName}</span>
        <strong>{task.title}</strong>
        {/* Working, the row says what the agent is doing and for how long, and its edge moves; done, a tick and the time it took. */}
        <span className="ambio-team__state" data-state={task.state} role="status" aria-label={taskStateText(task)} title={taskStateText(task)}>
          {working ? <>
            <span className="ambio-team__now">{doingNow ?? (task.state === 'starting' ? 'Starting' : '')}</span>
            <time>{elapsed(clock - started)}</time>
          </> : task.state === 'done' ? <><InboxIcon name="check" /><time>{took}</time></>
            : taskStateText(task)}
        </span>
      </button>
      {/* Talking to the agent happens in its own conversation; the row only opens it, or stops the task. */}
      {ran && <button type="button" className="ambio-team__icon" aria-label={`Open the conversation for ${task.title}`} title="Open its conversation" onClick={() => onOpen(ran.threadId)}><InboxIcon name="open" size={13} /></button>}
      {(working || task.state === 'waiting-reset') && <button type="button" className="ambio-team__icon ambio-team__stop" aria-label={`Stop ${task.title}`} title="Stop" disabled={busy} onClick={() => { void act(() => window.ambio.cancelTeamTask(session.id, task.id)) }}><InboxIcon name="stop" size={11} /></button>}
    </div>
    {error && <p className="ambio-team__error" role="alert">{error}</p>}
    {task.state === 'failed' && task.result && <p className="ambio-team__failure">{task.result.summary}</p>}
    {ran && requests?.(ran.threadId)}
    {open && <div className="ambio-team__task-body" id={body}>
      {/* Only what the row cannot say: a handoff, or an access level below the one set. */}
      {(handoff || access) && <p className="ambio-team__who">{handoff}{access}</p>}
      {ran ? (ran.threadId.startsWith('chat:')
        ? <ChatTaskActivity conversationId={ran.threadId.slice('chat:'.length)} working={working} />
        : <CliTaskActivity threadId={ran.threadId} working={working} hosts={hosts} runs={runs} events={events} replyOf={replyOf} />)
        : working && <p className="ambio-team__quiet">Starting…</p>}
      {/* The agent's own steps already show what it changed; only where the changes wait is news. */}
      {task.result?.worktree && <p className="ambio-team__quiet">Its changes stay in {task.result.worktree.path} until you apply them.</p>}
    </div>}
  </section>
}

const taskEnded = (task: TeamTask) => task.attempts.at(-1)?.endedAt ?? task.updatedAt

/** Why an agent runs below the level set for it: this route of its client does not offer that level. */
function accessNote(access: string | undefined, chosen: string | undefined) {
  const level = (id: string | undefined) => AGENT_ACCESS.find(item => item.id === id)?.label
  if (!access || !chosen || access === chosen || !level(access) || !level(chosen)) return null
  return `. It runs at ${level(access)}, since this model has no ${level(chosen)}.`
}

/** A task run by a CLI client: its latest turn, streaming like any turn. */
function CliTaskActivity({ threadId, working, hosts, runs, events, replyOf }: { threadId: string; working: boolean } & Pick<TeamTaskCardProps, 'hosts' | 'runs' | 'events' | 'replyOf'>) {
  const run = runs.filter(item => item.threadId === threadId).sort((a, b) => b.startedAt - a.startedAt)[0]
  if (!run) return working ? <p className="ambio-team__quiet">Starting…</p> : null
  return <AgentRunTurn run={run} hosts={hosts} events={events[run.key]} reply={replyOf(run.messageId)} bare />
}

/** A task run by Ambio chat: its latest turn, read from the conversation while it works. */
function ChatTaskActivity({ conversationId, working }: { conversationId: string; working: boolean }) {
  const [snapshot, setSnapshot] = useState<ChatSnapshot | null>(null)
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = () => {
      void window.ambio.cachedChat(conversationId).then(value => {
        if (!active) return
        setSnapshot(current => JSON.stringify(current) === JSON.stringify(value) ? current : value)
        if (working) timer = setTimeout(read, 1200)
      }, () => { if (active && working) timer = setTimeout(read, 3000) })
    }
    read()
    return () => { active = false; clearTimeout(timer) }
  }, [conversationId, working])
  if (!snapshot) return <p className="ambio-team__quiet">Starting…</p>
  const messages = snapshot.messages
  const lastUser = messages.findLastIndex(item => item.role === 'user')
  const replies = messages.slice(lastUser + 1)
  const state = snapshot.conversation.state
  const busy = state === 'working' || state === 'waiting'
  const answer = busy ? '' : chatMessageAnswer(replies.at(-1))
  return <>
    <AgentTurnCard agent="Ambio chat" clientId="ambio-chat" bare working={busy} items={chatWorkItems(replies.flatMap(reply => reply.parts))} rootPath={snapshot.conversation.rootPath}
      startedAt={messages[lastUser]?.createdAt} lastAt={replies.at(-1)?.completedAt ?? replies.at(-1)?.createdAt}
      answer={answer ? { text: answer } : undefined} />
    {(snapshot.approvals.length > 0 || snapshot.questions.length > 0) && <p className="ambio-team__waiting" role="status">Waiting for you. Open the task to answer.</p>}
  </>
}
