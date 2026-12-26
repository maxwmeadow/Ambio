import { useEffect, useState, type ReactNode } from 'react'
import { AGENT_ACCESS } from '../../shared/agentDelivery'
import type { TeamSession, TeamTask } from '../../shared/agentTeams'
import { delegationMark, delegationSentence, delegationWords, type Delegation } from '../../shared/teamTasks'
import { TurnLogo } from './AgentTurn'
import { InboxIcon } from './InboxIcon'
import { Chevron } from './ui/Chevron'
import '../styles/teamView.css'

/**
 * A team's delegations in its lead's chat (docs/AGENT_TEAMS_PLAN.md §8). A
 * delegation is a conversation of its own: the chat that handed it out says
 * so in one line, where it was handed out, and the line opens it.
 */

/** The time now, kept current while `ticking`. */
export function useNow(ticking: boolean, every = 1000) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(timer)
  }, [ticking, every])
  return now
}

/** A still dot while it works, gold while it waits on the person, a tick once done. */
export function DelegationDot({ task }: { task: Delegation }) {
  const mark = delegationMark(task)
  if (mark === 'done') return <span className="ambio-delegation__tick"><InboxIcon name="check" size={13} /></span>
  return mark === 'working' || mark === 'needs-you' ? <span className="ambio-delegation__dot" data-mark={mark} aria-hidden="true" /> : null
}

/** One delegation in the chat of the lead that handed it out. It never moves or opens in place. */
export function DelegationLine({ task, problem, requests, onOpen }: {
  task: Delegation
  /** Why it never got a conversation to open. */
  problem?: string
  /** What it waits on the person for, answered here without leaving the lead. */
  requests?: ReactNode
  /** Opens its conversation; unset while it has none. */
  onOpen?: () => void
}) {
  const mark = delegationMark(task)
  const now = useNow(mark === 'working')
  const sentence = delegationSentence(task, now)
  return <div className="ambio-delegation" data-task={task.id}>
    <button type="button" className="ambio-delegation__line" data-mark={mark} disabled={!onOpen} title={`${task.title}\n${sentence}`}
      aria-label={`${task.role}: ${task.title}. ${sentence}${onOpen ? '. Open it' : ''}`} onClick={onOpen}>
      <TurnLogo clientId={task.client} className="ambio-delegation__logo" />
      <span className="ambio-delegation__role">{task.role}</span>
      <strong>{task.title}</strong>
      <span className="ambio-delegation__end">
        <DelegationDot task={task} />
        <span>{delegationWords(task, now)}</span>
        {onOpen && <Chevron size={11} />}
      </span>
    </button>
    {problem && <p className="ambio-delegation__problem">{problem}</p>}
    {requests}
  </div>
}

/** What a delegation's own conversation says besides its messages: a lower access level than the one set, and where its changes wait. */
export function DelegationNotes({ session, task }: { session: TeamSession; task: TeamTask }) {
  const attempt = task.attempts.at(-1)
  const access = attempt && accessNote(attempt.access, session.lead.memberAccess?.[attempt.member.client] ?? session.lead.access)
  const waits = task.result?.worktree && `Its changes stay in ${task.result.worktree.path} until you apply them.`
  if (!access && !waits) return null
  return <>{[access, waits].filter(Boolean).map(note => <p key={note} className="ambio-inbox__notice">{note}</p>)}</>
}

/** Why an agent runs below the level set for it: this route of its client does not offer that level. */
function accessNote(access: string | undefined, chosen: string | undefined) {
  const level = (id: string | undefined) => AGENT_ACCESS.find(item => item.id === id)?.label
  if (!access || !chosen || access === chosen || !level(access) || !level(chosen)) return undefined
  return `This agent runs at ${level(access)}, since its model has no ${level(chosen)}.`
}
