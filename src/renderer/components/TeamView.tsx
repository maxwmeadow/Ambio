import { useEffect, useState, type ReactNode } from 'react'
import { AGENT_ACCESS, type DeliveryEvent, type DeliveryHost, type DeliveryRun } from '../../shared/agentDelivery'
import { chatMessageAnswer, type ChatSnapshot } from '../../shared/agentChat'
import { resetWords } from '../../shared/agentFailure'
import { handoffWords, taskStateWords, wakeTitles, type TeamMember, type TeamSession, type TeamTask } from '../../shared/agentTeams'
import { AgentRunTurn, AgentTurnCard, chatWorkItems } from './AgentTurn'
import { ConnectorLogo } from './ConnectorLogo'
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

/** Under the conversation's title: the team, its lead, and a chip per task that jumps to its card. */
export function TeamHeader({ session, names }: { session: TeamSession; names: (member: TeamMember) => string }) {
  const previous = session.lead.previous?.at(-1)
  return <section className="ambio-team__header" aria-label={`Team ${session.team.name}`}>
    <div className="ambio-team__header-line">
      <span className="ambio-team__badge">Team</span>
      <strong>{session.team.name}</strong>
      <span className="ambio-team__lead">Lead: {names(session.lead.member)}{previous && <small> (took over from {names(previous.member)})</small>}</span>
    </div>
    {session.tasks.length > 0 && <ul className="ambio-team__chips" aria-label="Tasks">
      {session.tasks.map(task => {
        const attempt = task.attempts.at(-1)
        return <li key={task.id}>
          <button type="button" data-state={task.state} title={task.title}
            onClick={() => document.getElementById(`team-task-${task.id}`)?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })}>
            <span className="ambio-team__dot" aria-hidden="true" />
            <span>{task.roleName}</span>
            {attempt && <span className="ambio-team__chip-who">{names(attempt.member)}</span>}
            <em>{taskStateText(task)}</em>
          </button>
        </li>
      })}
    </ul>}
  </section>
}

/** The lead being given its team's results: a slim row that opens to the message. */
export function TeamWakeRow({ text, at }: { text: string; at?: number }) {
  const [open, setOpen] = useState(false)
  const titles = wakeTitles(text)
  const summary = titles.length === 0 ? 'An update from the team went to the lead'
    : titles.length === 1 ? `Results of ${titles[0]} went to the lead`
    : `Results of ${titles.length} tasks went to the lead`
  return <div className="ambio-team__wake" data-open={open || undefined}>
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Chevron expanded={open} />
      <span>{summary}</span>
      {at && <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>}
    </button>
    {open && <pre>{text}</pre>}
  </div>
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
}

/**
 * One task as a row: the agent's logo, its role, the title and the state. It
 * opens to the agent's work, what came back and what can be done; a question
 * the agent asks and a failure show without opening it.
 */
export function TeamTaskCard({ session, task, names, hosts, runs, events, replyOf, requests, onOpen }: TeamTaskCardProps) {
  const attempt = task.attempts.at(-1)
  // The latest attempt that got a conversation: one refused before it ran has none.
  const ran = task.attempts.findLast(item => item.threadId)
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [briefOpen, setBriefOpen] = useState(false)
  const handoff = handoffWords(task, names)
  const access = attempt && accessNote(attempt.access, session.lead.memberAccess?.[attempt.member.client] ?? session.lead.access)
  const doing = attempt?.member ?? session.team.roles.find(role => role.id === task.role)?.candidates[0]
  const body = `team-task-body-${task.id}`
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true); setError('')
    try { await action(); return true } catch (failure) { setError(cleanError(failure)); return false } finally { setBusy(false) }
  }
  return <section id={`team-task-${task.id}`} className="ambio-team__task" data-state={task.state} data-open={open || undefined} aria-label={`${task.roleName} task: ${task.title}`}>
    <button type="button" className="ambio-team__task-head" aria-expanded={open} aria-controls={body} title={doing ? names(doing) : undefined} onClick={() => setOpen(!open)}>
      <Chevron expanded={open} size={10} />
      {doing && <ConnectorLogo clientId={doing.client} className="ambio-team__logo" />}
      <span className="ambio-team__role">{task.roleName}</span>
      <strong>{task.title}</strong>
      <span className="ambio-team__state" data-state={task.state} role="status"><i aria-hidden="true" />{taskStateText(task)}</span>
    </button>
    {task.state === 'failed' && task.result && <p className="ambio-team__failure">{task.result.summary}</p>}
    {ran && requests?.(ran.threadId)}
    {open && <div className="ambio-team__task-body" id={body}>
      {/* Only what the row cannot say: a handoff, or an access level below the one set. */}
      {(handoff || access) && <p className="ambio-team__who">{handoff}{access}</p>}
      {ran ? (ran.threadId.startsWith('chat:')
        ? <ChatTaskActivity conversationId={ran.threadId.slice('chat:'.length)} working={live(task)} />
        : <CliTaskActivity threadId={ran.threadId} working={live(task)} hosts={hosts} runs={runs} events={events} replyOf={replyOf} />)
        : live(task) && <p className="ambio-team__quiet">Starting…</p>}
      {task.result && task.result.filesChanged.length > 0 && <details className="ambio-team__files">
        <summary>{task.result.filesChanged.length === 1 ? '1 file changed' : `${task.result.filesChanged.length} files changed`}{task.result.worktree ? ' in its own worktree' : ''}</summary>
        <ul>{task.result.filesChanged.map(file => <li key={file}><code>{file}</code></li>)}</ul>
        {task.result.worktree && <small>Its changes stay in {task.result.worktree.path} until you apply them.</small>}
      </details>}
      {message !== null && <form className="ambio-team__message" onSubmit={event => {
        event.preventDefault()
        const text = message.trim()
        if (text) void act(() => window.ambio.sendTeamTask(session.id, task.id, text)).then(sent => { if (sent) setMessage(null) })
      }}>
        <textarea aria-label={`Message for ${task.title}`} value={message} maxLength={8000} autoFocus placeholder="A follow-up for this agent" onChange={event => setMessage(event.target.value)} />
        <div><button type="submit" disabled={busy || !message.trim()}>Send</button><button type="button" onClick={() => setMessage(null)}>Cancel</button></div>
      </form>}
      {error && <p className="ambio-team__error" role="alert">{error}</p>}
      {briefOpen && <p className="ambio-team__brief" id={`team-brief-${task.id}`}>{task.brief}</p>}
      <footer className="ambio-team__actions">
        <button type="button" className="ambio-team__brief-toggle" aria-expanded={briefOpen} aria-controls={`team-brief-${task.id}`} onClick={() => setBriefOpen(!briefOpen)}>
          <Chevron expanded={briefOpen} size={10} />Brief
        </button>
        <span />
        {ran && message === null && <button type="button" disabled={busy} onClick={() => setMessage('')}>Message</button>}
        {ran && <button type="button" onClick={() => onOpen(ran.threadId)}>Open</button>}
        {(live(task) || task.state === 'waiting-reset') && <button type="button" className="ambio-team__stop" disabled={busy} onClick={() => { void act(() => window.ambio.cancelTeamTask(session.id, task.id)) }}>Stop</button>}
      </footer>
    </div>}
  </section>
}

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
