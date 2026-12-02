import { Chevron, DisclosureSummary } from './ui/Chevron'
import { useEffect, useState } from 'react'
import { useCheckoutStore, REVIEW_BRANCH } from '../store/checkoutStore'
import { checkoutName } from './checkoutModel'
import type { CanvasMessage, Sheet, WorkOrderReply } from '../store/sheetStore'
import { SheetComparison } from './SheetComparison'
import { AgentMessageContent } from './AgentMessageContent'
import { SentSheetSnapshot } from './SentSheetSnapshot'
import { SentPlanComparison } from './SentPlanComparison'

function hasReportedResult(result: WorkOrderReply['result']): boolean {
  return !!(result?.commit || result?.changedFiles?.length || result?.checks?.length || result?.remaining?.length)
}

function ReportedResult({ reply }: { reply: WorkOrderReply }) {
  const result = reply.result
  if (!result || !hasReportedResult(result)) return null
  return <div className="ambio-inbox__reported">
    <div className="ambio-inbox__evidence-label">Agent report <span>checks supplied by agent</span></div>
    {result.commit && <p><strong>Commit</strong> <code>{result.commit}</code></p>}
    {!!result.changedFiles?.length && <div><strong>Changed files</strong><ul>{result.changedFiles.map((file, index) => <li key={`${file}:${index}`}><code>{file}</code></li>)}</ul></div>}
    {!!result.checks?.length && <div><strong>Checks</strong><ul>{result.checks.map((check, index) => <li key={index}><code>{check.command}</code> — {check.outcome}</li>)}</ul></div>}
    {!!result.remaining?.length && <div><strong>Remaining</strong><ul>{result.remaining.map((item, index) => <li key={index}>{item}</li>)}</ul></div>}
  </div>
}

type AgentTurnDetailsProps = { message: CanvasMessage; workspaceId: string; currentSheet?: Sheet }

export function agentTurnDetails(props: AgentTurnDetailsProps) {
  const { message } = props
  if (message.sessions?.length || message.sheetId || message.priorReplies?.length || message.review ||
      hasReportedResult(message.reply?.result)) return <AgentTurnDetails {...props} />
}

function AgentTurnDetails({ message, workspaceId, currentSheet }: AgentTurnDetailsProps) {
  const [expanded, setExpanded] = useState(message.status !== 'answered' && message.review?.decision === 'reopened')
  const [compareOpen, setCompareOpen] = useState(false)
  useEffect(() => {
    if (message.status === 'answered') setExpanded(false)
    else if (message.review?.decision === 'reopened') setExpanded(true)
  }, [message.review?.id, message.status])
  const accepted = message.status === 'answered' && message.review?.decision === 'accepted'
  const sentRevision = message.sentSheetRevision ?? 0
  const sheetChanged = !!currentSheet && sentRevision > 0 && currentSheet.revision !== sentRevision
  return <section className="ambio-inbox__review" aria-label="Turn details">
    <button type="button" className="ambio-inbox__review-toggle" aria-expanded={expanded} onClick={() => { if (!expanded && message.status === 'answered' && currentSheet) setCompareOpen(true); setExpanded(!expanded) }}>
      <span><Chevron expanded={expanded} /> Turn details</span>
    </button>
    {expanded && <div className="ambio-inbox__review-body">
      <RunBranchReview sessions={message.sessions} />
      {message.sheetId && <div className="ambio-inbox__sent-sheet" data-changed={sheetChanged || undefined}>
        <strong>Sheet sent to agent</strong>
        <span>{message.sentSheetName || currentSheet?.name || 'Attached sheet'}{sentRevision > 0 ? `, revision ${sentRevision}` : ''}</span>
        {sheetChanged && <p>Current sheet is revision {currentSheet.revision}. The agent received revision {sentRevision}.</p>}
        {!currentSheet && <p>The current sheet is unavailable. You can still view the plan sent with this message.</p>}
        <SentSheetSnapshot workspaceId={workspaceId} messageId={message.id} />
      </div>}
      {message.sheetId && <SentPlanComparison workspaceId={workspaceId} messageId={message.id} />}
      {!!message.sessions?.length && <div className="ambio-inbox__review-sessions"><strong>Work sessions</strong><ul>{message.sessions.map(session => <li key={session.id}>
        <span className="ambio-inbox__session-goal">{session.goal || 'Untitled work'}</span>
        <span className="ambio-inbox__session-meta">{[session.agent || 'Agent', session.branch ? `on ${session.branch}` : '', session.endedAt ? 'finished' : 'still working'].filter(Boolean).join(', ')}</span>
        {session.notes.length > 0 && <ol>{session.notes.map((entry, index) => <li key={`${entry.ts}:${index}`}>{entry.text}</li>)}</ol>}{session.summary && <p>{session.summary}</p>}</li>)}</ul></div>}
      {message.reply && <ReportedResult reply={message.reply} />}
      {message.sheetId && currentSheet && <div className="ambio-inbox__review-sheet"><div className="ambio-inbox__evidence-label">Current sheet structure <span>live canvas</span></div><button type="button" className="ambio-inbox__review-compare" onClick={() => setCompareOpen(!compareOpen)}>{compareOpen ? 'Hide comparison' : 'Compare current sheet'}</button>{compareOpen && <SheetComparison workspaceId={workspaceId} sheetId={message.sheetId} />}</div>}
      {!!message.priorReplies?.length && <div className="ambio-inbox__review-prior"><strong>Earlier submissions</strong>{message.priorReplies.map((reply, index) => <details key={`${reply.createdAt}:${index}`}><DisclosureSummary>{reply.agent}, {new Date(reply.createdAt).toLocaleString()}</DisclosureSummary><AgentMessageContent text={reply.body} /><ReportedResult reply={reply} /></details>)}</div>}
      {(message.reviews?.length ?? 0) > 1 && <div className="ambio-inbox__review-history"><strong>Earlier reviews</strong><ol>{message.reviews!.slice(0, -1).map(review => <li key={review.id}>{review.decision === 'accepted' ? 'Accepted' : 'Changes requested'}, {new Date(review.createdAt).toLocaleString()}{review.note && <p>{review.note}</p>}</li>)}</ol></div>}
      {message.review?.decision === 'reopened' && <div className="ambio-inbox__review-feedback"><strong>{message.status === 'answered' ? 'Previous feedback' : 'Changes requested'}</strong><p>{message.review.note}</p></div>}
      {accepted && <p className="ambio-inbox__review-accepted">Accepted by you, {new Date(message.review!.createdAt).toLocaleString()}</p>}
    </div>}
  </section>
}

/**
 * Review an agent's worktree as branch changes. The branch menu applies or
 * discards the worktree.
 */
function RunBranchReview({ sessions }: { sessions?: Array<{ rootId?: string }> }) {
  const elsewhere = useCheckoutStore(state => {
    const checkouts = state.snapshot?.checkouts ?? []
    return checkouts.find(checkout => !checkout.isFocused && sessions?.some(session => session.rootId === checkout.rootId))
  })
  if (!elsewhere) return null
  const name = checkoutName(elsewhere)
  return <div className="ambio-inbox__review-branch">
    <span>Worked on <code>{name}</code>{elsewhere.isAmbioRun ? ' in its own worktree' : ''}.</span>
    <button type="button" onClick={() => window.dispatchEvent(new CustomEvent(REVIEW_BRANCH, { detail: { rootId: elsewhere.rootId, name } }))}>Review this branch</button>
  </div>
}
