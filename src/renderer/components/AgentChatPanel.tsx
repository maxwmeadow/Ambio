import { questionAnswers } from '../../shared/agentQuestions'
import { AnswerRecord } from './PinnedQuestion'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { isTeamWake } from '../../shared/agentTeams'
import { turnNotice, type SessionSender } from '../../shared/agentSessions'
import { AgentLetter, TurnNotice } from './SessionLinks'
import { UsageLimitNotice, useResumeEntries } from './UsageLimitNotice'
import type { AgentFailure } from '../../shared/agentFailure'
import { clashBranch, clashBrief } from '../../shared/mapClash'
import { apiBranchMaps } from '../canvas/branchMapApi'
import { CHAT_CONTEXT_MARK, chatMessageAnswer, chatRequest, type ChatConversation, type ChatMessage, type ChatProvider, type ChatQuestion, type ChatSnapshot } from '../../shared/agentChat'
import { characters, CHAT_INPUT_LIMIT } from '../../shared/messageLimits'
import { isResumeMessage } from '../../shared/agentResume'
import { AgentTurnCard } from './AgentTurn'
import { chatPartTimes, chatWorkItems, thinkingSince, type WorkItem } from '../../shared/turnPresentation'

import { agentTurnDetails } from './AgentTurnDetails'
import { WorkOrderCodeChecks } from './WorkOrderCodeChecks'
import { useSheetStore, type CanvasMessage } from '../store/sheetStore'
import { forkTranscript, inboxStatus, turnLabel, turnRequest } from './inboxModel'
import { MessageTools } from './MessageTools'
import { conversationKey, useConversationPreferences } from '../store/conversationPreferences'
import { isAmbioToolsPermission } from '../../shared/toolServers'
import type { ChatTurnDraft } from './agentMessageQueue'
import '../styles/agentChat.css'

/**
 * Ambio's own chat agent, as one kind of conversation in the agent panel.
 *
 * An agent Ambio starts or hands off to answers one turn at a time through a
 * work order; this one streams. So the panel shares everything around the
 * transcript (the conversation list, modes, attachments, the composer) and
 * this module supplies the two things that differ: how a turn is sent, and
 * how the conversation reads while it happens.
 */

/** Settings saves a model service; open panels pick it up. */
export const CHAT_PROVIDERS_CHANGED = 'ambio:chat-providers-changed'

/** The thread a built-in conversation's Build work orders share. */
export const chatThreadId = (conversationId: string) => `chat:${conversationId}`

export function useAgentChat(workspaceId: string, activeId: string | null, enabled = true) {
  const [providers, setProviders] = useState<ChatProvider[]>([])
  const [conversations, setConversations] = useState<ChatConversation[]>([])
  const [snapshot, setSnapshot] = useState<ChatSnapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const generation = useRef(0)
  const lock = useRef(false)
  const selectedId = useRef(activeId)
  selectedId.current = activeId
  const lastStates = useRef(new Map<string, string>())
  const fail = (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure))
  const reload = useCallback(async () => {
    if (!enabled || !workspaceId || !window.ambio?.chatProviders) return
    const request = ++generation.current
    try {
      const [services, threads] = await Promise.all([window.ambio.chatProviders(), window.ambio.chatConversations(workspaceId)])
      if (generation.current !== request) return
      for (const thread of threads) {
        const previous = lastStates.current.get(thread.id)
        if (previous && ['working', 'waiting'].includes(previous) && thread.state === 'idle' && !document.hasFocus()) void window.ambio.notify({ title: `New reply: ${useConversationPreferences.getState().items[conversationKey(workspaceId, thread.id)]?.title || thread.title}`, body: 'Open the conversation to read it.', tag: `chat:${thread.id}`, workspaceId, threadId: thread.id })
        lastStates.current.set(thread.id, thread.state)
      }
      setProviders(services); setConversations(threads)
    } catch (failure) { fail(failure) }
  }, [enabled, workspaceId])
  useEffect(() => {
    if (!enabled) return
    void reload()
    const timer = setInterval(() => { void reload() }, 3000)
    return () => clearInterval(timer)
  }, [enabled, reload])
  useEffect(() => {
    if (!enabled) return
    const changed = () => { void reload() }
    window.addEventListener(CHAT_PROVIDERS_CHANGED, changed)
    return () => window.removeEventListener(CHAT_PROVIDERS_CHANGED, changed)
  }, [enabled, reload])
  useEffect(() => {
    let disposed = false
    setSnapshot(null); setError('')
    if (!enabled || !activeId) return
    // The saved copy is complete for a finished turn, so opening a conversation
    // does not start its agent; the poll below takes over while a turn runs.
    void window.ambio.cachedChat(activeId).then(value => { if (!disposed) setSnapshot(value) }, fail)
    return () => { disposed = true }
  }, [enabled, activeId])
  const running = !!snapshot && ['working', 'waiting'].includes(snapshot.conversation.state)
  useEffect(() => {
    if (!enabled || !activeId || !running) return
    let disposed = false; let fetching = false
    const refresh = async () => {
      if (fetching) return; fetching = true
      try {
        const value = await window.ambio.chatSnapshot(activeId)
        if (!disposed) { setSnapshot(value); setConversations(items => items.map(item => item.id === activeId ? value.conversation : item)) }
      } catch (failure) {
        if (disposed) return
        fail(failure)
        // The agent may have exited; the saved state says whether to keep polling.
        try { const value = await window.ambio.cachedChat(activeId); if (!disposed && !['working', 'waiting'].includes(value.conversation.state)) setSnapshot(value) } catch { /* keep the current history */ }
      } finally { fetching = false }
    }
    void refresh(); const timer = setInterval(() => { void refresh() }, 1000)
    return () => { disposed = true; clearInterval(timer) }
  }, [enabled, activeId, running])

  /** Send one turn; starts the conversation when there is none. Returns its id. */
  /** Conversations whose latest message handed them a map clash. */
  const [settling, setSettling] = useState<ReadonlySet<string>>(new Set())
  const send = async ({ conversationId, providerId, text, plan, selection, sheetId, model, thinking, team, teamAccess, leaveTeam, command }: ChatTurnDraft, requestId?: string): Promise<string | null> => {
    if (lock.current) {
      if (requestId) throw new Error('Another message is being sent.')
      return null
    }
    lock.current = true; setBusy(true); setError('')
    let id = conversationId
    try {
      if (!id) {
        const conversation = await window.ambio.createChat(workspaceId, providerId, model)
        id = conversation.id
        setConversations(items => [conversation, ...items])
      }
      // A turn goes to the chat as the person wrote it, with what they attached
      // (DECISIONS 2026-11-23); Ambio records its changes for Review Changes.
      let message = text
      // A map clash is spelled out as it stands now: which files, and where each branch has them.
      const clashed = selection.flatMap(reference => clashBranch(reference) ?? [])
      const open = clashed.length ? (await apiBranchMaps(workspaceId)).conflicts : []
      const clashes = clashed.map(branch => `\n${clashBrief(open, branch)}`).join('')
      if (selection.length || sheetId) {
        message += `${CHAT_CONTEXT_MARK}${selection.join('\n')}${clashes}${sheetId ? `\nSheet ID: ${sheetId}. Read its current revision using Ambio's tools.` : ''}`
      }
      if (message.length > CHAT_INPUT_LIMIT) throw new Error(`This message and its attached context exceed ${characters(CHAT_INPUT_LIMIT)}. Shorten the message or remove the attachment.`)
      await window.ambio.sendChat({ conversationId: id, text: message, plan, model, command, ...(model && thinking ? { thinking } : {}), requestId, ...(team ? { team, ...(teamAccess ? { teamAccess } : {}) } : {}), ...(leaveTeam ? { leaveTeam } : {}) })
      const placing = clashed.length > 0, sentTo = id
      setSettling(current => current.has(sentTo) === placing ? current : new Set(placing ? [...current, sentTo] : [...current].filter(item => item !== sentTo)))
      const value = await window.ambio.cachedChat(id)
      if (!requestId || selectedId.current === id) setSnapshot(value)
      setConversations(items => items.map(item => item.id === id ? value.conversation : item))
      return id
    } catch (failure) {
      if (requestId) throw failure
      fail(failure)
      if (id) try { setSnapshot(await window.ambio.cachedChat(id)) } catch { /* retain the existing history */ }
      return null
    } finally { setBusy(false); lock.current = false }
  }
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true)
    try { await work() } catch (failure) { fail(failure) } finally { setBusy(false) }
  }
  const stop = async (id = activeId): Promise<boolean> => {
    if (!id || lock.current) return false
    lock.current = true; setBusy(true); setError('')
    try {
      await window.ambio.stopChat(id)
      const value = await window.ambio.cachedChat(id)
      if (selectedId.current === id) setSnapshot(value)
      setConversations(items => items.map(item => item.id === id ? value.conversation : item))
      return true
    } catch (failure) { fail(failure); return false }
    finally { lock.current = false; setBusy(false) }
  }
  const approve = (requestId: string, allow: boolean) => activeId && act(() => window.ambio.approveChat(activeId, requestId, allow))
  const answered = () => { if (activeId) void window.ambio.chatSnapshot(activeId).then(setSnapshot, fail) }
  const remove = async (id: string) => {
    generation.current++
    await window.ambio.deleteChat(id)
    setConversations(items => items.filter(item => item.id !== id))
    if (activeId === id) setSnapshot(null)
  }
  return { settling, providers, conversations, remove, snapshot, busy, error, setError, running, send, stop, approve, answered, fail }
}

export type AgentChatState = ReturnType<typeof useAgentChat>

/** What the person wrote, and the work order an older Build turn created, from what the agent was sent. */
export function chatUserTurn(text: string): { text: string; workOrderId?: string; forked?: boolean; from?: SessionSender; lead?: { tookOver?: string } } {
  const said = chatRequest(text)
  const { text: words, forked, from, lead } = turnRequest({ note: said.text })
  return { ...said, text: words, ...(forked ? { forked } : {}), ...(from ? { from } : {}), ...(lead ? { lead } : {}) }
}

/** The service a conversation uses, as the panel names it. */

export function ChatTranscript({ chat, workspaceId, workOrders, agentLabel, between, onFork }: {
  chat: AgentChatState; workspaceId: string; workOrders: CanvasMessage[]; agentLabel: string
  /** Start a new conversation carrying this one up to a reply, or up to a message with it back in the box. */
  onFork?: (transcript: string, draft?: string) => void
  /** A team's lead: the delegations each turn handed out and that did not come back within it, shown after it (AGENT_TEAMS_PLAN §8). */
  between?: (turns: { at?: number; items?: WorkItem[] }[]) => ReactNode[]
}) {
  const snapshot = chat.snapshot
  if (!snapshot) return null
  // A turn is what the person said and everything the agent did after it.
  const turns: { user?: ChatMessage; replies: ChatMessage[] }[] = []
  for (const message of snapshot.messages) {
    if (message.role === 'user' || !turns.length) turns.push({ user: message.role === 'user' ? message : undefined, replies: message.role === 'user' ? [] : [message] })
    else turns[turns.length - 1].replies.push(message)
  }
  const state = snapshot.conversation.state
  const textOf = (user?: ChatMessage) => user?.parts.filter(part => part.kind === 'text').map(part => part.text).join('\n')
  const saidOf = (user?: ChatMessage) => {
    if (!user) return null
    return chatUserTurn(textOf(user)!)
  }
  const answerOf = (index: number) => {
    const turn = turns[index]
    const current = index === turns.length - 1
    return !turn.user?.stopped && (!current || state === 'idle') ? chatMessageAnswer(turn.replies.at(-1)) : ''
  }
  const forkAt = (index: number, fromMessage = false) => onFork?.(forkTranscript(turns.slice(0, fromMessage ? index : index + 1).map((turn, at) => ({ you: saidOf(turn.user)?.text ?? '', agent: agentLabel, reply: answerOf(at) }))),
    fromMessage ? saidOf(turns[index].user)?.text : undefined)
  const places = between?.(turns.map(turn => ({ at: turn.user?.createdAt, items: chatWorkItems(turn.replies.flatMap(reply => reply.parts)) })))
  return <>
    {turns.map((turn, index) => {
      const said = saidOf(turn.user)
      const given = questionAnswers(textOf(turn.user))
      const plan = turn.user?.plan === true
      const order = said?.workOrderId ? workOrders.find(item => item.id === said.workOrderId) : undefined
      const current = index === turns.length - 1
      const working = chat.running && (state === 'working' || state === 'waiting') && current
      const stopped = !!turn.user?.stopped || (current && state === 'interrupted' && !snapshot.conversation.error)
      const lastReply = turn.replies.at(-1)
      // Out of usage is not an error: it says when it resets, and Ambio continues then, as a turn of its own.
      const limit = current && state === 'failed' && snapshot.conversation.failure?.class === 'usage_limit' ? snapshot.conversation.failure : undefined
      const ranOut = !!limit || isResumeMessage(textOf(turns[index + 1]?.user))
      const answer = !stopped && !ranOut && (!current || state === 'idle') ? chatMessageAnswer(lastReply) : ''
      const lastAt = lastReply?.completedAt ?? lastReply?.createdAt
      const items = chatWorkItems(turn.replies.flatMap(reply => reply.parts))
      const details = order?.reply && agentTurnDetails({ message: order, workspaceId, currentSheet: useSheetStore.getState().sheets.find(item => item.id === order.sheetId) })
      return <article key={turn.user?.id ?? `turn-${index}`} data-turn={turn.user?.id} className="ambio-inbox__message">
        {given && <div className="ambio-turn__answered">{given.map(answer => <AnswerRecord key={answer.id} answer={answer} agent={agentLabel} />)}</div>}
        {said && turnNotice(said.text) && <TurnNotice text={said.text} />}
        {said?.lead?.tookOver && <p className="ambio-inbox__notice">{said.lead.tookOver}. {agentLabel} continued.</p>}
        {/* Results going back to a team's lead are its delegations' own; they are not the person's words. */}
        {said && !given && !(said.lead?.tookOver && index > 0) && !isTeamWake(said.text) && !turnNotice(said.text) && (said.from || said.lead
          ? <AgentLetter text={said.text} from={said.from} tools={<MessageTools text={said.text} what="message" onFork={onFork ? () => forkAt(index, true) : undefined} />} />
          : <div className="ambio-inbox__user"><span className="ambio-inbox__entry-label">YOU{turnLabel(plan) && <span className="ambio-inbox__turn-plan">{turnLabel(plan)}</span>}{said.forked && <span className="ambio-inbox__turn-plan">Forked</span>}<MessageTools text={said.text} what="message" onFork={onFork ? () => forkAt(index, true) : undefined} /></span><p>{said.text}</p></div>)}
        {(working || stopped || limit || items.length > 0) && <AgentTurnCard className="ambio-chat__reply" agent={agentLabel} clientId="ambio-chat" working={working} stopped={stopped}
          startedAt={turn.user?.createdAt} lastAt={lastAt} thinkingAt={thinkingSince(chatPartTimes(turn.replies.flatMap(reply => reply.parts)))} items={items} rootPath={snapshot.conversation.rootPath} answer={answer ? { text: answer } : undefined}
          answeredAt={answer ? lastAt : undefined} onFork={onFork && answer ? () => forkAt(index) : undefined} footer={details}
          ending={ranOut ? { tone: 'usage', text: `${agentLabel} ran out of usage.` } : undefined} status={limit ? <ChatUsageLimit failure={limit} workspaceId={snapshot.conversation.workspaceId} conversationId={snapshot.conversation.id} /> : undefined} />}
        {order && <>
          {!stopped && <div className="ambio-inbox__meta"><span className={`ambio-inbox__status ambio-inbox__status--${order.status}`}>{inboxStatus(order)}</span></div>}
          {order.codeChecks && order.codeChecks.length > 0 && <WorkOrderCodeChecks checks={order.codeChecks} />}
        </>}
        {places?.[index]}
      </article>
    })}
    {snapshot.approvals.map(item => <section key={item.id} className="ambio-inbox__permission" role="group" aria-label={`Permission request: ${item.permission}`}>
      <strong>The agent is asking: {item.permission}</strong>
      {item.patterns.length > 0 && <code>{item.patterns.join('\n')}</code>}
      <div>
        {(!snapshot.conversation.plan || isAmbioToolsPermission(item.permission)) && <button type="button" className="ambio-inbox__permission-allow" disabled={chat.busy} onClick={() => { void chat.approve(item.id, true) }}>Allow</button>}
        <button type="button" disabled={chat.busy} onClick={() => { void chat.approve(item.id, false) }}>Don&rsquo;t allow</button>
        <small>It waits for your answer.</small>
      </div>
    </section>)}
    {snapshot.questions.map(item => <QuestionCard key={item.id} item={item} conversationId={snapshot.conversation.id} fail={chat.fail} done={chat.answered} />)}
    {/* Working shows on the turn itself; this is for a turn waiting on the person or one that did not finish. */}
    {(state === 'waiting' || state === 'failed' && snapshot.conversation.failure?.class !== 'usage_limit' || state === 'interrupted' && snapshot.conversation.error) && <div className="ambio-chat__status" role="status">
      <span className={chat.running ? 'ambio-chat__pulse' : ''} />
      {state === 'waiting' ? 'Waiting for you' : snapshot.conversation.error ?? 'Stopped'}
      {state === 'interrupted' && <button type="button" disabled={chat.busy} onClick={() => { void chat.stop() }}>Stop previous run</button>}
    </div>}
  </>
}

function ChatUsageLimit({ failure, workspaceId, conversationId }: { failure: AgentFailure; workspaceId: string; conversationId: string }) {
  const plan = useResumeEntries(workspaceId).find(entry => entry.threadId === `chat:${conversationId}`)
  return <UsageLimitNotice agent="Ambio chat" failure={failure} entry={plan} />
}

function QuestionCard({ item, conversationId, done, fail }: { item: ChatQuestion; conversationId: string; done: () => void; fail: (error: unknown) => void }) {
  const [answers, setAnswers] = useState<string[][]>(item.questions.map(() => []))
  const [busy, setBusy] = useState(false)
  const reply = async (value: string[][] | null) => { setBusy(true); try { await window.ambio.answerChat(conversationId, item.id, value); done() } catch (error) { fail(error) } finally { setBusy(false) } }
  return <section className="ambio-chat__request" aria-label="Agent question"><strong>The agent needs your input</strong>{item.questions.map((question, index) => <fieldset key={index} disabled={busy}><legend>{question.question}</legend>{question.options.map(option => <label key={option.label} title={option.description}><input type={question.multiple ? 'checkbox' : 'radio'} name={`${item.id}-${index}`} checked={answers[index].includes(option.label)} onChange={() => setAnswers(value => value.map((answer, i) => i !== index ? answer : question.multiple ? answer.includes(option.label) ? answer.filter(label => label !== option.label) : [...answer, option.label] : [option.label]))} />{option.label}<small>{option.description}</small></label>)}<input aria-label={`Your answer: ${question.header}`} placeholder="Or write your answer" value={answers[index].filter(answer => !question.options.some(option => option.label === answer)).join(', ')} onChange={event => setAnswers(value => value.map((answer, i) => i === index ? event.target.value ? [event.target.value] : [] : answer))} /></fieldset>)}<div className="ambio-chat__actions"><button type="button" disabled={busy || answers.some(answer => !answer.length)} onClick={() => { void reply(answers) }}>Continue</button><button type="button" disabled={busy} onClick={() => { void reply(null) }}>Dismiss question</button></div></section>
}
