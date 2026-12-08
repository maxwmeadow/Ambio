import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentHostInfo } from '../../../electron/preload'
import { CLI_CLIENTS, MAPPING_DRAFT_GUIDANCE, type DeliveryHost, type MappingAttempt } from '../../shared/agentDelivery'
import { archdApi } from '../archdEndpoint.ts'
import type { ChatProvider } from '../../shared/agentChat'
import { useSheetStore } from '../store/sheetStore'
import { CHAT_PROVIDERS_CHANGED } from '../components/AgentChatPanel'
import { MAPPING_CONTRACT, MAPPING_PROGRESS } from '../components/inboxModel'
import { useProposalDrafts } from '../components/ProposalDraftProgress'
import { discoveryRequest } from '../components/agentDiscovery'
import { AgentTurnCard } from '../components/AgentTurn'
import { chatWorkItems, deliveryWorkItems, type WorkItem } from '../../shared/turnPresentation'
import { toolRow } from '../../shared/agentActivity'

/** Mapping is a finite, scoped session whose last action submits the map. */

/** A mapping Ambio started, kept per project so reopening setup follows it. */
export type MappingRun =
  | { kind: 'run'; workspaceId: string; messageId: string; hostId: string; label: string; model?: string; thinking?: string; attemptId?: string }
  | { kind: 'chat'; workspaceId: string; conversationId: string; label: string; model?: string; attemptId?: string }

const runKey = (workspaceId: string) => `ambio:setup-mapping:${workspaceId}`

export function rememberedMappingRun(workspaceId: string): MappingRun | null {
  try {
    const saved = JSON.parse(localStorage.getItem(runKey(workspaceId)) ?? 'null')
    return saved && saved.workspaceId === workspaceId && (saved.kind === 'run' || saved.kind === 'chat') ? saved : null
  } catch { return null }
}

export function rememberMappingRun(run: MappingRun | null, workspaceId: string): void {
  try { run ? localStorage.setItem(runKey(workspaceId), JSON.stringify(run)) : localStorage.removeItem(runKey(workspaceId)) } catch { /* followed in memory */ }
}

/** An agent Ambio can run to map a project, or Ambio chat before it is set up. */
export type RunnableChoice =
  | { id: string; label: string; kind: 'chat'; provider: ChatProvider }
  | { id: string; label: string; kind: 'run'; host: DeliveryHost }
  // Ambio chat before a model service exists: offered so it is never invisible.
  | { id: string; label: string; kind: 'setup' }

export const CHAT_SETUP = 'chat-setup'

/** Create the durable boundary before launching any mapping agent. */
export async function createMappingAttempt(workspaceId: string, messageId?: string): Promise<MappingAttempt> {
  const response = await fetch(`${archdApi()}/api/mapping-attempts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId, messageId }) })
  if (!response.ok) throw new Error(await response.text())
  return (await response.json()).attempt as MappingAttempt
}

export async function stopMappingRun(run: MappingRun): Promise<void> {
  let revokeError: unknown
  if (run.attemptId) {
    try {
      const response = await fetch(`${archdApi()}/api/mapping-attempts/${encodeURIComponent(run.attemptId)}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: run.workspaceId }) })
      if (!response.ok) throw new Error(await response.text())
      if ((await response.json()).endedAt) return
    } catch (error) { revokeError = error }
  }
  if (run.kind === 'chat') {
    const id = run.conversationId || (await window.ambio.chatConversations(run.workspaceId, run.attemptId)).find(item => item.mappingAttemptId === run.attemptId)?.id
    if (id) await window.ambio.stopChat(id)
  }
  else {
    const runs = await window.ambio.listDeliveryRuns(run.workspaceId)
    const current = runs.find(item => item.messageId === run.messageId && ['starting', 'running', 'stopping'].includes(item.state))
    if (current) await window.ambio.stopDeliveryRun(run.workspaceId, current.key)
  }
  if (revokeError) throw revokeError
  if (run.attemptId) {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      const response = await fetch(`${archdApi()}/api/mapping-attempts/${encodeURIComponent(run.attemptId)}?workspace=${encodeURIComponent(run.workspaceId)}`)
      if (!response.ok) throw new Error(await response.text())
      if ((await response.json()).endedAt) return
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    throw new Error('The previous mapping agent has not stopped yet. Retry remains locked until it exits.')
  }
}

/** Ambio chat's services and the CLIs on this computer, kept current as services change. */
export function useRunnableChoices() {
  const [targets, setTargets] = useState<DeliveryHost[]>(() => CLI_CLIENTS.map(client => ({ ...client, route: 'run', available: false, detail: 'CLI not found.' })))
  const [providers, setProviders] = useState<ChatProvider[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const generation = useRef(0)
  const active = useRef(false)
  const refresh = useCallback(async () => {
    const request = ++generation.current
    setLoading(true); setError('')
    const current = () => active.current && generation.current === request
    const failures: string[] = []
    await Promise.allSettled([
      discoveryRequest(() => window.ambio.listDeliveryHosts()).then(found => {
        if (current()) setTargets(CLI_CLIENTS.map(client => found.find(host => host.id === client.id && host.route === 'run') ?? { ...client, route: 'run', available: false, detail: 'CLI not found.' }))
      }).catch(() => {
        failures.push('Could not check CLI installations. Rescan to retry.')
        if (current()) setTargets(previous => previous.map(host => ({ ...host, available: false, discoveryError: 'Could not check this CLI. Rescan to retry.' })))
      }),
      discoveryRequest(() => window.ambio.chatProviders()).then(found => { if (current()) setProviders(found) }).catch(() => { failures.push('Could not load model services. Rescan to retry.') }),
    ])
    if (current()) { setLoading(false); setError(failures.join(' ')) }
  }, [])
  useEffect(() => {
    active.current = true
    void refresh()
    const load = () => { void refresh() }
    window.addEventListener(CHAT_PROVIDERS_CHANGED, load)
    return () => { active.current = false; ++generation.current; window.removeEventListener(CHAT_PROVIDERS_CHANGED, load) }
  }, [refresh])
  const choices: RunnableChoice[] = [
    ...targets.map(host => ({ id: host.id, label: CLI_CLIENTS.find(client => client.id === host.id)?.label ?? host.label, kind: 'run' as const, host })),
    ...providers.map(provider => ({ id: `chat:${provider.id}`, label: 'Ambio chat', kind: 'chat' as const, provider })),
    ...(providers.length ? [] : [{ id: CHAT_SETUP, label: 'Ambio chat', kind: 'setup' as const }]),
  ]
  return { choices, loading, error, refresh }
}

/**
 * Start mapping with an agent Ambio runs. Adding Ambio to the user's own
 * sessions of that CLI is attempted first when asked; it never blocks the run.
 * Returns the run, and a warning when the add did not work.
 */
export async function startMapping({ choice, workspaceId, projectRoot, installer, required, model, thinking }: {
  choice: Exclude<RunnableChoice, { kind: 'setup' }>; workspaceId: string; projectRoot: string; installer?: AgentHostInfo
  /** An install the agent cannot work without (RUN_NEEDS_INSTALL): a failure stops the mapping. */
  required?: AgentHostInfo; model?: string
  /** The chosen model's thinking level, for Ambio chat or an agent Ambio runs. */
  thinking?: string
}): Promise<{ run: MappingRun; warning?: string }> {
  if (choice.kind === 'run' && !choice.host.available) throw new Error(choice.host.discoveryError ?? 'This CLI is not available. Locate its executable or rescan before mapping.')
  let warning: string | undefined
  if (required) {
    const outcome = await window.ambio.installAgent(required.id, projectRoot).catch(failure => ({ ok: false, detail: String(failure) }))
    if (!outcome.ok) throw new Error(`Ambio could not be added to ${required.familyLabel || required.label}, so ${choice.label} would have no access to Ambio: ${outcome.detail}`)
  }
  if (installer) {
    const outcome = await window.ambio.installAgent(installer.id, projectRoot).catch(failure => ({ ok: false, detail: String(failure) }))
    if (!outcome.ok) warning = `Ambio could not be added to your own ${choice.label} sessions: ${outcome.detail} The mapping still runs.`
  }
  const brief = await window.ambio.mappingBrief()
  const request = `${MAPPING_CONTRACT} ${MAPPING_PROGRESS}\n\n${MAPPING_DRAFT_GUIDANCE}\n\n${brief}`
  let run: MappingRun
  if (choice.kind === 'chat') {
    const attempt = await createMappingAttempt(workspaceId)
    run = { kind: 'chat', workspaceId, conversationId: '', label: choice.label, model, attemptId: attempt.id }
    rememberMappingRun(run, workspaceId)
    const conversation = await window.ambio.createChat(workspaceId, choice.provider.id, model, attempt.id)
    run = { kind: 'chat', workspaceId, conversationId: conversation.id, label: choice.label, model, attemptId: attempt.id }
    rememberMappingRun(run, workspaceId)
    try {
      await window.ambio.sendChat({ conversationId: conversation.id, text: request, plan: true, ...(model ? { model } : {}), ...(model && thinking ? { thinking } : {}) })
    } catch (error) { await window.ambio.stopChat(conversation.id); throw error }
    run = { kind: 'chat', workspaceId, conversationId: conversation.id, label: choice.label, model, attemptId: attempt.id }
  } else {
    const messageId = crypto.randomUUID()
    await useSheetStore.getState().sendToAgent(workspaceId, request, [], null, messageId, [], { threadId: messageId, plan: true })
    const attempt = await createMappingAttempt(workspaceId, messageId)
    run = { kind: 'run', workspaceId, messageId, hostId: choice.host.id, label: choice.label, model, thinking, attemptId: attempt.id }
    rememberMappingRun(run, workspaceId)
    await window.ambio.deliverWorkOrder({ workspaceId, messageId, hostId: choice.host.id, mappingAttemptId: attempt.id, ...(model ? { model } : {}), ...(model && thinking ? { thinking } : {}) })
    run = { kind: 'run', workspaceId, messageId, hostId: choice.host.id, label: choice.label, model, thinking, attemptId: attempt.id }
  }
  rememberMappingRun(run, workspaceId)
  return { run, warning }
}

type MappingState = 'stopping' | 'finishing' | 'working' | 'paused' | 'done' | 'failed' | 'stopped' | 'waiting'

function cleanErrorMessage(raw: string): string {
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.error === 'string') return cleanErrorMessage(parsed.error)
  } catch { /* not JSON */ }
  const match = /\{"error":"(.*?)"\}/.exec(raw)
  if (match) return match[1].replace(/\\"/g, '"').replace(/\\n/g, ' ')
  return raw.replace(/\\"/g, '"').replace(/\\n/g, ' ')
}

function mappingIssue(items: WorkItem[]): string {
  const latestTurn = items.slice(items.findLastIndex(item => item.kind === 'sent' && item.text === 'Continue mapping') + 1)
  const commandTooLong = latestTurn.some(item => /filename or extension is too long/i.test(item.output ?? ''))
  const refusal = /^Refused \u00b7 (?:File )?(.+) \(this turn does not change the project\)$/
  const target = latestTurn.findLast(item => refusal.test(item.text))?.text.match(refusal)?.[1]
  if (commandTooLong || target) return [
    commandTooLong ? 'Windows rejected a command because it was too long.' : '',
    target ? `Ambio blocked a change to ${target} because mapping only reads project files.` : '',
  ].filter(Boolean).join(' ')
  const error = latestTurn.findLast(item => item.kind === 'error' || item.text.includes('{"error"'))
  if (error) return cleanErrorMessage(error.text)
  const failed = latestTurn.findLast(item => item.kind === 'tool' && /^(failed|error|declined)$/.test(item.status ?? '') && item.output?.trim())
  const output = failed?.output?.trim()
  return output ? `Last tool error: ${output.length > 260 ? `${output.slice(0, 260)}…` : output}` : ''
}

/** How much of a run's activity is kept on screen. */
const LOG_ITEMS = 600

/** What the mapping agent is doing, live, with formatted streams and recovery controls. */
export function MappingActivity({
  run,
  onDismiss,
  onRetry,
}: {
  run: MappingRun
  onDismiss: () => void
  onRetry?: () => Promise<void>
}) {
  const [items, setItems] = useState<WorkItem[]>([])
  const [state, setState] = useState<MappingState>('working')
  const [detail, setDetail] = useState('')
  const [attempt, setAttempt] = useState<MappingAttempt | null>(null)
  const [rootPath, setRootPath] = useState<string>()
  const [startTime, setStartTime] = useState(() => Date.now())
  const [lastAt, setLastAt] = useState<number>()
  const [pausedRunKey, setPausedRunKey] = useState<string>()
  const [action, setAction] = useState<'continue' | 'restart' | 'stop'>()
  const [actionError, setActionError] = useState('')
  const log = useRef<HTMLDivElement>(null)
  const following = useRef(true)

  useLayoutEffect(() => {
    const el = log.current
    if (el && following.current) el.scrollTop = el.scrollHeight
  }, [items, state])

  const drafts = useProposalDrafts(run.workspaceId, 2000)

  useEffect(() => {
    let active = true
    let finished = false
    let timer: ReturnType<typeof setTimeout>
    let polling = false
    let repoll = false
    // Items can be replaced in place, so each poll rereads the visible window.
    let after = 0
    let runKey = ''
    following.current = true
    setItems([])
    setState('working')
    setDetail('')
    setAttempt(null)
    setRootPath(undefined)
    setStartTime(Date.now())
    setLastAt(undefined)
    setPausedRunKey(undefined)
    setActionError('')
    const show = (items: WorkItem[]) => {
      const next = items.filter(item => item.text.trim()).map(item => item.kind === 'error' ? { ...item, text: cleanErrorMessage(item.text) } : item)
      setItems(previous => previous.length === next.length && next.every((item, index) => {
        const before = previous[index]
        return item.key === before.key && item.kind === before.kind && item.text === before.text && item.status === before.status
          && item.live === before.live && item.exitCode === before.exitCode && item.input === before.input && item.output === before.output && item.diff === before.diff
      }) ? previous : next)
    }
    const poll = async () => {
      try {
        let mapping: MappingAttempt | undefined
        if (run.attemptId) {
          const response = await fetch(`${archdApi()}/api/mapping-attempts/${encodeURIComponent(run.attemptId)}?workspace=${encodeURIComponent(run.workspaceId)}`)
          if (!response.ok) throw new Error(await response.text())
          mapping = await response.json() as MappingAttempt
          if (!active) return
          setAttempt(mapping)
          setStartTime(mapping.startedAt)
        }
        const mappingState = mapping?.state === 'submitted' ? (mapping.endedAt ? 'done' : 'finishing')
          : mapping?.state === 'cancelled' ? (mapping.endedAt ? 'stopped' : 'stopping') : undefined
        if (mappingState) setState(mappingState)
        if (run.kind === 'chat') {
          const conversationId = run.conversationId || (await window.ambio.chatConversations(run.workspaceId, run.attemptId)).find(item => item.mappingAttemptId === run.attemptId)?.id
          if (!active) return
          if (!conversationId) { setDetail('Recovering the interrupted mapping launch.'); return }
          const snapshot = await window.ambio.chatSnapshot(conversationId)
          if (!active) return
          setRootPath(snapshot.conversation.rootPath)
          const parts = snapshot.messages.filter(message => message.role === 'assistant').flatMap(message => message.parts)
          show(chatWorkItems(parts.slice(-LOG_ITEMS)))
          if (!mapping) setStartTime(snapshot.conversation.createdAt)
          const status = snapshot.conversation.state
          if (!mappingState) setState(status === 'interrupted' ? 'stopped' : status === 'idle' ? 'done' : status)
          finished = mappingState ? !!mapping?.endedAt : !['working', 'waiting'].includes(status)
          setDetail(snapshot.conversation.error ?? (snapshot.questions.length ? 'The agent has a question. Open the canvas and answer it in the agent panel.' : ''))
        } else {
          const runs = await window.ambio.listDeliveryRuns(run.workspaceId)
          const latest = runs.filter(item => item.messageId === run.messageId).sort((a, b) => b.startedAt - a.startedAt)[0]
          if (!active || !latest) return
          if (runKey !== latest.key) { runKey = latest.key; after = 0 }
          const events = await window.ambio.listDeliveryEvents(run.workspaceId, latest.key, after)
          if (!active) return
          setRootPath(latest.rootPath)
          if (!mapping) setStartTime(latest.startedAt)
          after += Math.max(0, events.length - LOG_ITEMS)
          show(deliveryWorkItems(events.slice(-LOG_ITEMS), after))
          setLastAt(events.reduce((latest, event) => Math.max(latest, event.at), latest.startedAt))
          const running = ['running', 'starting', 'stopping'].includes(latest.state)
          const paused = !mappingState && latest.state === 'running' && latest.mappingPaused
          setPausedRunKey(paused ? latest.key : undefined)
          if (!mappingState) setState(paused ? 'paused' : running ? 'working' : latest.state === 'completed' ? 'done' : latest.state === 'stopped' ? 'stopped' : 'failed')
          setDetail(paused || !running && latest.state !== 'completed' ? latest.detail : '')
          finished = mapping ? !!mapping.endedAt : !running
        }
      } catch (failure) {
        if (active) setDetail(failure instanceof Error ? failure.message : String(failure))
      }
    }
    const runPoll = async () => {
      if (!active || finished) return
      if (polling) { repoll = true; return }
      polling = true
      clearTimeout(timer)
      try {
        await poll()
      } finally {
        polling = false
        if (active && !finished) {
          if (repoll) { repoll = false; void runPoll() }
          else timer = setTimeout(() => { void runPoll() }, 1500)
        }
      }
    }
    const unlisten = run.kind === 'run' && run.hostId === 'codex'
      ? window.ambio.onDeliveryUpdated?.(update => {
          if (update.workspaceId === run.workspaceId && (!runKey || update.key === runKey)) void runPoll()
        })
      : undefined
    void runPoll()
    return () => { active = false; clearTimeout(timer); unlisten?.() }
  }, [run])

  const filesCount = useMemo(() => {
    const fileSet = new Set<string>()
    for (const item of items) {
      if (item.kind === 'tool') {
        const info = toolRow(item.text, rootPath)
        if (info.badge === 'Read' && info.target) fileSet.add(info.target)
      }
    }
    return fileSet.size
  }, [items, rootPath])

  const issue = useMemo(() => mappingIssue(items), [items])

  const isCurrentDraft = Boolean(drafts.newest && drafts.newest.updatedAt >= startTime)
  const systemsCount = attempt ? (attempt.systemCount ?? 0) : (isCurrentDraft ? (drafts.newest?.systemCount ?? 0) : 0)

  const label = run.kind === 'chat' ? 'Ambio chat' : run.label
  const progress = state === 'stopping' ? 'Stopping the mapping session'
    : state === 'finishing' ? 'Map submitted. Closing the agent session.'
      : state === 'waiting' ? 'Waiting for you'
        : state === 'paused' ? 'Mapping paused before submission'
          : state === 'done' ? 'Mapping session finished'
          : state === 'stopped' ? 'Mapping stopped'
            : state === 'failed' ? 'Mapping did not finish' : ''
  const counts = [
    systemsCount > 0 ? `${systemsCount} ${systemsCount === 1 ? 'system' : 'systems'} drawn` : 'No systems drawn yet',
    filesCount > 0 ? `${filesCount} ${filesCount === 1 ? 'file' : 'files'} inspected` : null,
  ].filter(Boolean).join(', ')
  const canStop = ['working', 'waiting', 'paused', 'finishing', 'stopping'].includes(state)
  const stopped = state === 'failed' || state === 'stopped'
  const explanation = state === 'paused' ? [issue, 'Continue mapping uses the same session and keeps its draft.'].filter(Boolean).join(' ')
    : stopped ? `${issue || detail || 'The agent exited before submitting the map.'} Starting over creates a new session and draft.` : detail
  const runAction = async (name: NonNullable<typeof action>, work: () => Promise<void>) => {
    setAction(name)
    setActionError('')
    try { await work() }
    catch (error) { setActionError(error instanceof Error ? error.message : String(error)) }
    finally { setAction(undefined) }
  }
  const final = items.at(-1)
  const answer = state === 'done' && final?.kind === 'text' && !final.live ? { text: final.text } : undefined
  const chooseAgain = () => {
    rememberMappingRun(null, run.workspaceId)
    onDismiss()
  }

  return (
    <section className="ambio-map-activity" aria-label="Mapping activity" data-state={state}>
      <div
        ref={log}
        className="ambio-agent-transcript ambio-inbox__history ambio-map-activity__feed"
        tabIndex={0}
        role="region"
        aria-label="Mapping transcript"
        onScroll={event => {
          const el = event.currentTarget
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        }}
      >
        <AgentTurnCard agent={label} clientId={run.kind === 'chat' ? 'ambio-chat' : run.hostId} working={state === 'working'} startedAt={startTime}
          lastAt={attempt?.submittedAt ?? (state === 'done' ? attempt?.endedAt : undefined) ?? lastAt}
          items={items} rootPath={rootPath} answer={answer} mapLinks={false} />
      </div>
      <footer className="ambio-map-activity__footer">
        <div className="ambio-map-activity__progress">
          {progress && <strong role="status">{progress}</strong>}
          <small>{counts}</small>
        </div>
        <div className="ambio-map-activity__controls">
          {canStop ? (
            <>
              {state === 'paused' && pausedRunKey && <button type="button" className="ambio-connect__primary" disabled={!!action} onClick={() => {
                void runAction('continue', async () => {
                  await window.ambio.continueMapping(run.workspaceId, pausedRunKey)
                  setState(previous => previous === 'paused' ? 'working' : previous)
                  setDetail('')
                })
              }}>{action === 'continue' ? 'Continuing…' : 'Continue mapping'}</button>}
              <button type="button" className="ambio-connect__secondary" disabled={!!action || state === 'stopping'} onClick={() => { void runAction('stop', () => stopMappingRun(run)) }}>Stop</button>
            </>
          ) : (
            <>
              {stopped && onRetry && (
                <button type="button" className="ambio-connect__primary" disabled={!!action} onClick={() => { void runAction('restart', onRetry) }}>{action === 'restart' ? 'Starting…' : `Start over with ${label}`}</button>
              )}
              <button type="button" className="ambio-connect__secondary" disabled={!!action} onClick={chooseAgain}>Choose again</button>
              {state === 'failed' && !run.attemptId && systemsCount > 0 && (
                <button type="button" className="ambio-choose__quiet" onClick={drafts.discard}>
                  Discard partial map ({systemsCount} {systemsCount === 1 ? 'system' : 'systems'})
                </button>
              )}
            </>
          )}
        </div>
      </footer>
      {explanation && state !== 'done' && <p className="ambio-map-activity__detail" role={stopped ? 'alert' : 'status'}>{cleanErrorMessage(explanation)}</p>}
      {actionError && <p className="ambio-inbox__error" role="alert">{actionError}</p>}
      {drafts.discardDialog}
    </section>
  )
}
