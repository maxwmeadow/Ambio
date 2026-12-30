import { questionAnswers, type PinnedQuestion } from '../../shared/agentQuestions'
import { openQuestionTag, useAgentQuestionStore } from '../store/agentQuestionStore'
import { AnswerRecord, PendingAnswer, PinnedQuestionCard } from './PinnedQuestion'
import { isDocumentationFile } from '../../shared/fileKinds'
import { openFileCode } from '../canvas/openFileCode'
import { useShowOnMap } from '../canvas/useShowOnMap'
import { canvasScene } from '../canvas/scene/canonicalScene'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useReactFlow, useStoreApi } from '@xyflow/react'
import { useShallow } from 'zustand/react/shallow'
import { useGraphStore } from '../store/graphStore'
import { ConversationFind, type ConversationMatch } from './ConversationFind'
import { useSheetStore, loadedTurns, loadEarlierInbox, refreshInbox, showInboxThreads, cancelInboxMessage, deleteInboxConversation, type CanvasMessage } from '../store/sheetStore'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { carriesClash, clashBranch } from '../../shared/mapClash'
import { liveConflicts } from './branchMapModel'
import { useBranchMapStore } from '../store/branchMapStore'
import { canvasReference, referenceLines, referenceTarget, messageReferences, inboxStatus, turnLabel, conversations, listedConversations, requestText, turnRequest, forkedNote, forkTranscript } from './inboxModel'
import { SheetComparison } from './SheetComparison'
import { InboxIcon } from './InboxIcon'
import { SidebarResizeHandle, type SidebarResize } from './SidebarResizeHandle'
import { InboxSheetPicker } from './InboxSheetPicker'
import { AgentMessageContent } from './AgentMessageContent'
import { agentTurnDetails } from './AgentTurnDetails'
import { AgentDeliveryDestination, DeliveryReadiness, deliveryAction, runWorking, useAgentDelivery, useAgentToolSetup } from './AgentDelivery'
import { AgentRunTurn, FileStepFocusContext, FinishedTasksContext } from './AgentTurn'
import { buildTurnRetryPlan } from './agentTurnRetry'
import { MessageTools } from './MessageTools'
import type { AgentFileStep } from '../../shared/agentFileActivity'
import { ambioRunWindows, outsideActivity, turnActions } from './outsideAgentActivity'
import { OutsideAgents, OutsideAgentTurn } from './OutsideAgents'
import { useCheckoutStore } from '../store/checkoutStore'
import { useMemoryStore } from '../store/memoryStore'
import { focusedCheckout } from './checkoutModel'
import { CHAT_DELIVERY, agentName } from '../../shared/agentDelivery'
import { chatProviderUsable, deliveryReadiness, type DeliveryReadinessResult } from '../../shared/agentReadiness'
import { useAgentSignIns } from '../store/agentSignIns'
import { useAgentVersions } from '../store/agentVersions'
import { isTaskWake, taskEndNote, taskRunning } from '../../shared/backgroundTasks'
import { AgentTodosButton } from './AgentTodos'
import { RunningNowButton, type RunningDelegation } from './RunningNow'
import { chatTodoTurns, currentTodos } from '../../shared/agentTodos'
import { ContextGauge } from './ContextGauge'
import { AMBIO_CHAT_CLIENT, canTakeOver, childThreads, isTeamChoice, delegationIn, delegationOf, isTeamWake, teamClientIds, sessionIn, sessionLedBy, taskPending, teamIdOf, teamLead, type TeamSession, type TeamTask } from '../../shared/agentTeams'
import { useTeamClients, useTeamSessions, useTeams } from './AgentTeams'
import { DelegationLine, DelegationNotes } from './TeamView'
import { chatModelOptions } from '../../shared/agentChat'
import { useAgentModel } from './AgentModelMenu'
import { rememberedAccess, useAgentAccess } from './AgentAccess'
import { useAgentAskStore, type AgentAsk } from '../store/agentAskStore'
import { decideAgentPermission, refreshAgentPermissions, useAgentPermissionStore, type AgentPermissionRequest, type AgentQuestion } from '../store/agentPermissionStore'
import { WorkOrderCodeChecks } from './WorkOrderCodeChecks'
import { ChatTranscript, chatThreadId, useAgentChat } from './AgentChatPanel'
import { openAgentSettings, openModelServices, openTeamSettings } from '../modelServiceNavigation'
import { rememberChatConnection, rememberedChatConnection } from '../projectLocalState'
import { conversationKey, useConversationPreferences } from '../store/conversationPreferences'
import { useConversationTitles } from '../store/conversationTitles'
import { ConversationClientIcon, conversationClients } from './ConversationClientIcon'
import { attachesPaste, attachmentOf, attachmentReference, imageDeliveryHint, type Attachment } from '../../shared/attachments'
import { AttachmentThumbnail, ImageLightbox } from './AttachmentImage'
import { UsagePanel } from './UsagePanel'
import { AMBIO_COMMANDS, commandCall, commandConnection, commandInput, commandToken, matchCommands, nativeMaintenance, placeCommand, typedCommand, withoutCommand, type AgentCommand, type AmbioCommandName } from '../../shared/agentCommands'
import { emitCommand } from '../app/commands'
import { readAgentQueue, type ChatTurnDraft, type DeliveryTurnDraft, type QueuedAgentMessage } from './agentMessageQueue'
import { useAgentSessionStore } from '../store/agentSessionStore'
import type { SessionInput } from './sessionListModel'
import { fileEntries, useFileMenu } from './fileMenu'
import { attachToMessage, carriesFile, draggedFile } from './messageFiles'
import { AgentLetter, rowId, TurnNotice, useSessionLinks } from './SessionLinks'
import { nowDoing } from '../../shared/agentActivity'
import { resetWords } from '../../shared/agentFailure'
import { delegationMark, delegationOrder, delegationsByTurn } from '../../shared/teamTasks'
import { deliveryWorkItems, nextTurn, tasksReturned, type WorkItem } from '../../shared/turnPresentation'
import { turnNotice } from '../../shared/agentSessions'
import { useComposerDictation } from './useComposerDictation'
import { dictatedDraft } from '../../shared/dictation'
import { characters, MESSAGE_LIMIT } from '../../shared/messageLimits'
import { DictationWaveform } from './DictationWaveform'
import { TUTORIAL_QUESTION } from '../../shared/tutorial'
import { useTutorialChat } from './useTutorialChat'
import '../styles/inbox.css'

interface ConversationEntry {
  id: string; title: string; lastAt: number
  chat?: boolean; replyAt: number
  /** The agent is working on it, or waiting to start. */
  active: boolean; unread?: boolean
}

/** One thing that goes with a message. A file from outside the map has a right-click menu. */
function FileChip({ kind, label, path, open, editable, children }: { kind?: string; label: string; path?: string; open: () => void; editable: boolean; children: ReactNode }) {
  const { onContextMenu, menu } = useFileMenu(label, () => fileEntries(path!, { open, ...(editable ? { attached: false } : {}) }))
  return <span className="ambio-inbox__chip" data-kind={kind} onContextMenu={path ? onContextMenu : undefined}>{children}{menu}</span>
}

const NO_TITLES: Record<string, string> = {}
/** A conversation's thread, as teams, runs and the daemon know it. */
const threadOf = (entry: Pick<ConversationEntry, 'id' | 'chat'>) => entry.chat ? chatThreadId(entry.id) : entry.id
const sendError = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function SendToAgentDialog({ isOpen, visible, onClose, onManageConnections, resize, tutorial = false }: {
  isOpen: boolean; visible: boolean; onClose: () => void; onManageConnections?: () => void; resize: SidebarResize; tutorial?: boolean
}) {
  // Not the files, systems or infra themselves: they change on every save an
  // agent makes, and the whole conversation would render again each time.
  // What the panel shows from them is read below by selection; the rest is
  // read when it is needed.
  const graph = useGraphStore(useShallow(s => ({ workspaceId: s.currentProject?.id ?? '', rootPath: s.currentProject?.rootPath ?? '', name: s.currentProject?.name })))
  const caseFile = useGraphStore(s => s.caseFile)
  const caseDraftKey = `ambio:inbox-draft:${graph.workspaceId}:investigation`
  const [caseTarget, setCaseTarget] = useState<{ id: string; name: string } | null>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(caseDraftKey) ?? 'null')
      if (saved && typeof saved === 'object' && 'id' in saved && typeof saved.id === 'string' && 'name' in saved && typeof saved.name === 'string') return {id:saved.id,name:saved.name}
    } catch { /* an unavailable draft store does not block chat */ }
    return null
  })
  useEffect(() => {
    try { if (caseTarget) localStorage.setItem(caseDraftKey, JSON.stringify(caseTarget)); else localStorage.removeItem(caseDraftKey) } catch { /* the in-memory draft remains usable */ }
  }, [caseDraftKey, caseTarget])
  const [sendingCase, setSendingCase] = useState(false)
  const caseAvailable = !!caseTarget && caseFile?.id === caseTarget.id && caseFile.status === 'live'
  const sheet = useSheetStore(useShallow(s => ({ sheets: s.sheets, activeSheetId: s.activeSheetId, layers: s.layersById, selected: s.selectedCanvasIds, messages: s.messages, error: s.inboxError, conversations: s.inboxConversations, send: s.sendToAgent })))
  // The map selection as references, one per selected id ('' for one that is
  // not a file, system or infra): strings, so a save elsewhere changes nothing.
  const selectedReferences = useGraphStore(useShallow(s => sheet.selected.map(id => {
    const file = s.files.find(item => item.id === id)
    if (file) return canvasReference('file', file.id, file.relPath)
    const system = s.systems.find(item => item.id === id)
    if (system) return canvasReference('system', system.id, system.name)
    const infra = s.infraNodes.find(item => item.id === id)
    return infra ? canvasReference('infra', infra.id, infra.name) : ''
  })))
  const requestedConversation = useConversationPreferences(s => s.requested)
  const preferences = useConversationPreferences(s => s.items)
  const updatePreference = useConversationPreferences(s => s.update)
  // What agents named their conversations; the person's own names win over these.
  const agentTitles = useConversationTitles(s => s.workspaceId === graph.workspaceId ? s.titles : NO_TITLES)
  useEffect(() => { if (graph.workspaceId) void useConversationTitles.getState().load(graph.workspaceId) }, [graph.workspaceId])
  const draftKey = `ambio:inbox-draft:${graph.workspaceId}`
  const pendingKey = `${draftKey}:pending`
  const queueKey = `ambio:agent-queue:${graph.workspaceId}`
  const [queue, setQueue] = useState(() => readAgentQueue(queueKey))
  const queueRef = useRef(queue)
  const queueLock = useRef('')
  const [dispatching, setDispatching] = useState('')
  const [editingQueued, setEditingQueued] = useState<string | null>(null)
  const [launching, setLaunching] = useState<{ message: CanvasMessage; hostId: string } | null>(null)
  const [stopping, setStopping] = useState(false)
  const delivery = useAgentDelivery(graph.workspaceId, isOpen || queue.some(item => item.kind === 'delivery'), graph.rootPath, !tutorial)
  // Team conversations (AGENT_TEAMS_PLAN §8): a task's conversation is listed under its lead's.
  const teamSessions = useTeamSessions(tutorial ? undefined : graph.workspaceId)
  const teamChildren = useMemo(() => childThreads(teamSessions), [teamSessions])
  const [connectionId, setConnectionId] = useState(() => rememberedChatConnection(graph.workspaceId))
  const selectConnection = (id: string) => {
    setConnectionId(id)
    rememberChatConnection(graph.workspaceId, id)
  }
  // Questions from started agents; a project that opens mid-question still shows it.
  const permissions = useAgentPermissionStore(state => state.requests)
  const pinnedQuestions = useAgentQuestionStore(state => state.questions)
  const startedBy = useSessionLinks(tutorial ? undefined : graph.workspaceId)
  useEffect(() => { void refreshAgentPermissions(graph.workspaceId) }, [graph.workspaceId, isOpen])
  // A worktree of its own needs a repository with a commit to start from.
  const canWorktree = useCheckoutStore(state => {
    const head = focusedCheckout(state.snapshot)?.headState
    return head === 'commit' || head === 'detached'
  })
  const [note, setNote] = useState(() => { try { return localStorage.getItem(draftKey) ?? '' } catch { return '' } })
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  // The conversation on screen: undefined follows the most recent one, null is
  // a new conversation that has no turn yet.
  const [threadId, setThreadId] = useState<string | null | undefined>(undefined)
  /** A team chosen for an open conversation, until its next message hands the conversation over. */
  const [handover, setHandover] = useState<{ threadId: string; to: string } | null>(null)
  // Fork from here: the new conversation's first message carries the old one, up to that reply.
  const [fork, setFork] = useState<{ title: string; transcript: string } | null>(null)
  const [fileStep, setFileStep] = useState<AgentFileStep | null>(null)
  // The match a search opened the conversation at.
  const [find, setFind] = useState<ConversationMatch & { threadId: string } | null>(null)
  useEffect(() => {
    if (isOpen && requestedConversation?.workspaceId === graph.workspaceId) {
      if (requestedConversation.threadId === null) {
        useConversationPreferences.setState({ requested: null })
        if (tutorial || locked) return
        setCaseTarget(null); setThreadId(null); setError(null)
        requestAnimationFrame(() => textarea.current?.focus())
        return
      }
      setCaseTarget(null); setThreadId(requestedConversation.threadId); setFileStep(requestedConversation.step ? { ...requestedConversation.step } : null)
      const { match, threadId: opened } = requestedConversation
      setFind(match ? { ...match, threadId: opened } : null)
      if (requestedConversation.step || match) nearBottom.current = false
      const { file, ticket } = requestedConversation
      if (file) useSourcePreviewStore.getState().open({
        workspaceId: graph.workspaceId, fileId: file.fileId, name: file.relPath,
        lineStart: file.lineStart ?? 1, ...(file.lineEnd ? { lineEnd: file.lineEnd } : {}), wholeFile: !file.lineStart,
      })
      if (ticket) window.ambio?.confirmConversation(ticket)
      useConversationPreferences.setState({ requested: null })
    }
  }, [isOpen, graph.workspaceId, requestedConversation])
  // Every turn is just the request; /plan asks for a plan first, for the next message only (DECISIONS 2026-11-23).
  const [planNext, setPlanNext] = useState(false)
  const [worktreeNext, setWorktreeNext] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  // The / menu: the highlighted row, and whether Escape put it away for this command.
  const [commandIndex, setCommandIndex] = useState(0)
  const [commandsDismissed, setCommandsDismissed] = useState(false)
  /** Where the caret is in the message, which is where a command is being typed. */
  const [caret, setCaret] = useState({ at: 0, typing: false })
  const placeCaret = useRef<number | null>(null)
  // /usage (the chosen agent) or /usage-all (every agent): plan limits.
  const [usageOpen, setUsageOpen] = useState<'current' | 'all' | null>(null)
  // The chosen agent's own commands (electron/agentCommands.ts).
  const [commandCatalog, setCommandCatalog] = useState<{ key: string; commands: AgentCommand[]; state: 'loading' | 'ready' | 'failed' }>()
  const [commandRefresh, refreshCommands] = useState(0)
  const lastCommandRefresh = useRef(0)
  // Files being dragged over the message box.
  const [dropping, setDropping] = useState(false)
  // An attached image shown large.
  const [viewing, setViewing] = useState<{ images: Array<{ path: string; label: string }>; start: number } | null>(null)
  const [unseen, setUnseen] = useState(false)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [excluded, setExcluded] = useState<string[]>([])
  // Files Ambio re-checks against the map after the reply (make the code match).
  const [codeFitFileIds, setCodeFitFileIds] = useState<string[]>([])
  // Files and lines of code attached from the editor (Ask agent), kept with the draft.
  const [attachedCode, setAttachedCodeState] = useState<string[]>(() => {
    try { const saved = JSON.parse(localStorage.getItem(`${draftKey}:code`) ?? '[]'); return Array.isArray(saved) ? saved.filter(ref => typeof ref === 'string') : [] } catch { return [] }
  })
  const setAttachedCode = (update: (current: string[]) => string[]) => setAttachedCodeState(current => {
    const next = update(current)
    try { localStorage.setItem(`${draftKey}:code`, JSON.stringify(next)) } catch { /* in-memory attachment still works */ }
    return next
  })
  const textarea = useRef<HTMLTextAreaElement>(null)
  const history = useRef<HTMLDivElement>(null)
  const attachmentArea = useRef<HTMLDivElement>(null)
  const commandsArea = useRef<HTMLDivElement>(null)
  const nearBottom = useRef(true)
  const olderAnchor = useRef<{ height: number; top: number } | null>(null)
  const [attachedSheetId, setAttachedSheetId] = useState<string | null>(() => { try { const saved = JSON.parse(localStorage.getItem(`${draftKey}:sheet`) ?? 'null'); return typeof saved === 'string' ? saved : null } catch { return null } })
  const attachmentChosen = useRef((() => { try { return localStorage.getItem(`${draftKey}:sheet`) !== null } catch { return false } })())
  const sendLock = useRef(false)
  const retry = useRef<DeliveryTurnDraft>(undefined)
  const restored = useRef(false)
  if (!restored.current) {
    restored.current = true
    try {
      const saved = JSON.parse(localStorage.getItem(pendingKey) ?? 'null')
      if (saved && typeof saved.id === 'string' && typeof saved.note === 'string' && Array.isArray(saved.selection)) retry.current = saved
    } catch { /* no pending send */ }
  }
  const { getNode } = useReactFlow()
  const flowStore = useStoreApi()
  const showOnMap = useShowOnMap(false, { duration: 300, maxZoom: 1.2, padding: .5 })
  // What agents did through Ambio's tools. An agent Ambio runs shows it in its
  // own turn; the record fills in turns and work that no Ambio run shows.
  const agentActions = useGraphStore(s => s.agentActions)
  const workSessions = useGraphStore(s => s.activeWorkSessions)
  useEffect(() => { if (isOpen) void useGraphStore.getState().loadAgentActions() }, [isOpen, graph.workspaceId])
  const [clock, setClock] = useState(() => Date.now())
  useEffect(() => {
    if (!isOpen) return
    setClock(Date.now())
    const timer = setInterval(() => setClock(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [isOpen, agentActions])
  const runWindows = useMemo(() => ambioRunWindows(delivery.runs, delivery.events, clock), [delivery.runs, delivery.events, clock])
  const turnSessionIds = useMemo(() => new Set(sheet.messages.flatMap(message => (message.sessions ?? []).map(session => session.id))), [sheet.messages])
  // Outside work from the last two hours, newest first.
  const outside = useMemo(() => outsideActivity(agentActions, runWindows, turnSessionIds)
    .filter(group => clock - group.lastAt < 2 * 60 * 60_000).slice(0, 3), [agentActions, runWindows, turnSessionIds, clock])
  const sessionGoals = useMemo(() => new Map(workSessions.map(session => [session.id, session.goal])), [workSessions])
  // Ambio's own agent is one kind of conversation here; the open one is
  // passed in once the list says which conversations are its.
  const [chatActiveId, setChatActiveId] = useState<string | null>(null)
  const chat = useAgentChat(graph.workspaceId, chatActiveId, !tutorial)
  const tutorialChat = useTutorialChat(tutorial, graph.rootPath)
  const transcript = tutorial ? { ...chat, snapshot: tutorialChat.snapshot, running: tutorialChat.running } : chat
  const locked = sending || sendingCase || stopping || !!retry.current || chat.busy
  const dismissPicker = () => { setPickerOpen(false); textarea.current?.focus() }
  const latest = () => { if (history.current) history.current.scrollTop = history.current.scrollHeight; nearBottom.current = true; setUnseen(false) }

  const attachSheet = (id: string | null) => {
    attachmentChosen.current = true
    setAttachedSheetId(id)
    try { localStorage.setItem(`${draftKey}:sheet`, JSON.stringify(id)) } catch { /* in-memory draft still works */ }
  }
  useEffect(() => {
    const attach = (event: Event) => {
      const detail = (event as CustomEvent<{ sheetId?: string; note?: string; codeFitFileIds?: string[]; investigationId?: string; code?: string[] }>).detail
      if (retry.current || sendLock.current) return
      if (detail?.investigationId) {
        const active = useGraphStore.getState().caseFile
        if (active?.id === detail.investigationId && active.status === 'live') {
          setCaseTarget({ id: active.id, name: active.name }); setError(null); setPickerOpen(false)
          requestAnimationFrame(() => textarea.current?.focus())
        }
      }
      if (detail?.sheetId) attachSheet(detail.sheetId)
      // Code attaches beside the message, as a file or sheet does, never into its text.
      const code = detail?.code
      if (code?.length) {
        setAttachedCode(current => [...new Set([...current, ...code])])
        setExcluded(current => current.filter(ref => !code.includes(ref)))
      }
      // A gesture that needs the code to change arrives with its instruction
      // written (docs/PRODUCT.md §2); a draft already here is kept above it.
      const drafted = detail?.note
      if (drafted) setNote(current => current.includes(drafted) ? current : current.trim() ? `${current.trimEnd()}\n\n${drafted}` : drafted)
      const checks = detail?.codeFitFileIds
      if (checks?.length) setCodeFitFileIds(current => [...new Set([...current, ...checks])])
    }
    window.addEventListener('ambio:open-agent-dispatch', attach)
    return () => window.removeEventListener('ambio:open-agent-dispatch', attach)
  }, [draftKey])
  useEffect(() => {
    if (isOpen && !attachmentChosen.current && !attachedSheetId) {
      const active = useSheetStore.getState().activeSheetId
      if (active) attachSheet(active)
    }
    if (isOpen) { nearBottom.current = true; latest(); textarea.current?.focus({ preventScroll: true }) }
    else setPickerOpen(false)
  }, [isOpen])
  useEffect(() => { setExcluded([]) }, [sheet.selected.join('\0')])
  useEffect(() => { try { localStorage.setItem(draftKey, note) } catch { /* drafting still works */ } }, [draftKey, note])
  useEffect(() => {
    if (!isOpen) return
    void refreshInbox(graph.workspaceId)
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (event.target instanceof Element && event.target.closest('.ambio-terminal')) return
      if (pickerOpen) { setPickerOpen(false); textarea.current?.focus() }
      else onClose()
    }
    const outside = (event: PointerEvent) => {
      if (!attachmentArea.current?.contains(event.target as Node)) setPickerOpen(false)
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('pointerdown', outside)
    return () => { window.removeEventListener('keydown', escape); window.removeEventListener('pointerdown', outside) }
  }, [isOpen, graph.workspaceId, onClose, pickerOpen])
  const optimistic = launching && !sheet.messages.some(message => message.id === launching.message.id) ? launching.message : undefined
  // Setup mapping is not a conversation: its turn and run stay on the mapping
  // screen (Max, 2026-11-29). The daemon marks the turn; a run that is still
  // starting is known by its mapping attempt.
  const mappingTurns = new Set(delivery.runs.filter(run => run.mappingAttemptId).map(run => run.messageId))
  const sent = optimistic ? [...sheet.messages, optimistic] : sheet.messages
  const allThreads = conversations(sent.filter(message => !message.mapping && !mappingTurns.has(message.id)))
  // A built-in conversation's builds share its thread; they are shown inside it.
  const threads = allThreads.filter(thread => !thread.id.startsWith('chat:'))
  // Which conversations there are, and since when, is the daemon's to say: the
  // messages read here are only the newest ones and the open conversation's.
  const listed = listedConversations(sheet.conversations.filter(item => !(item.turns === 1 && mappingTurns.has(item.lastId))), allThreads)
  const everyEntry: ConversationEntry[] = [
    ...listed.filter(item => !item.id.startsWith('chat:')).map(item => ({ id: item.id, title: agentTitles[item.id] || item.title, lastAt: item.lastAt, replyAt: item.replyAt, active: item.stage === 'working' || item.stage === 'waiting' })),
    ...chat.conversations.filter(conversation => !conversation.mappingAttemptId).map(conversation => {
      const builds = listed.find(item => item.id === chatThreadId(conversation.id))
      return { id: conversation.id, title: requestText(conversation.title), lastAt: Math.max(conversation.updatedAt, builds?.lastAt ?? 0), replyAt: conversation.state === 'idle' && conversation.title !== 'New conversation' ? conversation.updatedAt : 0, active: ['working', 'waiting'].includes(conversation.state), chat: true }
    }),
  ].map(entry => {
    const preference = preferences[conversationKey(graph.workspaceId, entry.id)]
    const task = delegationIn(teamSessions, threadOf(entry))?.task
    return { ...entry, title: preference?.title || task?.title || entry.title, unread: entry.replyAt > (preference?.readAt ?? 0) }
  }).sort((a, b) => b.lastAt - a.lastAt)
  // A team's delegations are not sessions of their own: each is listed under its lead.
  const entries = everyEntry.filter(entry => !teamChildren.has(threadOf(entry)))
  // An unconfirmed send stays in the conversation it was written in.
  const currentThreadId = tutorial ? null : retry.current?.threadId ?? (threadId === undefined ? entries[0]?.id ?? null : threadId)
  // Opening another conversation leaves the fork behind.
  useEffect(() => { if (currentThreadId !== null) setFork(null) }, [currentThreadId])
  // Memory says which instruction files the conversation on screen was given.
  useEffect(() => {
    useMemoryStore.getState().setConversation(currentThreadId)
    return () => useMemoryStore.getState().setConversation(null)
  }, [currentThreadId])
  const forkNote = (text: string) => fork && currentThreadId === null ? forkedNote(fork.transcript, text) : text
  // From a reply: everything up to it. From the person's own message: everything before it, with that message back in the box to change.
  const forkAt = (index: number, fromMessage = false) => startFork(forkTranscript(shown.slice(0, fromMessage ? index : index + 1).map(message => ({
    you: turnRequest(message).text,
    agent: delivery.hosts.find(host => host.id === message.reply?.agent)?.label ?? message.reply?.agent,
    reply: message.reply?.body,
  }))), fromMessage ? turnRequest(shown[index]).text : undefined)
  const startFork = (transcript: string, draft?: string) => {
    setFork(transcript ? { title: entries.find(entry => entry.id === currentThreadId)?.title ?? 'the conversation', transcript } : null)
    setCaseTarget(null); setThreadId(null); setError(null)
    if (draft !== undefined) setNote(draft)
    requestAnimationFrame(() => textarea.current?.focus())
  }
  // The Sessions list shows every conversation, panel open or folded away:
  // who works, on which checkout, and what waits for the person.
  const asksOf = (id: string) => pinnedQuestions.filter(question => question.state === 'open' && question.threadId === id).length
  const ownSessions: SessionInput[] = entries.map(entry => {
    if (entry.chat) {
      const conversation = chat.conversations.find(item => item.id === entry.id)
      const cards = permissions.filter(request => request.conversationId === chatThreadId(entry.id))
      return {
        id: entry.id, title: entry.title, agent: 'ambio-chat', startedAt: conversation?.createdAt ?? entry.lastAt, lastAt: entry.lastAt,
        settling: chat.settling.has(entry.id), working: conversation?.state === 'working', failed: conversation?.state === 'failed', unread: !!entry.unread,
        needs: (conversation?.state === 'waiting' ? 1 : 0) + cards.length, questions: asksOf(chatThreadId(entry.id)), rootPath: conversation?.rootPath,
        asking: cards[0]?.title, parentId: startedBy.get(entry.id)?.parentId,
      }
    }
    const thread = threads.find(item => item.id === entry.id), item = listed.find(item => item.id === entry.id)
    const turnIds = new Set(thread?.turns.map(turn => turn.id) ?? [])
    const run = delivery.runs.filter(item => (item.threadId ?? item.messageId) === entry.id || turnIds.has(item.messageId)).sort((a, b) => b.startedAt - a.startedAt)[0]
    const lastTurn = thread?.turns.at(-1)
    const cards = permissions.filter(request => request.conversationId ? request.conversationId === entry.id : request.messageId && turnIds.has(request.messageId))
    const agent = run?.hostId || lastTurn?.reply?.agent || lastTurn?.agent || lastTurn?.sessions?.at(-1)?.agent || item?.agent
    return {
      id: entry.id, title: entry.title,
      agent: agent || startedBy.get(entry.id)?.client || 'agent', starting: entry.active && !agent,
      startedAt: item?.startedAt ?? entry.lastAt, lastAt: Math.max(entry.lastAt, entry.replyAt),
      working: run ? runWorking(run) : entry.active, failed: !!run && !runWorking(run) && entry.active && (run.state === 'failed' || run.state === 'launch-failed'),
      unread: !!entry.unread, needs: cards.length, questions: asksOf(entry.id),
      rootPath: run?.rootPath, settling: carriesClash(lastTurn?.selection),
      asking: cards[0]?.title, parentId: startedBy.get(entry.id)?.parentId,
    }
  })
  // What a delegation's agent waits on the person for.
  const requestsIn = (thread: string) => {
    const turns = new Set(delivery.runs.filter(run => run.threadId === thread).map(run => run.messageId))
    return permissions.filter(request => request.conversationId ? request.conversationId === thread : request.messageId && turns.has(request.messageId))
  }
  const delegation = (session: TeamSession, task: TeamTask) => {
    const thread = task.attempts.findLast(attempt => attempt.threadId)?.threadId
    const asks = thread ? requestsIn(thread).length + (chat.conversations.some(item => chatThreadId(item.id) === thread && item.state === 'waiting') ? 1 : 0) : 0
    const { conversationId, ...known } = delegationOf(task, asks)
    return {
      ...known, client: known.client ?? session.team.roles.find(role => role.id === task.role)?.candidates[0]?.client,
      // The name the person gave its conversation, else the lead's.
      ...(conversationId ? { rowId: rowId(conversationId), title: everyEntry.find(entry => entry.id === rowId(conversationId))?.title ?? known.title } : {}),
    }
  }
  // A lead speaks for its team: it works while any task works, and asks what
  // its agents ask.
  const sessionInputs: SessionInput[] = ownSessions.map((input, index) => {
    const led = sessionIn(teamSessions, threadOf(entries[index]))
    if (!led?.tasks.length) return input
    const team = led.tasks.map(task => delegation(led, task))
    return { ...input, working: input.working || team.some(task => delegationMark(task) === 'working'), needs: input.needs + team.reduce((sum, task) => sum + (task.waiting ?? 0), 0), team }
  })
  useEffect(() => { useAgentSessionStore.getState().publish(graph.workspaceId, sessionInputs, currentThreadId, isOpen, tutorial || locked) })
  // Whose each waiting request is, so it is asked on that agent's cursor.
  const titleOf = (id: string) => everyEntry.find(entry => entry.id === id)?.title
  const asks: AgentAsk[] = [
    ...permissions.map(request => {
      const run = delivery.runs.find(item => request.conversationId ? item.threadId === request.conversationId : item.messageId === request.messageId)
      const thread = request.conversationId ?? run?.threadId ?? request.messageId
      if (!thread) return { id: request.id, workspaceId: request.workspaceId, agent: request.hostId, request }
      const id = rowId(thread)
      return { id: request.id, workspaceId: request.workspaceId, agent: request.hostId, rowId: id, conversation: titleOf(id), request,
        rootPath: run?.rootPath ?? chat.conversations.find(item => item.id === id)?.rootPath }
    }),
    ...chat.conversations.filter(item => item.state === 'waiting').map(item => ({ id: `chat-waiting:${item.id}`, workspaceId: graph.workspaceId, agent: 'ambio-chat',
      rowId: item.id, conversation: titleOf(item.id) ?? item.title, rootPath: item.rootPath })),
  ]
  useEffect(() => { useAgentAskStore.getState().publish(asks) })
  useEffect(() => () => useAgentAskStore.getState().publish([]), [])
  const deleteConversation = async (id: string) => {
    const entry = entries.find(item => item.id === id)
    if (!entry || entry.active || queueRef.current.some(item => item.threadId === id && item.id === queueLock.current)) throw new Error('Stop this conversation before deleting it.')
    // Pin the current selection before the deletion broadcast changes the
    // list. Otherwise the default “latest” can briefly open the next chat
    // and mark its reply read while this request is still finishing.
    setThreadId(currentThreadId)
    setSending(true)
    try {
      // Its agent can still be running something in the background.
      for (const run of delivery.runs) if (!entry.chat && run.threadId === id) {
        for (const task of run.tasks ?? []) if (taskRunning(task)) await window.ambio.stopBackgroundTask(graph.workspaceId, run.key, task.id)
      }
      if (entry.chat) {
        const saved = await window.ambio.cachedChat(id)
        if (['working', 'waiting'].includes(saved.conversation.state)) throw new Error('Stop this conversation before deleting it.')
        // A stopped or failed native Build may leave its addressed turn
        // waiting. Withdraw it before deleting the conversation.
        const builds = allThreads.find(thread => thread.id === chatThreadId(id))
        for (const turn of builds?.turns ?? []) if (turn.status === 'queued' || turn.status === 'delivered') await cancelInboxMessage(graph.workspaceId, turn.id)
      }
      await deleteInboxConversation(graph.workspaceId, entry.chat ? chatThreadId(id) : id)
      if (entry.chat) await chat.remove(id)
      changeQueue(items => items.filter(item => item.threadId !== id))
      useConversationPreferences.getState().forget(graph.workspaceId, id)
      if (currentThreadId === id) { setThreadId(null); setChatActiveId(null) }
    } finally { setSending(false) }
  }
  // Any conversation's turn, a teammate's included, not only the open one's.
  const stopConversation = async (id: string) => {
    try {
      if (chat.conversations.some(item => item.id === id)) { await chat.stop(id); return }
      const run = delivery.runs.filter(item => (item.threadId ?? item.messageId) === id && runWorking(item)).sort((a, b) => b.startedAt - a.startedAt)[0]
      if (run && await delivery.stop(run)) await cancelInboxMessage(graph.workspaceId, run.messageId)
    } catch (error) { setError(sendError(error)) }
  }
  const panelActions = useRef({ deleteConversation, stopConversation })
  panelActions.current = { deleteConversation, stopConversation }
  useEffect(() => {
    const remove = (id: string) => panelActions.current.deleteConversation(id), stop = (id: string) => panelActions.current.stopConversation(id)
    useAgentSessionStore.setState({ remove, stop })
    return () => { if (useAgentSessionStore.getState().remove === remove) useAgentSessionStore.setState({ remove: null, stop: null }) }
  }, [])
  useEffect(() => { setEditingQueued(null) }, [currentThreadId, isOpen])
  const currentEntry = everyEntry.find(entry => entry.id === currentThreadId)
  const readReply = () => { if (currentEntry?.replyAt) updatePreference(graph.workspaceId, currentEntry.id, { readAt: currentEntry.replyAt }) }
  useEffect(() => {
    const read = () => { if (isOpen && document.hasFocus() && nearBottom.current) readReply() }
    read()
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [isOpen, currentThreadId, currentEntry?.replyAt])
  const current = threads.find(thread => thread.id === currentThreadId)
  // One that exists is itself before its messages are read.
  const continuing = !!current || !!currentEntry && !currentEntry.chat
  const chatCurrent = chat.conversations.find(conversation => conversation.id === currentThreadId)
  useEffect(() => { setChatActiveId(chatCurrent?.id ?? null) }, [chatCurrent?.id])
  const shown = current?.turns ?? []
  const leadThread = chatCurrent ? chatThreadId(chatCurrent.id) : currentThreadId
  const taskHere = delegationIn(teamSessions, leadThread)
  // The way back: the session that started this one, or the lead that handed it out.
  const parentId = taskHere ? rowId(taskHere.session.lead.threadId) : currentThreadId ? startedBy.get(currentThreadId)?.parentId : undefined
  const parentEntry = parentId ? entries.find(entry => entry.id === parentId) : undefined
  const ownQuestions = pinnedQuestions.filter(question => question.threadId === leadThread)
  // Answers the conversation already shows, in a turn or as the start of one.
  const heardAnswers = new Set(ownQuestions.length ? [
    ...shown.flatMap(message => [message.note, ...delivery.runs.filter(run => run.messageId === message.id).flatMap(run => (delivery.events[run.key] ?? []).flatMap(event => event.kind === 'sent' ? event.text : []))]),
    ...(chatCurrent && chat.snapshot?.messages || []).flatMap(message => message.parts.flatMap(part => part.kind === 'text' ? part.text : [])),
  ].flatMap(text => questionAnswers(text) ?? []).map(answer => answer.id) : [])
  const showQuestion = ({ about, id }: PinnedQuestion) => {
    if (about?.kind === 'system') showOnMap(about.id)
    else if (about) { emitCommand('view.map'); void useSheetStore.getState().openSheet(graph.workspaceId, about.id) }
    openQuestionTag(id)
  }
  const ledSession = sessionLedBy(teamSessions, leadThread)
  // Its tasks stay in the conversation after one agent takes it back from the team.
  const taskSession = sessionIn(teamSessions, leadThread)
  const openTeamThread = (id: string) => { setCaseTarget(null); setThreadId(id) }
  const latestRun = (messageId: string) => delivery.runs.filter(run => run.messageId === messageId).sort((a, b) => b.startedAt - a.startedAt)[0]
  // Each delegation is one line: in the turn's work where it came back, or, until then, under the turn that handed it out.
  const delegationLine = (session: TeamSession, task: TeamTask) => {
    const shown = delegation(session, task), thread = task.attempts.findLast(attempt => attempt.threadId)?.threadId
    return <DelegationLine key={task.id} task={shown} onOpen={shown.rowId ? () => openTeamThread(shown.rowId!) : undefined}
      problem={!thread && task.state === 'failed' ? task.result?.summary : undefined}
      requests={thread && requestsIn(thread).map(request => <AgentRequestCard key={request.id} request={request} hostLabel={delivery.hosts.find(host => host.id === request.hostId)?.label} />)} />
  }
  const finishedTasks = new Map((taskSession?.tasks ?? []).filter(task => !taskPending(task)).map(task => [task.id, delegationLine(taskSession!, task)]))
  const finishedIds = new Set(finishedTasks.keys())
  const delegationLines = (turns: { at?: number; items?: readonly WorkItem[] }[], earlier = false) => taskSession
    ? delegationsByTurn(taskSession.tasks, turns.map(({ at, items = [] }) => ({ at, returned: new Set([...tasksReturned(items, finishedIds).values()].flat()) })), earlier)
      .map(tasks => tasks.map(task => delegationLine(taskSession, task)))
    : []
  // The panel keeps the messages of the conversation it shows. One opened at a
  // search match or a file step is read whole, since that can be anywhere in it.
  const onScreen = !leadThread ? [] : [
    { id: leadThread, whole: !!chatCurrent || find?.threadId === currentThreadId || fileStep?.threadId === currentThreadId },
  ]
  const onScreenKey = JSON.stringify(onScreen)
  useEffect(() => { if (!tutorial && graph.workspaceId) showInboxThreads(graph.workspaceId, JSON.parse(onScreenKey)) }, [tutorial, graph.workspaceId, onScreenKey])
  useEffect(() => () => showInboxThreads('', []), [])
  const hasEarlier = !tutorial && !chatCurrent && !!currentThreadId
    && (sheet.conversations.find(item => item.id === currentThreadId)?.turns ?? 0) > loadedTurns(sheet.messages, currentThreadId)
  const shownDelegations = delegationLines(shown.map(message => {
    const run = latestRun(message.id)
    return { at: message.createdAt, ...(run && taskSession ? { items: deliveryWorkItems(delivery.events[run.key] ?? [], 0, run.key) } : {}) }
  }), hasEarlier)
  const runningTeam: RunningDelegation[] = !taskSession ? [] : delegationOrder(taskSession.tasks.filter(taskPending).map(task => delegation(taskSession, task))).map(task => {
    const { attempts, waitingUntil } = taskSession.tasks.find(item => item.id === task.id)!
    const until = task.state === 'waiting-reset' ? resetWords(waitingUntil) : undefined
    const run = attempts.at(-1)?.runKey
    return {
      task, now: task.state === 'waiting-reset' ? until ? `out of usage until ${until}` : 'out of usage' : run ? nowDoing(delivery.events[run]) : undefined,
      ...(task.rowId ? { open: () => openTeamThread(task.rowId!) } : {}), stop: () => window.ambio.cancelTeamTask(taskSession.id, task.id),
    }
  })
  // What this conversation's agent runs in the background, and the run it belongs to now.
  const backgroundTasks = chatCurrent || !currentThreadId ? [] : delivery.runs.filter(run => run.threadId === currentThreadId)
    .flatMap(run => (run.tasks ?? []).filter(taskRunning).map(task => ({ run, task })))
  const threadRuns = delivery.runs.filter(run => (run.threadId ?? run.messageId) === currentThreadId).sort((a, b) => b.startedAt - a.startedAt)
  const todosWorking = chatCurrent ? chat.running : runWorking(threadRuns[0])
  const todos = currentTodos(chatCurrent
    ? chatTodoTurns(chat.snapshot?.conversation.id === chatCurrent.id ? chat.snapshot.messages : [], todosWorking)
    : currentThreadId ? threadRuns.filter(run => run.state !== 'launch-failed').map(run => ({ todos: run.todos, working: runWorking(run) })).reverse() : [])
  // The latest reading, from whichever turn gave one; only a turn under way can be compacting.
  const contextRun = threadRuns.find(run => run.context)
  const context = chatCurrent ? chatCurrent.context : contextRun?.context && { ...contextRun.context, compacting: runWorking(contextRun) && contextRun.context.compacting }
  // Reopening a CLI thread uses its last client even when Ambio chat is
  // selected for new conversations.
  let hostId = delivery.hostId
  if (chatCurrent) hostId = CHAT_DELIVERY
  else if (retry.current) hostId = retry.current.hostId ?? ''
  else if (continuing && (hostId === CHAT_DELIVERY || isTeamChoice(hostId))) hostId = threadRuns[0]?.hostId ?? ''
  if (tutorial) hostId = 'tutorial'
  // A team chosen for the open conversation takes it over with the next message,
  // as one agent chosen in a team's conversation takes it back; else it stays with its team.
  else if (!retry.current && handover && handover.threadId === currentThreadId) hostId = handover.to
  else if (!retry.current && ledSession) hostId = `team:${ledSession.team.id}`
  // A delegation's own agent goes on with it.
  else if (!retry.current && taskHere && !chatCurrent) hostId = taskHere.task.attempts.at(-1)?.member.client ?? hostId
  // A team's turns go to its first lead that can run, with that lead's model;
  // the conversation then stays with the team (AGENT_TEAMS_PLAN §8).
  const teams = useTeams(isOpen && !tutorial)
  const teamClients = useTeamClients(!tutorial && isOpen && (teams.length > 0 || teamSessions.length > 0))
  const pickedValue = hostId
  const goesOn = ledSession && isTeamChoice(hostId) && teamIdOf(hostId) === ledSession.team.id ? ledSession : undefined
  const chosenTeam = goesOn ? goesOn.team : isTeamChoice(hostId) ? teams.find(team => team.id === teamIdOf(hostId)) : undefined
  // A team already leading goes on with whoever leads it now, which may be a backup.
  const teamLeader = goesOn ? goesOn.lead.member : chosenTeam && teamLead(chosenTeam, teamClients.usable)
  const leavesTeam = !!ledSession && !retry.current && !isTeamChoice(hostId)
  if (isTeamChoice(hostId)) hostId = !teamLeader ? '' : teamLeader.client === AMBIO_CHAT_CLIENT ? CHAT_DELIVERY : teamLeader.client
  const toChat = hostId === CHAT_DELIVERY
  // The open conversation, for which teams can take it over: a team's task keeps its own agent.
  const openSeat = tutorial || taskHere || chatCurrent?.mappingAttemptId ? undefined : chatCurrent ? { client: AMBIO_CHAT_CLIENT, connection: chatCurrent.providerId } : continuing ? { client: threadRuns[0]?.hostId ?? hostId } : undefined
  // The team leading it stays on offer even once deleted.
  const teamChoices = (ledSession && !teams.some(team => team.id === ledSession.team.id) ? [ledSession.team, ...teams] : teams).map(team => {
    if (team.id === ledSession?.team.id) return { value: `team:${team.id}`, label: ledSession.team.name, clientId: ledSession.lead.member.client, clientIds: teamClientIds(ledSession.team, teamClients.usable), joins: true }
    const lead = teamLead(team, teamClients.usable)
    const joins = !!openSeat && !!lead && canTakeOver(lead, openSeat)
    return { value: `team:${team.id}`, label: team.name, clientId: lead?.client ?? team.lead[0]?.client, clientIds: teamClientIds(team, teamClients.usable), disabled: !lead, joins,
      ...(openSeat && !joins ? { detail: 'Starts a new conversation', startsNew: true } : {}) }
  }).filter(team => !taskHere && (!chatCurrent || team.joins))
  const chooseDestination = (value: string) => {
    // One agent takes a team's conversation back; Ambio chat only where the conversation is its own.
    const joins = isTeamChoice(value) ? !!teamChoices.find(team => team.value === value)?.joins : (!!ledSession || !!taskHere) && (!!chatCurrent || value !== CHAT_DELIVERY)
    setHandover(joins && currentThreadId ? { threadId: currentThreadId, to: value } : null)
    // An open conversation's own choice is not where the next new one starts.
    if (!joins && !chatCurrent) delivery.setHostId(value)
  }
  const deliveryHost = delivery.hosts.find(host => host.id === hostId)
  const runHost = deliveryHost?.route === 'run' ? deliveryHost : undefined
  // Existing conversations always use their original connection. A new
  // conversation can start on the only connection, or the last one chosen here.
  const selectedConnectionId = chatCurrent?.providerId ?? (teamLeader?.client === AMBIO_CHAT_CLIENT ? teamLeader.connection : undefined) ?? connectionId ?? (chat.providers.length === 1 ? chat.providers[0].id : '')
  const chatProvider = chat.providers.find(item => item.id === selectedConnectionId)
  const chatKeyMissing = !!chatProvider && !chatProviderUsable(chatProvider)
  const chatUnavailable = toChat && (!chatProvider || chatKeyMissing)
  const toolSetup = useAgentToolSetup(runHost?.available ? runHost.id : undefined, graph.rootPath, isOpen && !tutorial)
  const signInHost = isOpen && !tutorial && runHost?.available ? runHost.signIn : undefined
  const signInState = useAgentSignIns(signInHost ? [signInHost] : [])
  const versions = useAgentVersions(isOpen && !tutorial)
  const readiness: DeliveryReadinessResult = toChat && !chatProvider
    ? chatCurrent
      ? { tone: 'blocked', text: 'This conversation’s connection is unavailable.', fix: 'connections' }
      : chat.providers.length
        ? { tone: 'blocked', text: 'Choose a connection for Ambio chat.' }
        : { tone: 'blocked', text: 'Connect a model service to use Ambio chat.', fix: 'connections' }
    : deliveryReadiness({
      hostId, hosts: delivery.hosts, toolSetup, signIn: signInHost && signInState[signInHost], startError: runHost && versions[runHost.id]?.startError,
      chat: toChat && chatProvider ? { service: chatProvider.name, auth: chatProvider.auth, keyMissing: chatKeyMissing } : undefined,
    })
  const manageChatConnections = () => openModelServices(chatProvider?.auth)
  const fixReadiness = readiness.fix === 'connections' ? manageChatConnections
    : runHost ? () => openAgentSettings(runHost.id) : onManageConnections
  const chatGPTCount = chat.providers.filter(item => item.auth === 'chatgpt').length
  // The model menu offers what the agent this message goes to can use.
  const conversationRun = threadRuns.find(run => run.hostId === runHost?.id)
  const codexRun = threadRuns.findLast(run => run.hostId === 'codex')
  // New Codex conversations use the native interactive connection; older exec conversations keep theirs.
  const selectedCodexTransport = codexRun ? codexRun.codexTransport ?? 'exec' : 'app-server'
  const agentModel = useAgentModel({
    catalogActive: isOpen,
    key: toChat ? (chatProvider ? `chat:${chatProvider.id}` : '') : runHost?.id ?? '',
    hostId: runHost?.id,
    chatOptions: toChat ? (chatProvider ? chatModelOptions(chatProvider) : []) : undefined,
    current: chatCurrent?.model ?? conversationRun?.model ?? teamLeader?.model,
    currentThinking: (toChat ? chatCurrent?.thinking : conversationRun?.thinking) ?? teamLeader?.thinking,
    context: `${graph.workspaceId}:${currentThreadId ?? 'new'}${chosenTeam ? `:${chosenTeam.id}` : ''}`,
  })
  const commandTransport = conversationRun?.transport
  const chatCommandsEnabled = toChat && !chatUnavailable && !chosenTeam && !ledSession && !taskHere && !planNext
  const commandHost = toChat ? AMBIO_CHAT_CLIENT : runHost?.id
  const commandIntent = !!editingQueued || /^\s*\/[\w:.-]*(?:\s|$)/.test(note) || commandHost === 'codex' && /^\s*\$[\w:.-]*(?:\s|$)/.test(note)
  const connection = toChat ? chatCommandsEnabled ? 'chat' : undefined
    : commandHost ? commandConnection(commandHost, { codexTransport: selectedCodexTransport, transport: commandTransport }) : undefined
  const hasCommandSession = !!conversationRun?.sessionId
  const commandKey = JSON.stringify([graph.workspaceId, currentThreadId, commandHost, connection, conversationRun?.rootPath, conversationRun?.sessionId])
  const currentCatalog = commandCatalog?.key === commandKey ? commandCatalog : undefined
  const agentCommands = currentCatalog?.commands ?? nativeMaintenance(connection, hasCommandSession)
  const commandState = currentCatalog?.state ?? 'loading'
  useEffect(() => {
    if (tutorial || !isOpen || !commandHost || !connection || !commandIntent) return
    let active = true
    let requested = 0
    const load = (refresh = false) => {
      const request = ++requested
      setCommandCatalog(current => ({ key: commandKey, commands: current?.key === commandKey ? current.commands : nativeMaintenance(connection, hasCommandSession), state: 'loading' }))
      const lookup = connection === 'chat' ? window.ambio.listChatCommands(graph.workspaceId) : window.ambio.listAgentCommands(graph.workspaceId, commandHost, {
        threadId: currentThreadId ?? undefined, codexTransport: selectedCodexTransport, transport: commandTransport, refresh,
      })
      void lookup.then(commands => {
        if (active && request === requested) setCommandCatalog({ key: commandKey, commands, state: 'ready' })
      }, () => {
        if (active && request === requested) setCommandCatalog(current => ({ key: commandKey, commands: current?.commands ?? [], state: 'failed' }))
      })
    }
    // An agent's commands can come with its model catalog (Antigravity's), so read them again when its models change.
    const unsubscribe = window.ambio.onAgentModelsChanged(changed => { if (changed === commandHost) load() })
    const unsubscribeCommands = window.ambio.onAgentCommandsChanged(scope => {
      if (scope.workspaceId === graph.workspaceId && scope.hostId === commandHost && scope.threadId === currentThreadId) load()
    })
    load(lastCommandRefresh.current !== commandRefresh)
    lastCommandRefresh.current = commandRefresh
    return () => { active = false; unsubscribe?.(); unsubscribeCommands() }
  }, [tutorial, isOpen, graph.workspaceId, currentThreadId, commandHost, connection, commandTransport, selectedCodexTransport, commandKey, commandRefresh, commandIntent, hasCommandSession])
  // Exec Codex runs with full access and offers no choice.
  const agentAccess = useAgentAccess(runHost, runHost?.id === 'codex' && selectedCodexTransport === 'exec' ? [] : undefined)
  // A worktree of its own is decided by a conversation's first turn (later
  // turns stay where it started), and only for an agent Ambio starts.
  const worktreeOffered = !!runHost && canWorktree && !currentThreadId && !planNext && !locked
  const where = worktreeOffered && worktreeNext ? 'worktree' : 'here'
  useLayoutEffect(() => { setWorktreeNext(false) }, [graph.workspaceId, currentThreadId])
  const snapshot = transcript.snapshot
  const chatVersion = snapshot ? `${snapshot.conversation.state}:${snapshot.approvals.length}:${snapshot.questions.length}:${snapshot.messages.map(message => `${message.id}:${message.parts.map(part => `${part.text.length}${part.state ?? ''}`).join(',')}`).join('|')}` : ''
  const messageVersion = shown.map(message => `${message.id}:${message.status}:${message.reply?.createdAt ?? ''}:${message.review?.id ?? ''}:${message.sessions?.map(session => `${session.id}:${session.endedAt}:${session.notes.length}`).join(',') ?? ''}`).join('|')
  // A turn under way grows as its agent works; the view follows it while the person is at the bottom.
  const workVersion = Object.entries(delivery.events).map(([key, events]) => `${key}:${events.length}:${events.at(-1)?.text.length ?? 0}:${events.at(-1)?.status ?? ''}`).join('|')
  // What an agent asks is drawn under the turns, so it has to be followed too.
  const askVersion = [...ownQuestions.map(question => `${question.id}:${question.state}`), ...permissions.map(request => request.id)].join('|')
  useLayoutEffect(() => {
    const el = history.current
    if (!el) return
    if (olderAnchor.current) { el.scrollTop = olderAnchor.current.top + el.scrollHeight - olderAnchor.current.height; olderAnchor.current = null }
    else if (nearBottom.current) latest()
    else setUnseen(true)
  }, [isOpen, messageVersion, chatVersion, workVersion, askVersion, queue.length, caseTarget?.id, caseFile?.messages.length, caseFile?.messages.map(message => message.deliveredAt).join()])
  // Opening another conversation starts at its latest turn.
  useLayoutEffect(() => { if (fileStep?.threadId !== currentThreadId && find?.threadId !== currentThreadId) latest() }, [currentThreadId])
  useLayoutEffect(() => {
    const el = textarea.current
    if (el && placeCaret.current !== null) el.setSelectionRange(placeCaret.current, placeCaret.current)
    placeCaret.current = null
    if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 180)}px` }
  }, [isOpen, note, sending, tutorial, tutorialChat.sent])

  // Escape or a click elsewhere closes the / menu. This sits above the early
  // return so the hooks run in the same order whether or not the box is open;
  // the handlers act only while the menu is on screen (commandsArea is set).
  const commandTyped = !tutorial && isOpen && !caseTarget && !commandsDismissed && typedCommand(note, caret.at, caret.typing) !== null
  useEffect(() => {
    if (!commandTyped) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !commandsArea.current) return
      event.preventDefault()
      event.stopPropagation()
      setCommandsDismissed(true)
      textarea.current?.focus()
    }
    const outside = (event: PointerEvent) => {
      if (commandsArea.current && !commandsArea.current.contains(event.target as Node)) {
        setCommandsDismissed(true)
      }
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('pointerdown', outside, true)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('pointerdown', outside, true)
    }
  }, [commandTyped])

  const effectiveSheetId = retry.current ? retry.current.sheetId : attachedSheetId
  const attachedSheet = sheet.sheets.find(item => item.id === effectiveSheetId)
  const planned = Object.values(sheet.layers).flatMap(layer => layer.planned)
  const selection = selectedReferences.flatMap((ref, index) => {
    if (ref) return [ref]
    const id = sheet.selected[index]
    const plan = planned.find(item => `planned:${item.id}` === id)
    return plan ? [canvasReference('planned', plan.id, plan.name)] : []
  }).filter(ref => !excluded.includes(ref))
  // What goes with the message: the map selection, then attached code it does not already hold.
  const outgoing = [...selection, ...attachedCode.filter(ref => !selection.includes(ref))]
  const effectiveSelection = retry.current?.selection ?? outgoing
  // The draft belongs to the project, so dictation carries on across its conversations.
  const canDictate = !tutorial && !!graph.workspaceId && !locked && (!caseTarget || caseAvailable)
  const vocabulary = [graph.name, ...outgoing.filter(ref => !attachmentOf(ref)).slice(0, 8).map(ref => referenceTarget(ref).label)].filter(Boolean).join(', ')
  const dictation = useComposerDictation(isOpen, vocabulary, (transcript, selection, leaving) => {
    const next = dictatedDraft(note, transcript, selection)
    if (!next) return 'The draft is full. Shorten it before dictating again.'
    if (leaving) {
      try { localStorage.setItem(draftKey, next.value) } catch { /* no draft store to keep it in */ }
      return
    }
    setNote(next.value)
    setCommandsDismissed(true)
    const input = textarea.current
    if (isOpen && input) requestAnimationFrame(() => {
      if (textarea.current !== input || input.value !== next.value) return
      input.focus()
      input.setSelectionRange(next.caret, next.caret)
    })
    return next.truncated ? 'The draft is full. Only part of the transcript fit.' : undefined
  })
  const waitingForTranscript = dictation.phase?.status === 'transcribing'
  const dictationPhase = waitingForTranscript ? undefined : dictation.phase
  const cancelDictation = () => { dictation.cancel(); textarea.current?.focus() }
  // Keep revisable words in the textarea until Finish commits the draft.
  const liveDictation = dictation.preview && dictatedDraft(note, dictation.preview.text, dictation.preview.selection)
  // Words past the end of a full draft would be lost, so recording stops there.
  const draftFull = !!dictation.preview && (!liveDictation || liveDictation.truncated)
  useEffect(() => { if (draftFull) dictation.finish() }, [draftFull])
  const liveAtEnd = !!liveDictation && liveDictation.caret === liveDictation.value.length
  useLayoutEffect(() => {
    if (liveAtEnd && textarea.current) textarea.current.scrollTop = textarea.current.scrollHeight
  }, [liveAtEnd, liveDictation?.value])

  const openTurn = shown.findLast(message => runWorking(latestRun(message.id)))
  const openRun = openTurn ? latestRun(openTurn.id) : undefined
  const chatInProgress = !!chatCurrent && (chat.snapshot?.conversation.id === chatCurrent.id ? chat.running : ['working', 'waiting'].includes(chatCurrent.state))
  const inProgress = !caseTarget && (toChat ? chatInProgress : !retry.current && runWorking(openRun))
  // An agent that takes no message until its background work ends: the next one waits for it.
  const waitsFor = caseTarget || toChat ? undefined : backgroundTasks.find(({ run }) => run.tasksHold)?.run
  const hasDraft = !!(retry.current?.note ?? note).trim()
  const stopButton = tutorial ? tutorialChat.running : inProgress && !hasDraft || stopping
  const sendLabel = tutorial ? 'Send' : caseTarget ? 'Send to investigation' : inProgress || waitsFor ? 'Queue next message' : deliveryAction(deliveryHost, hostId)
  const startingInThread = !!launching && (launching.message.threadId ?? launching.message.id) === currentThreadId
  // A team conversation, or a new one about to go to a team, splits the badge between the team's clients.
  const headerTeam = ledSession?.team ?? (!continuing && !chatCurrent ? chosenTeam : undefined)
  const headerClients = conversationClients({
    tutorial,
    hasChatTurns: !!chatCurrent,
    turns: shown,
    latestRun,
    launching,
    agentActions,
    ledSession,
    teamClients: headerTeam ? teamClientIds(headerTeam, teamClients.usable) : undefined,
    selectedHostId: hostId,
    hosts: delivery.hosts,
  })

  const changeQueue = (update: (items: QueuedAgentMessage[]) => QueuedAgentMessage[]) => {
    const next = update(queueRef.current)
    try { localStorage.setItem(queueKey, JSON.stringify(next)) }
    catch { setError('Could not save the message queue. Your draft is kept.'); return false }
    queueRef.current = next; setQueue(next)
    return true
  }
  const queuedForThread = queue.filter(item => item.threadId === currentThreadId && item.id !== launching?.message.id)
  const clearDraft = () => {
    setNote(''); setCodeFitFileIds([]); setAttachedCode(() => []); setPlanNext(false); setWorktreeNext(false); setFork(null)
    nearBottom.current = true
  }
  // Each agent on a team runs at the level the person set for that agent, as it would on its own.
  const teamAccess = () => Object.fromEntries([...new Set([...(chosenTeam?.lead ?? []), ...(chosenTeam?.roles.flatMap(role => role.candidates) ?? [])].map(member => member.client))]
    .flatMap(client => { const level = rememberedAccess(client); return level ? [[client, level] as const] : [] }))
  const chatDraft = (): ChatTurnDraft => ({
    conversationId: chatCurrent?.id ?? null, providerId: chatProvider?.id ?? '', text: forkNote(note.trim()), plan: planNext,
    selection: outgoing, sheetId: attachedSheetId, codeFitFileIds, model: (chosenTeam ? teamLeader?.model : agentModel.value) || undefined,
    thinking: (chosenTeam ? teamLeader?.thinking : agentModel.thinking) || undefined,
    command: chatCommandsEnabled ? commandCall(note, agentCommands, AMBIO_CHAT_CLIENT)?.name : undefined,
    ...(chosenTeam ? { team: chosenTeam.id, teamAccess: teamAccess() } : leavesTeam ? { leaveTeam: true } : {}),
  })
  const deliveryText = (text: string, plan: boolean, hostId?: string) => {
    const command = hostId && hostId === commandHost && connection ? commandCall(text, agentCommands, hostId) ?? undefined : undefined
    // Codex's /review reads and reports; it is never a /plan turn, and Codex runs it read-only.
    const review = hostId === 'codex' && command?.name === 'review' && !command.path
    return { note: text, plan: plan && !review, codexReview: undefined, command }
  }
  const deliveryDraft = (text: string, active = false): DeliveryTurnDraft => {
    const id = crypto.randomUUID()
    const hostId = active ? openRun?.hostId : runHost?.id
    const transport = hostId === 'codex' ? active ? openRun?.codexTransport ?? 'exec' : selectedCodexTransport : undefined
    const said = deliveryText(text, planNext, hostId)
    return { id, ...said, note: forkNote(said.note), selection: outgoing, sheetId: attachedSheetId, hostId, codeFitFileIds, threadId: currentThreadId ?? id,
      model: (active && hostId !== runHost?.id ? openRun?.model : chosenTeam ? teamLeader?.model : agentModel.value) || undefined,
      thinking: active && hostId !== runHost?.id ? openRun?.thinking : chosenTeam ? teamLeader?.thinking : agentModel.thinking,
      where: active ? 'here' : where, access: hostId && hostId !== runHost?.id ? rememberedAccess(hostId) : agentAccess.value,
      codexTransport: transport, ...(active ? {} : chosenTeam ? { team: chosenTeam.id, teamAccess: teamAccess() } : leavesTeam ? { leaveTeam: true } : {}) }
  }
  // A message queued in a team's conversation goes to whoever leads it when it is sent.
  const toCurrentLead = (draft: DeliveryTurnDraft): DeliveryTurnDraft => {
    const lead = sessionLedBy(teamSessions, draft.threadId)?.lead.member
    if (!lead || lead.client === AMBIO_CHAT_CLIENT || draft.command || draft.codexReview) return draft
    return { ...draft, hostId: lead.client, model: lead.model, thinking: lead.thinking,
      ...(lead.client === draft.hostId ? {} : { access: rememberedAccess(lead.client), codexTransport: lead.client === 'codex' ? 'app-server' : undefined }) }
  }
  const saveDelivery = (draft: DeliveryTurnDraft) => sheet.send(graph.workspaceId, draft.note, draft.selection, draft.sheetId, draft.id, draft.codeFitFileIds, { threadId: draft.threadId, plan: !!draft.plan })
  const launchDelivery = (draft: DeliveryTurnDraft, reportFailure = false) => delivery.deliver(draft.id, draft.hostId, draft.model, draft.where,
    { thinking: draft.thinking, access: draft.access, codexTransport: draft.codexTransport, codexReview: draft.codexReview, command: draft.command, ...(draft.team ? { team: draft.team, ...(draft.teamAccess ? { teamAccess: draft.teamAccess } : {}) } : {}), ...(draft.leaveTeam ? { leaveTeam: true } : {}) }, reportFailure)
  const showStarting = (draft: DeliveryTurnDraft) => {
    if (!draft.hostId) return
    delivery.setNotice('')
    setLaunching({ hostId: draft.hostId, message: { id: draft.id, workspaceId: graph.workspaceId, threadId: draft.threadId,
      note: draft.note, plan: !!draft.plan, selection: JSON.stringify(draft.selection), sheetId: draft.sheetId,
      deliveryMode: 'addressed', status: 'queued', createdAt: Date.now(), changeSummary: '', sheetContext: '', buildSpec: '',
      deliveredTo: null, answerAnnotationId: null } })
  }
  const retryTurn = async (message: CanvasMessage, run: NonNullable<ReturnType<typeof latestRun>>) => {
    if (sendLock.current || queueLock.current || stopping || inProgress || !!delivery.busy || !!retry.current || chat.busy) return
    const plan = buildTurnRetryPlan({
      message,
      run,
      id: crypto.randomUUID(),
      access: run.hostId === runHost?.id ? agentAccess.value : run.access ?? rememberedAccess(run.hostId),
    })
    sendLock.current = true; setSending(true); setError(null); setPickerOpen(false)
    try {
      if (plan.mode === 'relaunch') {
        await delivery.deliver(plan.messageId, plan.hostId, plan.model, 'here', plan.options)
        return
      }
      const pending = plan.draft
      nearBottom.current = true
      showStarting(pending)
      await saveDelivery(pending)
      for (const stale of shown) if (stale.id !== pending.id && (stale.status === 'queued' || stale.status === 'delivered') && !runWorking(latestRun(stale.id))) await cancelInboxMessage(graph.workspaceId, stale.id).catch(() => {})
      setThreadId(pending.threadId ?? pending.id)
      await launchDelivery(pending)
    } catch (err) {
      setError(sendError(err))
    } finally {
      sendLock.current = false; setSending(false); setLaunching(null); requestAnimationFrame(() => textarea.current?.focus())
    }
  }

  const dispatchQueued = async (item: QueuedAgentMessage) => {
    if (!item.started && !changeQueue(items => items.map(queued => queued.id === item.id ? { ...queued, started: true } : queued))) return
    queueLock.current = item.id; setDispatching(item.id)
    try {
      if (item.kind === 'chat') await chat.send(item.draft, item.id)
      else {
        const draft = toCurrentLead(item.draft)
        showStarting(draft)
        await saveDelivery(draft)
        const prior = delivery.runs.find(run => run.key === item.afterRun)
        const previous = useSheetStore.getState().messages.find(message => message.id === prior?.messageId)
        if (previous?.status === 'queued' || previous?.status === 'delivered') await cancelInboxMessage(graph.workspaceId, previous.id).catch(() => {})
        await launchDelivery(draft, true)
      }
      changeQueue(items => items.filter(queued => queued.id !== item.id))
    } catch (error) {
      changeQueue(items => items.map(queued => queued.id === item.id ? { ...queued, error: sendError(error) } : queued))
    } finally { queueLock.current = ''; setDispatching(''); setLaunching(null) }
  }

  // The panel stays mounted when hidden. Dispatch against the saved destination
  // and predecessor, even while the person is looking at another conversation.
  useEffect(() => {
    if (tutorial || queueLock.current || sendLock.current || stopping || retry.current || chat.busy || delivery.busy) return
    const next = queue.find((item, index) => {
      if (item.error || editingQueued === item.id || queue.slice(0, index).some(earlier => earlier.threadId === item.threadId)) return false
      if (item.kind === 'chat') {
        const conversation = chat.conversations.find(thread => thread.id === item.threadId)
        return !!conversation && !chat.conversations.some(thread => thread.rootPath === conversation.rootPath && ['working', 'waiting'].includes(thread.state))
      }
      const previous = delivery.runs.find(run => run.key === item.afterRun)
      return !!previous && !delivery.runs.some(run => run.rootPath === previous.rootPath && runWorking(run) || run.threadId === item.threadId && run.tasksHold && run.tasks?.some(taskRunning))
    })
    if (next) void dispatchQueued(next)
  }, [queue, editingQueued, dispatching, delivery.runs, delivery.busy, chat.conversations, chat.busy, sending, stopping, tutorial])

  const stopCurrent = async () => {
    setStopping(true)
    try {
      if (toChat) return await chat.stop(chatCurrent?.id)
      if (!openTurn || !openRun || !await delivery.stop(openRun)) return false
      await cancelInboxMessage(graph.workspaceId, openTurn.id)
      return true
    } catch (error) { setError(sendError(error)); return false }
    finally { setStopping(false) }
  }
  const canSteerInline = (item: QueuedAgentMessage) => item.kind === 'delivery' && openRun?.state === 'running' && openRun.hostId === item.draft.hostId && !!openRun.canSteer &&
    !item.draft.selection.length && !item.draft.sheetId && !item.draft.codeFitFileIds?.length && !item.draft.command && !item.draft.codexReview
  const queuedCommand = (item: QueuedAgentMessage) => !!item.draft.command || item.kind === 'delivery' && !!item.draft.codexReview
  const sendNextOnly = (item: QueuedAgentMessage) => queuedCommand(item) || !!(openRun?.command && !openRun.canSteer)
  const steerQueued = async (item: QueuedAgentMessage) => {
    if (!inProgress || sendLock.current || queueLock.current || stopping || chat.busy || delivery.busy) return
    if (sendNextOnly(item)) {
      changeQueue(items => {
        const ordered = items.filter(queued => queued.id !== item.id)
        const next = ordered.findIndex(queued => queued.threadId === item.threadId && !queued.started)
        ordered.splice(next < 0 ? ordered.length : next, 0, item)
        return ordered
      })
      return
    }
    sendLock.current = true; setSending(true); setDispatching(item.id); setError(null)
    try {
      if (item.kind === 'delivery' && openRun && canSteerInline(item)) {
        // After a reload, an unconfirmed correction must not send as a new turn.
        if (!changeQueue(items => items.map(queued => queued.id === item.id ? { ...queued, error: 'Steering was not confirmed. Check the conversation before retrying.' } : queued))) return
        await window.ambio.steerDeliveryRun(graph.workspaceId, openRun.key, item.draft.note)
        changeQueue(items => items.filter(queued => queued.id !== item.id))
      } else if (await stopCurrent()) await dispatchQueued(item)
    } catch (error) {
      changeQueue(items => items.map(queued => queued.id === item.id ? { ...queued, error: sendError(error) } : queued))
    }
    finally { sendLock.current = false; setSending(false); setDispatching('') }
  }

  if (!visible) return null
  const focus = (ref: string) => {
    if (clashBranch(ref) !== null) {
      if (liveConflicts(useBranchMapStore.getState().view).length) useBranchMapStore.setState({ mattersOpen: true })
      else setError('This map clash is already settled.')
      return
    }
    const target = referenceTarget(ref)
    // Lines of code open in the editor there; files, systems and plans are shown on the map.
    const lines = referenceLines(ref)
    if (lines && useGraphStore.getState().files.some(file => file.id === target.id)) {
      useSourcePreviewStore.getState().open({ fileId: target.id, workspaceId: graph.workspaceId, name: target.label, lineStart: lines.start, lineEnd: lines.end })
      return
    }
    const file = useGraphStore.getState().getFile(target.id)
    if (file && isDocumentationFile(file)) {
      if (useSourcePreviewStore.getState().visible) openFileCode(graph.workspaceId, file)
      else useGraphStore.getState().openDocument(file.id)
      return
    }
    if (!canvasScene(flowStore)?.byId.has(target.id) && !getNode(target.id)) { setError('This item is no longer visible. Open its original sheet or expand its system.'); return }
    showOnMap(target.id)
  }
  const removeFromMessage = (ref: string) => {
    setExcluded(current => [...current, ref])
    setAttachedCode(current => current.filter(item => item !== ref))
  }
  // Things from outside the map go with the message as references, like code
  // (src/shared/attachments.ts).
  const attachOutside = (items: Attachment[]) => {
    if (!items.length) return
    const refs = items.map(attachmentReference)
    setExcluded(current => current.filter(item => !refs.includes(item)))
    setAttachedCode(current => [...new Set([...current, ...refs])])
  }
  const attachFailed = (cause: unknown) => setError(`Could not attach that. ${cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(cause)}`)
  // Dropped or pasted files: those on disk by their path, a pasted screenshot saved first.
  const attachTransfer = async (files: File[]) => {
    const onDisk: string[] = [], images: File[] = []
    for (const file of files) {
      const path = window.ambio.pathForFile(file)
      if (path) onDisk.push(path)
      else if (file.type.startsWith('image/')) images.push(file)
    }
    const attached = await window.ambio.describeAttachments(onDisk)
    for (const image of images) {
      attached.push(await window.ambio.saveAttachment(graph.workspaceId, {
        kind: 'image', bytes: new Uint8Array(await image.arrayBuffer()), type: image.type,
        // A screenshot from the clipboard arrives as "image.png"; that name says nothing.
        ...(image.name && image.name !== 'image.png' ? { name: image.name } : {}),
      }))
    }
    attachOutside(attached)
  }
  const fromComputer = (kind: 'files' | 'folder') => {
    dismissPicker()
    void window.ambio.pickAttachments(kind).then(attachOutside, attachFailed)
  }
  // What goes with a message, one chip each: opening it (an image shows large,
  // a file or folder opens, map items show on the map) is separate from
  // removing it, which only the message box offers.
  const chips = (refs: string[], editable = false) => {
    // The images in this group, so the large view can step between them.
    const images = refs.flatMap(ref => { const item = attachmentOf(ref); return item?.kind === 'image' ? [{ path: item.path, label: item.label }] : [] })
    return refs.length > 0 && <div className="ambio-inbox__targets">{refs.map(ref => {
    const outside = attachmentOf(ref)
    const label = outside?.label ?? referenceTarget(ref).label
    const icon = outside ? (outside.kind === 'folder' ? 'folder' : outside.kind === 'image' ? 'image' : outside.kind === 'text' ? 'text' : 'file') : referenceLines(ref) ? 'code' : clashBranch(ref) !== null ? 'map' : 'canvas'
    const image = outside?.kind === 'image'
    const open = () => image ? setViewing({ images, start: images.findIndex(item => item.path === outside!.path) })
      : outside ? void window.ambio.openAttachment(outside.path).catch(cause => setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(cause)))
      : focus(ref)
    return <FileChip key={ref} kind={outside?.kind} label={label} path={outside?.path} open={open} editable={editable}>
      <button type="button" className="ambio-inbox__chip-open" onClick={open}
        title={image ? `View ${label}${editable ? `. ${imageDeliveryHint(hostId, deliveryHost?.label ?? 'The agent')}` : ''}` : outside ? `Open ${outside.path}` : referenceLines(ref) ? 'Open these lines' : clashBranch(ref) !== null ? 'Open the map clash' : 'Show on canvas'}>
        {image ? <AttachmentThumbnail path={outside!.path} /> : <InboxIcon name={icon} size={12} />}<span>{label}</span>
      </button>
      {editable && <button type="button" className="ambio-inbox__chip-remove" disabled={locked} aria-label={`Remove ${label} from message`} title={`Remove ${label} from message`} onClick={() => removeFromMessage(ref)}>
        <InboxIcon name="close" size={11} />
      </button>}
    </FileChip>
  })}</div>
  }
  // The / menu (src/shared/agentCommands.ts): Ambio's own commands act here; the
  // agent's go with the message and run before the request.
  const found = caseTarget ? null : typedCommand(note, caret.at, caret.typing)
  const skillsOnly = commandHost === 'codex' && found?.prefix === '$'
  const commandAt = found?.prefix === '/' || skillsOnly ? found : null
  const typed = commandAt?.name ?? null
  const agentMenu = (connection ? agentCommands : []).filter(command => !skillsOnly || !!command.path)
    .map(command => ({ ...command, token: commandToken(command, commandHost) }))
  const rowsBy = (by: 'name' | 'description') => typed === null ? [] : [
    ...(skillsOnly ? [] : matchCommands(typed, AMBIO_COMMANDS.filter(command => command.name !== 'worktree' || worktreeOffered), by)
      .map(command => ({ ...command, ambio: true, token: `/${command.name}`, inputHint: undefined }))),
    ...matchCommands(typed, agentMenu.map(command => ({ ...command, name: command.token.slice(1) })), by).map(command => ({ ...command, ambio: false })),
  ]
  // Names first, in every group; descriptions only when no name matches.
  const byName = rowsBy('name')
  const commandRows = byName.length || commandAt?.start ? byName : rowsBy('description')
  const commandsOpen = typed !== null && !dictation.phase && !commandsDismissed && (commandRows.length > 0 || !!connection && commandAt?.start === 0)
  const chooseCommand = (row: typeof commandRows[number]) => {
    setCommandIndex(0)
    if (!row.ambio) {
      const next = commandAt ? placeCommand(note, commandAt, row.token, !('path' in row && row.path) && !!(outgoing.length || attachedSheetId || codeFitFileIds.length)) : `${row.token} `
      setNote(next); setCaret({ at: next.length, typing: false }); placeCaret.current = next.length
      textarea.current?.focus(); return
    }
    // It acts here and leaves the message; what was written around it stays.
    const kept = commandAt ? withoutCommand(note, commandAt) : ''
    setNote(kept); setCaret({ at: kept.length, typing: false }); placeCaret.current = kept.length
    const name = row.name as AmbioCommandName
    if (name === 'plan') { setPlanNext(true); setWorktreeNext(false) }
    else if (name === 'worktree') setWorktreeNext(true)
    else if (name === 'new') { setCaseTarget(null); setThreadId(null); setError(null) }
    else if (name === 'attach') { setPickerOpen(true); return }
    else if (name === 'mcp') { emitCommand('agent.mcpServers'); return }
    else if (name === 'usage') setUsageOpen('current')
    else if (name === 'usage-all') setUsageOpen('all')
    textarea.current?.focus()
  }
  const commandError = (text: string, hostId?: string) => {
    const parsed = commandInput(text)
    if (!parsed || parsed.prefix === '$' && hostId !== 'codex') return null
    const command = deliveryText(text, planNext, hostId).command
    if (!command) return connection && commandState === 'loading'
      ? 'Commands are loading. Your draft is kept.'
      : `${parsed.prefix}${parsed.name} is unavailable on this connection. Type / to see the available commands.`
    if (hostId === AMBIO_CHAT_CLIENT) {
      if (outgoing.length || attachedSheetId || codeFitFileIds.length) return 'Remove attachments before sending this command.'
      return /[!@]/.test(parsed.args + parsed.remainder) ? 'This command takes plain text arguments. Remove file and shell references.' : null
    }
    const maintenance = !command.path && (hostId === 'codex' ? ['review', 'compact'] : hostId === 'muse' ? ['compact'] : []).includes(command.name)
    if (maintenance && (command.args || parsed.remainder)) return 'Send this command on its own. Send any instructions in a separate message.'
    if (command.standalone && !command.path && (outgoing.length || attachedSheetId || codeFitFileIds.length)) {
      return maintenance ? 'Remove attachments before sending this command.' : 'Add instructions on a new line to send attachments after this command.'
    }
    return null
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (tutorial) { tutorialChat.send(); return }
    if (dictation.phase) return
    if (caseTarget) {
      if (sendLock.current || sendingCase || !note.trim()) return
      if (!caseAvailable) { setError('This investigation has ended or changed. Your draft is kept.'); return }
      sendLock.current = true; setSendingCase(true); setError(null)
      const selectedId = useGraphStore.getState().selectedNodeId
      const file = useGraphStore.getState().files.find(file => file.id === selectedId)
      try {
        await useGraphStore.getState().sendCaseMessage(note, file ? {fileId:file.id, relPath:file.relPath} : undefined, caseTarget.id)
        setNote(''); nearBottom.current = true
      } catch (error) { setError(error instanceof Error ? error.message : 'Could not send to the investigation. Your draft is kept.') }
      finally { sendLock.current = false; setSendingCase(false); requestAnimationFrame(() => textarea.current?.focus()) }
      return
    }
    if (sendLock.current || queueLock.current || stopping || !hasDraft || chatUnavailable || effectiveSelection.length > 100) return
    if (!retry.current && attachedSheetId && !attachedSheet) { setError('This attached sheet is no longer available. Remove it before sending.'); return }
    if (!retry.current) {
      const parsed = commandInput(note)
      const action = parsed?.prefix === '/' && AMBIO_COMMANDS.find(command => command.name === parsed.name)
      if (action && parsed) {
        if (action.name === 'worktree' && !worktreeOffered) { setError('Choose a new Build conversation to start in a worktree.'); return }
        const instruction = [parsed.args, parsed.remainder].filter(Boolean).join('\n')
        if (instruction && action.name !== 'plan' && action.name !== 'worktree') { setError(`Send /${action.name} on its own.`); return }
        chooseCommand({ ...action, ambio: true, token: `/${action.name}`, inputHint: undefined })
        if (instruction) { setNote(instruction); placeCaret.current = null }
        return
      }
      const problem = commandError(note, toChat ? AMBIO_CHAT_CLIENT : inProgress ? openRun?.hostId : runHost?.id)
      if (problem) { setError(problem); return }
      if (!toChat && forkNote(note.trim()).length > MESSAGE_LIMIT) {
        setError(`This message and the forked conversation exceed ${characters(MESSAGE_LIMIT)}. Shorten the message or fork from an earlier reply.`)
        return
      }
    }
    const after = openRun ?? waitsFor
    if ((inProgress || waitsFor && !retry.current) && currentThreadId) {
      const draft = !toChat && after ? deliveryDraft(note.trim(), true) : undefined
      const item: QueuedAgentMessage = draft && after
        ? { kind: 'delivery', id: draft.id, threadId: currentThreadId, afterRun: after.key, draft, plan: planNext }
        : { kind: 'chat', id: crypto.randomUUID(), threadId: currentThreadId, draft: chatDraft() }
      if (changeQueue(items => [...items, item])) { clearDraft(); setError(null); setPickerOpen(false) }
      return
    }
    // The agent's guide is open asking for a level; nothing runs at one nobody chose.
    if (!retry.current && !toChat && agentAccess.needsChoice) return
    // Ambio sends a message to an agent it runs; there is no other way for it to be answered.
    if (!toChat && !retry.current && !runHost) { setError('Choose an agent to send to.'); return }
    sendLock.current = true; setSending(true); setError(null); setPickerOpen(false)
    try {
      if (toChat) {
        const id = await chat.send(chatDraft())
        if (id) {
          if (!chatCurrent && chatProvider) selectConnection(chatProvider.id)
          clearDraft(); setThreadId(id); setChatActiveId(id)
        }
        return
      }
      retry.current ??= deliveryDraft(note.trim())
      const pending = retry.current
      nearBottom.current = true
      showStarting(pending)
      try { localStorage.setItem(pendingKey, JSON.stringify(pending)) } catch { /* in-memory retries still work */ }
      // Close earlier requests with no live agent. Their run receipts still render.
      for (const stale of shown) if (stale.id !== pending.id && (stale.status === 'queued' || stale.status === 'delivered') && !runWorking(latestRun(stale.id))) await cancelInboxMessage(graph.workspaceId, stale.id).catch(() => {})
      await saveDelivery(pending)
      clearDraft(); retry.current = undefined
      setThreadId(pending.threadId ?? pending.id)
      try { localStorage.removeItem(pendingKey) } catch { /* already acknowledged */ }
      if (pending.hostId) await launchDelivery(pending)
    } catch (err) {
      const status = (err as { status?: number }).status
      if (status && status >= 400 && status < 500) {
        retry.current = undefined
        try { localStorage.removeItem(pendingKey) } catch { /* retry remains editable */ }
      }
      setError(err instanceof Error ? err.message : 'Could not send. Your draft is saved; retry when connected.')
    }
    finally { sendLock.current = false; setSending(false); setLaunching(null); requestAnimationFrame(() => textarea.current?.focus()) }
  }
  return <aside className="ambio-inbox nodrag nowheel" aria-label="Agent inbox" data-tutorial-target={tutorial ? 'practice-agent' : undefined}>
    <SidebarResizeHandle {...resize} label="Resize the agent panel" />
    <header className="ambio-workbench-sidebar__header ambio-inbox__header">
      <ConversationClientIcon clients={headerClients} hosts={delivery.hosts} tutorial={tutorial} />
      <div className="ambio-inbox__heading">{parentEntry && <button type="button" className="ambio-inbox__parent" title={parentEntry.title} aria-label={`${taskHere ? 'Handed out' : 'Started'} by ${parentEntry.title}. Open it`} disabled={locked} onClick={() => openTeamThread(parentEntry.id)}>{parentEntry.title}</button>}<h2 title={currentEntry?.title}>{currentEntry?.title ?? 'New conversation'}</h2></div>
      <div className="ambio-inbox__actions">
        {context && currentThreadId && !tutorial && <ContextGauge key={currentThreadId} context={context} agent={chatCurrent ? 'Ambio chat' : agentName(contextRun!.hostId)} />}
        <button type="button" className="ambio-workbench-sidebar__action" onClick={onClose} disabled={tutorial} aria-label="Close agent inbox"><InboxIcon name="close" /></button>
      </div>
    </header>
    {!tutorial && (error || sheet.error || chat.error) && <div role="alert" className="ambio-inbox__error"><span>{error || sheet.error || chat.error}</span><button type="button" onClick={() => { setError(null); chat.setError(''); void refreshInbox(graph.workspaceId) }}>Refresh</button></div>}
    <FileStepFocusContext.Provider value={fileStep?.threadId === currentThreadId ? fileStep : null}><FinishedTasksContext.Provider value={finishedTasks}>
    {find && find.threadId === currentThreadId && <ConversationFind history={history} match={find} onClose={() => setFind(null)} />}
    <div className="ambio-inbox__thread">
      <div ref={history} className={`ambio-inbox__history${shown.length || transcript.snapshot?.messages.length ? ' ambio-inbox__history--messages' : ''}`} aria-label="Messages" data-tutorial-target="agent-conversation" onScroll={() => { const el = history.current!; nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; if (nearBottom.current) { setUnseen(false); if (document.hasFocus()) readReply() } }}>
        {hasEarlier && <button className="ambio-inbox__earlier" type="button" disabled={loadingEarlier} onClick={() => {
          const el = history.current!; olderAnchor.current = { height: el.scrollHeight, top: el.scrollTop }; setLoadingEarlier(true)
          void loadEarlierInbox(graph.workspaceId, currentThreadId!).finally(() => { olderAnchor.current = null; setLoadingEarlier(false) })
        }}>{loadingEarlier ? 'Loading…' : 'Load earlier messages'}</button>}
        {!tutorial && <OutsideAgents groups={outside} hosts={delivery.hosts} goals={sessionGoals} now={clock} />}
        {(chatCurrent || tutorial) && <ChatTranscript chat={transcript} workspaceId={graph.workspaceId} workOrders={sheet.messages} agentLabel={tutorial ? 'Tutorial' : 'Ambio chat'} between={taskSession ? delegationLines : undefined} onFork={tutorial ? undefined : startFork} />}
        {continuing && !shown.length && !sheet.error && <p className="ambio-inbox__notice" role="status">Loading messages…</p>}
        {!continuing && shown.length === 0 && !transcript.snapshot?.messages.length && <div className="ambio-inbox__empty"><h3>{entries.length ? 'New conversation' : 'Talk to your agent'}</h3><p>Ask a question, ask for a plan, or ask for a change. Follow-ups stay in this conversation, so the agent keeps what was said.</p></div>}
        {shown.map((message, index) => {
          const run = latestRun(message.id)
          const opening = launching?.message.id === message.id ? launching : undefined
          const events = run ? delivery.events[run.key] : undefined
          return <article key={`${graph.workspaceId}:${message.id}`} data-turn={message.id} className="ambio-inbox__message">
          {/* A turn nobody wrote: a background task ended, or a session it started has news. */}
          {/* An answer that began this turn: a session idle when the person answered. */}
          {questionAnswers(message.note) && <div className="ambio-turn__answered">{questionAnswers(message.note)!.map(answer => <AnswerRecord key={answer.id} answer={answer} agent={agentName(run?.hostId ?? message.reply?.agent ?? 'Your agent')} />)}</div>}
          {turnNotice(turnRequest(message).text) && <TurnNotice text={turnRequest(message).text} />}
          {turnRequest(message).lead?.tookOver && <p className="ambio-inbox__notice">{turnRequest(message).lead!.tookOver}. {agentName(run?.hostId ?? message.reply?.agent ?? 'Another agent')} continued.</p>}
          {/* Results going back to a team's lead are its delegations' own; they are not the person's words. */}
          {!questionAnswers(message.note) && !(turnRequest(message).lead?.tookOver && index > 0) && !isTeamWake(turnRequest(message).text) && !turnNotice(turnRequest(message).text) && (() => {
            const { text, from, lead, plan, forked } = turnRequest(message)
            const attached = <>{chips(messageReferences(message.selection))}
            {message.sheetId && <button type="button" className="ambio-inbox__message-sheet" disabled={locked} onClick={() => attachSheet(message.sheetId)} title="Attach the current sheet to a new message"><InboxIcon name="sheet" size={14} /><span>{message.sentSheetName || sheet.sheets.find(item => item.id === message.sheetId)?.name || 'Attached sheet'}{message.sentSheetRevision ? `, sent r${message.sentSheetRevision}` : ''}</span><InboxIcon name="chevron" size={12} /></button>}</>
            const tools = <><MessageTools text={text} what="message" onFork={() => forkAt(index, true)} />{message.status === 'answered' && message.review?.decision === 'accepted' && <span className="ambio-inbox__turn-state" data-state="accepted">Accepted</span>}<time title={new Date(message.createdAt).toLocaleString()} dateTime={new Date(message.createdAt).toISOString()}>{new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></>
            if (from || lead) return <AgentLetter text={text} from={from} tools={tools}>{attached}</AgentLetter>
            return <div className="ambio-inbox__user"><span className="ambio-inbox__entry-label">YOU{turnLabel(plan) && <span className="ambio-inbox__turn-plan">{turnLabel(plan)}</span>}{forked && <span className="ambio-inbox__turn-plan">Forked</span>}{tools}</span><p>{text}</p>{attached}</div>
          })()}
          {(() => {
            const unanswered = message.status === 'queued' || message.status === 'delivered'
            const details = (message.reply || message.review?.decision === 'reopened') && agentTurnDetails({ message, workspaceId: graph.workspaceId,
              currentSheet: sheet.sheets.find(item => item.id === message.sheetId) })
            // An agent outside Ambio that took this turn: its Ambio calls are its steps.
            const outsideSteps = run || opening ? [] : turnActions(agentActions, (message.sessions ?? []).map(session => session.id))
            if (outsideSteps.length && (message.reply || unanswered)) return <OutsideAgentTurn agent={message.reply?.agent || message.sessions?.at(-1)?.agent || outsideSteps.at(-1)!.agent || ''}
              actions={outsideSteps} hosts={delivery.hosts} working={unanswered && !!message.sessions?.some(session => !session.endedAt)}
              answer={message.reply ? { text: message.reply.body } : undefined} answeredAt={message.reply?.createdAt} onFork={() => forkAt(index)} footer={details} />
            // The agent's turn, from its first step to its answer, in one card.
            if (message.reply || run || opening) return <AgentRunTurn run={run} next={nextTurn(index + 1 < shown.length, shown[index + 1] && latestRun(shown[index + 1].id)?.failure)} hosts={delivery.hosts} events={events} reply={message.reply} details={details}
              background={backgroundTasks.filter(({ run: owner, task }) => (task.origin ?? owner.messageId) === message.id).map(({ task }) => task)}
              opening={opening && { hostId: opening.hostId, startedAt: opening.message.createdAt }}
              onFork={() => forkAt(index)}
              onRetry={unanswered && run && !runWorking(run) && !inProgress ? () => { void retryTurn(message, run) } : undefined}
              retryDisabled={locked || !!delivery.busy} />
            // No run here: held for an agent elsewhere (another window), or taken by none, when the chosen agent can take it now.
            const held = message.status === 'delivered' && (message.leaseExpiresAt ?? 0) > Date.now()
            return unanswered && <div className="ambio-inbox__turn-status" data-state={held ? 'waiting' : 'ended'} role="status">
              <p>{held ? `${inboxStatus(message)}.` : message.review?.decision === 'reopened' ? 'Changes requested.' : 'No agent has taken this turn.'}</p>
              {runHost && !held && <div className="ambio-inbox__turn-actions"><button type="button" className="ambio-inbox__turn-action" disabled={!!delivery.busy} onClick={() => { void delivery.deliver(message.id, runHost.id, agentModel.value || undefined, 'here', { thinking: agentModel.thinking, access: agentAccess.value }) }}>Start {runHost.label}</button></div>}
              {details}
            </div>
          })()}
          {permissions.filter(request => request.messageId === message.id).map(request => <AgentRequestCard key={request.id} request={request} hostLabel={delivery.hosts.find(host => host.id === request.hostId)?.label} />)}
          {message.status !== 'answered' && !run && !turnActions(agentActions, (message.sessions ?? []).map(session => session.id)).length && message.sessions?.filter(session => !session.endedAt).slice(-1).map(session => <section key={session.id} className="ambio-inbox__progress" aria-label={`Work progress: ${session.goal}`}><strong>{session.agent || 'Agent'}, {session.goal}</strong>{session.notes.length > 0 && <p>{session.notes.at(-1)?.text}</p>}</section>)}
          {message.status === 'answered' && !message.reply && <p className="ambio-inbox__notice">This older reply is no longer available.</p>}
          {message.status === 'cancelled' && !run && <small className="ambio-inbox__notice">Stopped</small>}
          {!!message.codeChecks?.length && <WorkOrderCodeChecks checks={message.codeChecks} />}
          {/* A task that ended after the reply, where the agent does not come back to it itself. */}
          {run && message.reply && !isTaskWake(shown[index + 1] && turnRequest(shown[index + 1]).text) && run.tasks?.filter(task => !taskRunning(task) && (task.endedAt ?? 0) > message.reply!.createdAt)
            .map(task => <p key={task.id} className="ambio-inbox__notice">{taskEndNote(task)}</p>)}
          {shownDelegations[index]}
        </article>})}
        {!caseTarget && queuedForThread.length > 0 && <ul className="ambio-inbox__queue" aria-label="Queued messages">
          {queuedForThread.map(item => {
            const text = item.kind === 'chat' ? item.draft.text : item.draft.codexReview ? '/review' : item.draft.note
            return <li key={item.id}>
              <small className="ambio-inbox__entry-label" role="status">{dispatching === item.id ? 'Sending…' : item.error ? 'Could not send' : 'Queued'}</small>
              {editingQueued === item.id ? <form onSubmit={event => {
                event.preventDefault()
                const next = String(new FormData(event.currentTarget).get('message') ?? '').trim()
                const problem = next !== text ? commandError(next, item.kind === 'delivery' ? item.draft.hostId : AMBIO_CHAT_CLIENT) : null
                if (problem) { setError(problem); return }
                if (next === text) { setEditingQueued(null); return }
                if (!next || !changeQueue(items => items.map(queued => {
                  if (queued.id !== item.id) return queued
                  if (queued.kind === 'chat') return { ...queued, draft: { ...queued.draft, text: next, command: commandCall(next, agentCommands, AMBIO_CHAT_CLIENT)?.name } }
                  return { ...queued, draft: { ...queued.draft, ...deliveryText(next, queued.plan, queued.draft.hostId) } }
                }))) return
                setEditingQueued(null)
              }}>
                <textarea name="message" aria-label="Edit queued message" defaultValue={text} maxLength={MESSAGE_LIMIT} required autoFocus />
                <button type="submit">Save</button><button type="button" onClick={() => setEditingQueued(null)}>Cancel edit</button>
              </form> : <>
                <p title={text}>{text}</p>
                {dispatching !== item.id && item.error && <small className="ambio-inbox__queue-error">{item.error}</small>}
                {dispatching !== item.id && <div className="ambio-inbox__queue-actions">
                  {inProgress && !item.error && !item.started && <button type="button" className="ambio-inbox__queue-steer" disabled={locked || !!delivery.busy}
                    onClick={() => { void steerQueued(item) }} title={sendNextOnly(item) ? 'Run after the active turn finishes' : canSteerInline(item) ? 'Send into the current turn' : 'Stop this turn and send the follow-up now'}>{sendNextOnly(item) ? 'Send next' : 'Steer now'}</button>}
                  {item.error ? <button type="button" onClick={() => changeQueue(items => items.map(queued => queued.id === item.id ? { ...queued, error: undefined } : queued))}>Retry</button>
                    : !item.started && <button type="button" onClick={() => { if (queueLock.current !== item.id) setEditingQueued(item.id) }}>Edit</button>}
                  <button type="button" aria-label="Remove queued message" title="Remove queued message" onClick={() => { if (queueLock.current !== item.id) changeQueue(items => items.filter(queued => queued.id !== item.id)) }}><InboxIcon name="close" size={13} /></button>
                </div>}
              </>}
            </li>
          })}
        </ul>}
        {caseTarget && caseFile?.id === caseTarget.id && caseFile.messages.map(message => <article key={message.id} className="ambio-inbox__case-message" aria-label="Investigation message">
          <small>You, Investigation</small><p>{message.text}</p>
          <small role="status">{message.deliveredAt ? 'Delivered to the investigating agent' : caseFile.status === 'live' ? 'Queued for the agent’s next investigation step' : 'Investigation ended before delivery'}</small>
        </article>)}
        {/* Questions the agent carries on without; an answer shows here until the conversation holds it. */}
        {!tutorial && !caseTarget && ownQuestions.filter(question => question.state === 'open' || !heardAnswers.has(question.id)).map(question => question.state === 'open'
          ? <PinnedQuestionCard key={question.id} question={question} onShow={question.about ? () => showQuestion(question) : undefined} />
          : <PendingAnswer key={question.id} question={question} />)}
        {/* A question that names no turn on screen is still a question. */}
        {permissions.filter(request => request.conversationId ? request.conversationId === leadThread
          // Another conversation's, or one nobody has claimed yet, is a notice's to ask (AgentAskNotices).
          : !!currentThreadId && asks.some(ask => ask.id === request.id && ask.rowId === currentThreadId) && !shown.some(message => message.id === request.messageId)).map(request => <AgentRequestCard key={request.id} request={request} hostLabel={delivery.hosts.find(host => host.id === request.hostId)?.label} />)}
        {taskHere && <DelegationNotes session={taskHere.session} task={taskHere.task} />}
      </div>
      {unseen && <button className="ambio-inbox__latest" type="button" onClick={latest}>Jump to latest ↓</button>}
    </div>
    </FinishedTasksContext.Provider></FileStepFocusContext.Provider>
    {usageOpen && <UsagePanel {...(usageOpen === 'current' ? { hostId, agent: deliveryHost?.label } : {})}
      onClose={() => { setUsageOpen(null); textarea.current?.focus() }} />}
    {viewing && <ImageLightbox images={viewing.images} start={viewing.start} onClose={() => setViewing(null)} />}
    <div className="ambio-inbox__bottom">
      {!tutorial && !caseTarget && readiness.tone !== 'ready' && readiness.tone !== 'neutral' &&
        <DeliveryReadiness onFix={fixReadiness} readiness={readiness} />}
      {!tutorial && !caseTarget && effectiveSheetId && attachedSheet && <SheetComparison key={effectiveSheetId} workspaceId={graph.workspaceId} sheetId={effectiveSheetId} />}
      <form className="ambio-inbox__compose" onSubmit={submit} data-dropping={dropping || undefined} onKeyDownCapture={event => {
        if (event.key !== 'Escape' || !dictationPhase) return
        event.preventDefault(); event.stopPropagation(); cancelDictation()
      }}
        // Files and folders dropped on the message box go with the message, and so do images dragged from the conversation.
        onDragOver={event => { if (tutorial || caseTarget || locked || !carriesFile(event.dataTransfer) && !event.dataTransfer.types.includes('Files')) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDropping(true) }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false) }}
        onDrop={event => {
          setDropping(false)
          if (tutorial || caseTarget || locked) return
          const inChat = draggedFile(event.dataTransfer)
          if (inChat) { event.preventDefault(); void attachToMessage(inChat); return }
          if (!event.dataTransfer.files.length) return
          event.preventDefault()
          void attachTransfer([...event.dataTransfer.files]).catch(attachFailed)
        }}>
        {!tutorial && delivery.notice && <p className="ambio-inbox__notice" role="status">{delivery.notice}</p>}
        {!tutorial && caseTarget && <div className="ambio-inbox__case-context" aria-label="Investigation reply target">
          <span><strong title={caseTarget.name}>{caseTarget.name}</strong><small>{caseAvailable ? 'Reply to the investigating agent, arrives with its next step' : 'Investigation ended or changed, your draft is kept'}</small></span>
          <button type="button" className="ambio-inbox__icon" disabled={sendingCase} aria-label="Return to conversation" title="Return to conversation" onClick={() => { setCaseTarget(null); setError(null); textarea.current?.focus() }}><InboxIcon name="close" size={13} /></button>
        </div>}
        {!tutorial && !caseTarget && fork && currentThreadId === null && <div className="ambio-inbox__attachments"><div className="ambio-inbox__attachment"><span className="ambio-inbox__sheet-icon"><InboxIcon name="fork" size={16} /></span><span><strong title={fork.title}>{fork.title}</strong><small>Forked conversation, sent with your message</small></span><button className="ambio-inbox__icon" type="button" disabled={locked} aria-label="Don't fork" onClick={() => setFork(null)}><InboxIcon name="close" size={13} /></button></div></div>}
        {!tutorial && !caseTarget && (effectiveSheetId || effectiveSelection.length > 0 || codeFitFileIds.length > 0) && <div className="ambio-inbox__attachments" data-images={effectiveSelection.some(ref => attachmentOf(ref)?.kind === 'image') || undefined}>
          {codeFitFileIds.length > 0 && <div className="ambio-inbox__attachment" title="After the agent replies, Ambio checks that the code agrees with where the map puts these files"><span className="ambio-inbox__sheet-icon"><InboxIcon name="check" size={16} /></span><span><strong>Ambio checks the code afterwards</strong><small>{codeFitFileIds.length === 1 ? '1 file' : `${codeFitFileIds.length} files`}</small></span><button className="ambio-inbox__icon" type="button" disabled={locked} aria-label="Don't check the code afterwards" onClick={() => setCodeFitFileIds([])}><InboxIcon name="close" size={13} /></button></div>}
          {effectiveSheetId && <div className="ambio-inbox__attachment" title={attachedSheet ? `${attachedSheet.name}, revision ${attachedSheet.revision}, snapshot and structural comparison included` : 'This sheet is no longer available'}><span className="ambio-inbox__sheet-icon"><InboxIcon name="sheet" size={16} /></span><span><strong>{attachedSheet?.name ?? 'Sheet unavailable'}</strong><small>{attachedSheet?.resolvedAt ? 'Resolved sheet' : attachedSheet ? 'Sheet' : 'Remove attachment'}</small></span><button className="ambio-inbox__icon" type="button" disabled={locked} aria-label="Remove attached sheet" onClick={() => attachSheet(null)}><InboxIcon name="close" size={13} /></button></div>}
          {chips(effectiveSelection, true)}
        </div>}
        <textarea ref={textarea} id="ambio-inbox-note" aria-label="Instruction for your agent" value={tutorial ? (tutorialChat.sent ? '' : TUTORIAL_QUESTION) : sending && startingInThread ? '' : retry.current?.note ?? liveDictation?.value ?? note}
          disabled={tutorial ? tutorialChat.sent : locked || stopping || !!caseTarget && !caseAvailable} readOnly={tutorial || !!dictationPhase} onChange={event => {
          // An edit takes ownership of the visible draft before the final result arrives.
          if (waitingForTranscript) dictation.cancel()
          setNote(event.target.value); setCaret({ at: event.target.selectionStart, typing: true }); setCommandIndex(0); setCommandsDismissed(false)
        }}
          onSelect={event => { const { selectionStart, selectionEnd } = event.currentTarget; if (selectionStart === selectionEnd) setCaret(current => current.at === selectionStart ? current : { at: selectionStart, typing: false }) }}
          // A pasted screenshot or copied files attach; so does a long block of
          // text, which would otherwise bury what the person is asking.
          onPaste={event => {
            if (tutorial || caseTarget || dictationPhase) return
            const files = [...event.clipboardData.files]
            if (files.length) { event.preventDefault(); void attachTransfer(files).catch(attachFailed); return }
            const text = event.clipboardData.getData('text/plain')
            if (!text || !attachesPaste(text)) return
            event.preventDefault()
            void window.ambio.saveAttachment(graph.workspaceId, { kind: 'text', text }).then(item => attachOutside([item]), attachFailed)
          }}
          maxLength={MESSAGE_LIMIT} rows={2} placeholder={waitingForTranscript ? 'Transcribing…' : caseTarget ? (caseAvailable ? 'A question, correction or hint for this investigation…' : 'Your draft is preserved. Return to conversation to continue.') : inProgress ? 'Write a follow-up…' : shown.length || chat.snapshot?.messages.length ? 'Reply, or ask for the next step…' : 'Describe a change or ask a question…'} onKeyDown={event => {
          if (dictationPhase || event.nativeEvent.isComposing || event.keyCode === 229) return
          if (commandsOpen && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setCommandsDismissed(true); return }
          if (commandsOpen && commandRows.length) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              setCommandIndex(index => (Math.min(index, commandRows.length - 1) + (event.key === 'ArrowDown' ? 1 : -1) + commandRows.length) % commandRows.length)
              return
            }
            if (event.key === 'Enter' && !event.shiftKey || event.key === 'Tab' && !event.shiftKey) { event.preventDefault(); chooseCommand(commandRows[Math.min(commandIndex, commandRows.length - 1)]); return }
          }
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit() }
          if (!caseTarget && event.key === '@' && (event.currentTarget.selectionStart === 0 || /\s/.test(note[event.currentTarget.selectionStart - 1]))) { event.preventDefault(); setPickerOpen(true) }
        }} />
        {dictation.error && <div className="ambio-inbox__dictation-error">
          <span role="alert">{dictation.error}</span>
          <button type="button" className="ambio-inbox__icon" aria-label="Dismiss dictation message" title="Dismiss"
            onClick={() => { dictation.dismissError(); textarea.current?.focus() }}><InboxIcon name="close" size={13} /></button>
        </div>}
        {/* Above the whole box, so what is written stays in sight. */}
        {commandsOpen && <div ref={commandsArea} className="ambio-inbox__picker ambio-inbox__commands" role="listbox" aria-label="Commands">
          {commandRows.map((row, index) => <div key={`${row.ambio ? 'ambio' : 'agent'}:${row.name}`} role="presentation">
            {(index === 0 || commandRows[index - 1].ambio !== row.ambio) && <div className="ambio-inbox__picker-label" role="presentation">
              <span>{row.ambio ? 'Ambio' : toChat ? 'Ambio chat' : runHost?.label ?? 'Agent'}</span>
              {index === 0 && <button type="button" className="ambio-inbox__icon" style={{ color: '#e9efe8', padding: 0, width: 14, height: 14, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }} aria-label="Close commands" title="Close commands (Esc)" onClick={() => { setCommandsDismissed(true); textarea.current?.focus() }}><InboxIcon name="close" size={11} /></button>}
            </div>}
            <button type="button" role="option" aria-selected={index === Math.min(commandIndex, commandRows.length - 1)} tabIndex={-1}
              onMouseMove={() => { if (commandIndex !== index) setCommandIndex(index) }} onMouseDown={event => event.preventDefault()} onClick={() => chooseCommand(row)}>
              <span className="ambio-inbox__command-name">{row.token}</span>
              <span><small>{[row.description, row.inputHint].filter(Boolean).join(' — ')}</small></span>
            </button>
          </div>)}
          {connection && <div className="ambio-inbox__command-catalog" role="presentation">
            <span role="status">{commandState === 'loading' ? 'Loading commands…' : commandState === 'failed' ? 'Could not load commands' : !agentMenu.length ? 'No commands available for this connection' : ''}</span>
            <button type="button" disabled={commandState === 'loading'} onClick={() => refreshCommands(value => value + 1)}>Refresh commands</button>
          </div>}
          {!connection && commandHost && <div className="ambio-inbox__command-catalog" role="status">This connection offers Ambio commands.</div>}
        </div>}
        <div className={`ambio-inbox__compose-tools${caseTarget ? ' ambio-inbox__compose-tools--case' : ''}`} data-dictating={!!dictationPhase || undefined}>
          {dictationPhase ? <>
            <DictationWaveform analyser={dictationPhase.status === 'recording' ? dictationPhase.analyser : undefined} />
          </> : <>{!caseTarget && <><div ref={attachmentArea} className="ambio-inbox__attach-anchor">
          <button type="button" className="ambio-inbox__icon" disabled={tutorial || locked} aria-label="Attach context" aria-haspopup="dialog" aria-expanded={pickerOpen} title="Attach a sheet, system, file or function (@)" onClick={() => setPickerOpen(!pickerOpen)}><InboxIcon name="attach" size={18} /></button>
          {pickerOpen && <InboxSheetPicker sheets={sheet.sheets} attachedId={effectiveSheetId} attachedRefs={outgoing} onClose={dismissPicker} onSelect={id => { attachSheet(id); dismissPicker() }}
            onAttach={reference => { setExcluded(current => current.filter(item => item !== reference)); setAttachedCode(current => [...new Set([...current, reference])]); dismissPicker() }}
            onFromComputer={fromComputer} />}
        </div><AgentDeliveryDestination hosts={delivery.hosts} hostId={chosenTeam ? pickedValue : hostId} onChange={chooseDestination} disabled={locked || !!delivery.busy || inProgress}
          teamLead={chosenTeam ? hostId : undefined} onEditTeam={openTeamSettings}
          teams={teamChoices} teamWorking={!!ledSession?.tasks.some(taskPending)}
          connection={toChat && !chosenTeam ? {
            value: selectedConnectionId,
            items: chat.providers.map(provider => ({ value: provider.id, label: provider.auth === 'chatgpt' && chatGPTCount === 1 ? 'ChatGPT' : provider.name })),
            set: selectConnection,
            manage: manageChatConnections,
          } : undefined}
          // Ambio chat, and a team whose lead cannot take this conversation over, start a new one.
          onNewConversation={continuing ? () => { setCaseTarget(null); setThreadId(null); setError(null) } : undefined}
          fixed={tutorial ? { label: 'Tutorial', guideId: 'tutorial', disabled: true } : chatCurrent ? { label: chosenTeam?.name ?? 'Ambio chat', guideId: CHAT_DELIVERY, ...(chosenTeam ? { teamId: chosenTeam.id, clientIds: teamClientIds(chosenTeam, teamClients.usable) } : {}), offersTeams: teamChoices.length > 0 } : undefined}
          access={tutorial ? undefined : agentAccess} model={tutorial ? undefined : agentModel} modelDisabled={locked || inProgress}
          beside={!tutorial && (continuing || chatCurrent) && <>
            <AgentTodosButton key={currentThreadId} list={todos} working={todosWorking} />
            <RunningNowButton key={`running:${currentThreadId}`} team={runningTeam} tasks={backgroundTasks} working={runWorking} />
          </>} /><span>{retry.current && !sending ? 'Send unconfirmed, retry' : !startingInThread && (sending || chat.busy) ? 'Sending…' : ''}</span><TurnOptions plan={planNext} onClearPlan={() => { setPlanNext(false); textarea.current?.focus() }} disabled={locked || inProgress && !hasDraft}
          worktree={where === 'worktree'} onClearWorktree={() => { setWorktreeNext(false); textarea.current?.focus() }} /></>}{caseTarget && <span>{sendingCase ? 'Sending…' : 'Investigation feedback'}</span>}</>}
          <button className="ambio-inbox__dictate" type="button"
            data-transcribing={waitingForTranscript || undefined}
            aria-label={dictationPhase ? 'Finish dictation' : waitingForTranscript ? 'Transcribing dictation' : 'Dictate'}
            title={dictationPhase ? 'Finish dictation' : waitingForTranscript ? 'Transcribing…' : 'Dictate on this device'}
            disabled={waitingForTranscript || !dictation.phase && !canDictate} aria-disabled={dictationPhase?.status === 'starting' || undefined}
            onClick={() => {
              const input = textarea.current
              if (dictationPhase?.status === 'recording') { dictation.finish(); input?.focus() }
              else if (!dictation.phase && input) void dictation.start({ text: input.value, start: input.selectionStart, end: input.selectionEnd })
            }}>
            {waitingForTranscript
              ? <span className="ambio-inbox__dictation-spinner" aria-hidden="true" />
              : <InboxIcon name={dictationPhase ? 'stop' : 'mic'} size={16} />}
          </button>
          <button className="ambio-inbox__send" data-tour-action={tutorial && !tutorialChat.sent || undefined} data-action={stopButton ? 'stop' : 'send'} type={stopButton ? 'button' : 'submit'}
            aria-label={stopButton ? 'Stop' : sendLabel} title={stopButton ? 'Stop this turn' : retry.current ? 'Retry original message' : sendLabel}
            disabled={tutorial ? tutorialChat.sent : stopping || sending || sendingCase || !!delivery.busy || chat.busy || (!stopButton && (!!dictation.phase || !hasDraft || effectiveSelection.length > 100 || (caseTarget ? !caseAvailable : chatUnavailable)))}
            onClick={!tutorial && stopButton ? () => { if (!sendLock.current && !stopping) void stopCurrent() } : undefined}>
            <InboxIcon name={stopButton ? 'stop' : retry.current && !sending ? 'retry' : 'send'} size={stopButton ? 15 : 19} />
          </button>
        </div>
      </form>
      {!tutorial && !caseTarget && effectiveSelection.length > 100 && <small className="ambio-inbox__limit" role="alert">Attach up to 100 canvas items per message.</small>}
    </div>
  </aside>
}

/** What an agent is waiting on: permission for a step, or an answer to its questions. */
function AgentRequestCard({ request, hostLabel }: { request: AgentPermissionRequest; hostLabel?: string }) {
  return request.questions?.length ? <QuestionCard request={request} questions={request.questions} hostLabel={hostLabel} /> : <PermissionCard request={request} hostLabel={hostLabel} />
}

/**
 * An agent is stopped on its own questions. Each takes one of its choices
 * (several, when it allows) or the user's own words; the agent reads the
 * answer as written.
 */
function QuestionCard({ request, questions, hostLabel }: { request: AgentPermissionRequest; questions: AgentQuestion[]; hostLabel?: string }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [own, setOwn] = useState<Record<string, string>>({})
  const answerTo = (question: AgentQuestion) => [...(picked[question.question] ?? []), ...(own[question.question]?.trim() ? [own[question.question].trim()] : [])].join(', ')
  const ready = questions.every(question => answerTo(question))
  const pick = (question: AgentQuestion, label: string) => {
    const current = picked[question.question] ?? []
    if (question.multiSelect) setPicked({ ...picked, [question.question]: current.includes(label) ? current.filter(item => item !== label) : [...current, label] })
    else { setPicked({ ...picked, [question.question]: [label] }); setOwn({ ...own, [question.question]: '' }) }
  }
  return <form className="ambio-inbox__permission ambio-inbox__question" aria-label={`Question: ${questions[0].question}`} onSubmit={event => {
    event.preventDefault()
    if (ready) void decideAgentPermission(request, 'answer', Object.fromEntries(questions.map(question => [question.question, answerTo(question)])))
  }}>
    <strong>{hostLabel ?? 'The agent'} is asking</strong>
    {questions.map((question, index) => <fieldset key={question.question}>
      <legend>{question.header && <span>{question.header}</span>}{question.question}</legend>
      {question.options?.map(option => <label key={option.label} title={option.description}>
        <input type={question.multiSelect ? 'checkbox' : 'radio'} name={`${request.id}:${index}`} checked={(picked[question.question] ?? []).includes(option.label)} onChange={() => pick(question, option.label)} />
        <span>{option.label}{option.description && <small>{option.description}</small>}</span>
      </label>)}
      <input type="text" aria-label={question.options?.length ? `Another answer: ${question.question}` : `Answer: ${question.question}`} placeholder={question.options?.length ? 'Or answer in your own words…' : 'Your answer…'} maxLength={4000}
        value={own[question.question] ?? ''} onChange={event => {
          setOwn({ ...own, [question.question]: event.target.value })
          if (!question.multiSelect && event.target.value) setPicked({ ...picked, [question.question]: [] })
        }} />
    </fieldset>)}
    <div>
      <button type="submit" className="ambio-inbox__permission-allow" disabled={!ready}>Answer</button>
      <button type="button" onClick={() => { void decideAgentPermission(request, 'deny') }}>Don&rsquo;t answer</button>
      <small>It waits for your answer.</small>
    </div>
  </form>
}

/** An agent is stopped on a question; the answer is one press. */
function PermissionCard({ request, hostLabel }: { request: AgentPermissionRequest; hostLabel?: string }) {
  return <section className="ambio-inbox__permission" role="group" aria-label={`Permission request: ${request.title}`}>
    <strong>{hostLabel ?? 'The agent'} is asking: {request.title}</strong>
    {request.detail && <code>{request.detail}</code>}
    <div>
      <button type="button" className="ambio-inbox__permission-allow" onClick={() => { void decideAgentPermission(request, 'allow') }}>Allow</button>
      <button type="button" onClick={() => { void decideAgentPermission(request, 'deny') }}>Don&rsquo;t allow</button>
      <small>It waits for your answer; no answer is a no.</small>
    </div>
  </section>
}

/**
 * What this message does beyond being sent: a plan first (set with /plan, for
 * this message only), and, on a conversation's first turn to an agent Ambio
 * starts, a worktree of its own (GIT_AND_PROJECT_SHAPES stage 4).
 */
function TurnOptions({ plan, onClearPlan, disabled, worktree, onClearWorktree }: { plan: boolean; onClearPlan: () => void; disabled: boolean; worktree: boolean; onClearWorktree: () => void }) {
  if (!plan && !worktree) return null
  return <div className="ambio-inbox__mode">
    {plan && <button type="button" className="ambio-inbox__mode-button" data-on="true" disabled={disabled} onClick={onClearPlan}
      aria-label="Plan first. Remove" title="The agent plans this and waits for your go-ahead before changing anything. Click to send it as an ordinary message.">
      Plan<InboxIcon name="close" size={10} />
    </button>}
    {worktree && <button type="button" className="ambio-inbox__mode-button" data-on="true" disabled={disabled}
      onClick={onClearWorktree} aria-label="Worktree. Remove" title="Start this conversation in its own worktree. Click to use the current checkout.">
      Worktree<InboxIcon name="close" size={10} />
    </button>}
  </div>
}
