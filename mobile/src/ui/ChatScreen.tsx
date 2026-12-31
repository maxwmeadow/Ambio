import { questionAnswers } from '@shared/agentQuestions.ts'
import { MESSAGE_LIMIT } from '@shared/messageLimits.ts'
import { forkedNote } from '@shared/conversationFork.ts'
import { ReplyFiles, type ReplyLookup } from '@shared/remote/client/replyFiles.ts'
import { useReadMarker } from '../remote/useReadMarker'
import { sourceLabel, type SourceRef } from '@shared/remote/explorer.ts'
import { Explorer } from './Explorer'
import { Handoff } from './Handoff'
import { useDraft } from '../remote/useDraft'
import { messageKey, withReply, type Fork, type Message } from '@shared/remote/messages.ts'
import { ConversationSearch, MessageMenu, type MessageAction, type MessageSelection } from './MessageTools'
import { FADE, useTranscript } from './useTranscript'
import { MatchStepper, RevealMatch } from './Marks'
import { useMatches, type WantedMatch } from './useMatches'
import { useOlderTurns } from './useOlderTurns'
import { tap } from './feedback'
import { useAutoFollow, useFollowAction } from '../remote/lookout'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Animated, { useAnimatedKeyboard, useAnimatedStyle } from 'react-native-reanimated'
import { router } from 'expo-router'
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View, type TextInputInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ReviewView } from '@shared/remote/review.ts'
import type { AgentRouteView } from '@shared/remote/routes.ts'
import { remoteCommandCall, type AgentCommandView } from '@shared/agentCommands.ts'
import type { ResumeEntry } from '@shared/agentResume.ts'
import { accessNote, choiceFor, rememberedPatch, startingAgent, type TurnChoice } from '@shared/remote/turnChoice.ts'
import type { TurnState } from '@shared/remote/projection.ts'
import { rememberSent } from '../remote/sentAttachments'
import { useDraftAttachments } from '../remote/attachments'
import { clashLabel } from '@shared/mapClash.ts'
import { useComputers, useConnection, useConversation, useHostParam, useRead, useRequest } from '../remote/connection'
import { agentName, Lookout } from './Artwork'
import { singleQuestion } from '@shared/remote/liveInbox.ts'
import { AnswerRecord, PinnedQuestionCard, QuestionComposer } from './InboxQuestion'
import { useAnswers } from '../remote/inbox'
import { AttentionCard } from './AttentionCard'
import { ChatSkeleton } from './ChatSkeleton'
import { NavigationBar, type MenuAction } from './NavigationBar'
import { Composer } from './Composer'
import { CatchingUp, useLasting } from './CatchingUp'
import { catchingUp } from '@shared/remote/client/remoteClient.ts'
import { ConnectionBanner } from './ConnectionBanner'
import { Icon } from './Icon'
import { ProjectPicker } from './ProjectPicker'
import { RenameSheet } from './RenameSheet'
import { TextAction } from './Button'
import { FirstTurn, TurnView, type FirstRequest } from './TurnView'
import { QueuedMessages } from './QueuedMessages'
import { AgentTodosButton, useAgentTodos } from './AgentTodos'
import { type SavedNoteActions, useMayEdit, useReloadOnReturn, useSavedNotes } from './Memory'
import { RunningNowButton, taskEndWords, useBackgroundTasks } from './RunningNow'
import { ContextGauge } from './ContextGauge'
import { isTaskWake, taskRunning } from '@shared/backgroundTasks.ts'
import { TeamTaskLine, useTeam } from './Team'
import { AttachImage } from './ImageMenu'
import { CHAT_DELIVERY } from '@shared/agentDelivery.ts'
import { delegationLive, delegationOrder, delegationsByTurn } from '@shared/teamTasks.ts'
import { nextTurn, remoteWorkItems, tasksReturned } from '@shared/turnPresentation.ts'
import { FinishedTasks, LoadStep } from './TurnActivity'
import { OpenConversation } from './TurnNotice'
import { agentsFor, continuesConversation, leavesTeam, runClient, waitsForTeam } from '@shared/remote/teams.ts'
import { type, usePalette } from './theme'

type InitialModel = Pick<TurnChoice, 'model' | 'thinking'>

/**
 * The turn's choices for one agent: what the screen started from, then what
 * the person changed. A change is remembered on the computer, so the desktop
 * and the next conversation start from it.
 */
function useTurnChoice(agent: AgentRouteView | undefined, last: TurnState | undefined, initial?: InitialModel) {
  const { preferences, savePreferences } = useConnection()
  const [own, setOwn] = useState<TurnChoice>()
  const previous = last ? { model: last.model, thinking: last.thinking, access: last.access } : initial
  // A new chat can open before the host saves its model, including an explicit agent default.
  const defaults = initial?.model === '' ? { ...preferences, models: {} } : preferences
  const choice = own && own.client === agent?.client ? own : agent ? choiceFor(agent, defaults, previous) : undefined
  const change = (update: Partial<TurnChoice>) => {
    if (!choice) return
    const next = { ...choice, ...update }
    setOwn(next)
    const patch = rememberedPatch(next, update)
    if (Object.keys(patch).length) void savePreferences(patch).catch(() => { /* kept on this phone for this conversation */ })
  }
  return { choice, change, setOwn }
}

/**
 * One conversation as a chat, new or open: the turns, what the agent waits
 * on, what it changed, and the composer. A new conversation is the same
 * screen with no turns yet; its first message creates it on the computer.
 */
export function ChatScreen({ answerId, workspaceId: initialWorkspace, conversationId: initialConversation, client: wantedClient, initialModel, fork: initialFork, match }: {
  /** The match a search result opened this conversation for. */
  match?: WantedMatch
  answerId?: string
  fork?: Fork & { source: string; title?: string }
  workspaceId?: string; conversationId?: string; client?: string; initialModel?: InitialModel
}) {
  const { client: remote, paired, status, reach, agents: offered, agentsProblem, routesLoaded, preferences, savePreferences, refreshPreferences } = useConnection()
  // Keep the same screen and input mounted across send, acknowledgement and the first subscription.
  const [created, setCreated] = useState<{ workspaceId: string; conversationId: string }>()
  const [first, setFirst] = useState<{ request: FirstRequest; client: string }>()
  const conversationId = created?.conversationId ?? initialConversation
  const fork = conversationId ? undefined : initialFork
  const { run, busy, error } = useRequest()
  const hostParam = useHostParam()
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const transcript = useTranscript()
  const [selected, setSelected] = useState<MessageSelection>()
  const [explorer, setExplorer] = useState<{ source?: SourceRef }>()
  const [handoff, setHandoff] = useState(false)
  const [search, setSearch] = useState(false)
  const input = useRef<TextInputInstance>(null)
  const projects = paired?.grants.projects ?? []
  const [draftProject, setDraftProject] = useState(initialWorkspace ?? projects[0]?.id)
  const [pickingProject, setPickingProject] = useState(false)
  const [draftClient, setDraftClient] = useState(wantedClient)
  const [renaming, setRenaming] = useState(false)
  const [space, setSpace] = useState(500)
  const isNew = !conversationId && !first
  const paper = isNew ? palette.background : palette.chat
  const sendingFirst = !!first && !conversationId
  const requestedProject = draftProject ?? projects[0]?.id
  const workspaceId = conversationId ? created?.workspaceId ?? initialWorkspace ?? '' : projects.find(item => item.id === requestedProject)?.id ?? ''
  const view = useConversation(workspaceId, conversationId ?? '')
  const { state, stale, refused } = view
  // The list may already know more than what this phone kept, such as that the turn has ended.
  const phase = view.listed?.status ?? state?.summary.status
  const behind = !!state && catchingUp(view)
  const updating = useLasting(behind)
  const draft = useDraft(paired?.host.id ?? '', workspaceId, conversationId,
    fork && { id: fork.source + ':' + messageKey(fork.point), initial: fork.initial })
  const { text, setText, reply, file: attachedFile, clashes } = draft
  const outgoing = useMemo(() => {
    const message = withReply(text, reply)
    return attachedFile ? message + '\n\nFile: `' + sourceLabel(attachedFile) + '`' : message
  }, [text, reply, attachedFile])
  const focus = () => requestAnimationFrame(() => input.current?.focus())
  const respond = ({ text: quoted, author }: Message) => {
    draft.update({ text, file: attachedFile, clashes, reply: { author, text: quoted } })
    focus()
  }
  // Keep the turn props stable while the composer is edited. A later swipe
  // must still preserve the very latest text.
  const response = useRef(respond)
  response.current = respond
  const messageActions = useMemo(() => ({
    menu: setSelected, reply: paired?.grants.converse && !busy ? (message: Message) => response.current(message) : undefined, target: transcript.target,
  }), [paired?.grants.converse, busy, transcript.target])
  const act = (message: Message, action: MessageAction) => {
    if (action === 'fork') {
      router.push({ pathname: '/new', params: { ...hostParam, workspaceId, source: conversationId, point: messageKey(message) } })
    } else if (action === 'reply') respond(message)
    else {
      setText(text ? text + '\n\n' + message.text : message.text)
      focus()
    }
  }
  // A new conversation may start in any computer's project; choosing one elsewhere moves the screen to that computer.
  const { computers, setActive } = useComputers()
  const elsewhere = computers.filter(item => item.paired.host.id !== paired?.host.id && item.paired.grants.converse)
  const projectOptions = [paired, ...elsewhere.map(item => item.paired)].flatMap(computer => computer ? computer.grants.projects.map(item => ({
    value: `${computer.host.id}/${item.id}`, label: item.name,
    ...(elsewhere.length ? { detail: computer.host.name } : {}),
  })) : [])
  // One project is still a choice: the picker also adds another.
  const canPickProject = !fork && (projectOptions.length > 0 || !!paired?.grants.converse)
  const chooseProject = (value: string) => {
    const at = value.indexOf('/')
    const hostId = value.slice(0, at)
    const id = value.slice(at + 1)
    if (hostId === paired?.host.id) setDraftProject(id)
    else router.setParams({ host: hostId, workspaceId: id })
  }
  const [answering, setAnswering] = useState(answerId)
  const receipts = useAnswers(remote)
  const request = state?.attention.find(item => item.id === answering && item.workspaceId === workspaceId && singleQuestion(item))
  // Never retarget the answer box at a later request or use the ordinary message draft.
  const custom = paired?.grants.approve && request && (!request.conversationId || request.conversationId === conversationId) ? request : undefined
  useEffect(() => {
    if (answering && state && !stale && !custom) setAnswering(undefined)
  }, [answering, state, stale, custom])
  // The turns on screen. Everything this phone has of the conversation is in `state`.
  const older = useOlderTurns(conversationId, state)
  const { turns } = older
  transcript.nearTop.current = older.before && !older.failed ? older.more : undefined
  // Answers sent from here that the conversation does not hold yet: the agent has not read them.
  const heard = new Set((state?.turns ?? []).flatMap(turn => [turn.request.text, ...turn.items.flatMap(item => item.kind === 'sent' ? item.text : [])]).flatMap(text => questionAnswers(text) ?? []).map(answer => answer.id))
  const unread = receipts?.filter(entry => entry.pinned && entry.conversationId === conversationId && !heard.has(entry.id)) ?? []
  const goToTurn = useCallback((id: string) => {
    // Its place is known once the transcript is laid out.
    setTimeout(() => transcript.jump({ id, side: 'prompt', author: '', text: '' }), 300)
  }, [])
  const wantedTurn = match?.turnId
  useEffect(() => {
    if (wantedTurn && state && !stale) older.show(wantedTurn)
  }, [wantedTurn, !!state && !stale])
  // A message found in turns not drawn yet is gone to once they are.
  const [target, setTarget] = useState<Message>()
  const goTo = (message: Message) => {
    if (turns.some(turn => turn.id === message.id)) return transcript.jump(message)
    setTarget(message)
    older.show(message.id)
  }
  const drawn = !!target && turns.some(turn => turn.id === target.id)
  useEffect(() => {
    if (!drawn || !target) return
    const timer = setTimeout(() => { transcript.jump(target); setTarget(undefined) }, 300)
    return () => clearTimeout(timer)
  }, [drawn, target])
  const stateNow = useRef(state)
  stateNow.current = state
  const loadStep = useCallback(async (itemId: string) => {
    const turn = stateNow.current?.turns.find(item => item.items.some(step => step.id === itemId))
    if (!remote || !conversationId || !turn) throw new Error('Not connected to your computer.')
    await remote.loadItem(conversationId, turn.id, itemId)
  }, [remote, conversationId])
  const matches = useMatches(match, turns, !!state && !stale, goToTurn)
  const last = turns.at(-1)
  const opening = !last ? first : undefined
  useEffect(() => {
    if (first && last) setFirst(undefined)
  }, [first, last])
  const agents = useMemo(() => agentsFor(offered, state?.summary), [offered, state?.summary.client, state?.summary.team])
  // The team or agent chosen for this conversation, until the computer says it has it.
  const [joining, setJoining] = useState<string>()
  const has = state?.summary.team ? `team:${state.summary.team.id}` : state?.summary.client ?? first?.client
  const taking = agents.find(item => item.client === joining)
  const agent = isNew ? startingAgent(agents, preferences, draftClient) : taking ?? agents.find(item => item.client === has)
  // It has it now, so a later change on the computer shows here too.
  useEffect(() => { if (state && joining === has) setJoining(undefined) }, [!!state, joining, has])
  const client = isNew ? agent?.client : state?.summary.client ?? first?.client
  const commandClient = agent && runClient(agent, state?.summary)
  const { choice, change, setOwn } = useTurnChoice(agent, isNew ? undefined : last,
    !last && client === wantedClient ? initialModel : undefined)
  const attachments = useDraftAttachments(workspaceId)
  const commands = useRead<AgentCommandView[]>('commands.list', { workspaceId, client: commandClient, ...(conversationId ? { conversationId } : {}) },
    `${workspaceId}:${commandClient}:${conversationId ?? ''}`, !!workspaceId && !!commandClient && !!paired?.grants.converse)
  const working = !!opening || (!!state && phase !== 'idle')
  const online = status.kind === 'online'
  // Past the relay allowance: reading, stopping and deciding still work; new messages wait.
  const paused = status.kind === 'online' ? status.paused : undefined
  const canConverse = !!paired?.grants.converse
  const canAttach = canConverse && !!workspaceId && !!agent && agent.client !== CHAT_DELIVERY
  const project = projects.find(item => item.id === workspaceId)?.name ?? (isNew && canPickProject ? 'Choose a project' : 'Project unavailable')
  const host = paired?.host.name ?? 'your computer'

  // Both agent settings and the desktop's list of available teams may change.
  useEffect(() => { refreshPreferences() }, [refreshPreferences])

  // What the conversation changed, read again whenever a turn ends.
  // Turns not read yet have all ended, so reading them changes neither count.
  const count = (state?.earlier ?? 0) + (state?.turns.length ?? 0)
  const ended = (state?.earlier ?? 0) + (state?.turns.filter(turn => turn.ended).length ?? 0)
  const { saved, reload: reloadSaved } = useSavedNotes(isNew ? undefined : workspaceId, isNew ? undefined : conversationId ?? undefined, ended)
  useReloadOnReturn(reloadSaved)
  const mayEdit = useMayEdit()
  const tasks = useBackgroundTasks(isNew ? undefined : workspaceId, isNew ? undefined : conversationId ?? undefined, ended, working)
  const team = useTeam(isNew ? undefined : workspaceId, isNew ? undefined : conversationId ?? undefined, ended, working)
  // Each delegation is in the turn's work where it came back, or, until then, under the turn that handed it out.
  const finishedTasks = useMemo(() => {
    const done = new Map((team?.tasks ?? []).filter(task => !delegationLive(task)).map(task => [task.id, task]))
    return { ids: new Set(done.keys()), line: (id: string) => { const task = done.get(id); return task && workspaceId ? <TeamTaskLine task={task} workspaceId={workspaceId} /> : null } }
  }, [team?.tasks, workspaceId])
  const handed = useMemo(() => delegationsByTurn(team?.tasks ?? [], turns.map(turn => ({
    at: turn.at, returned: new Set([...tasksReturned(remoteWorkItems(turn.items), finishedTasks.ids).values()].flat()),
  })), older.before > 0), [team?.tasks, turns, finishedTasks, older.before > 0])
  const todos = useAgentTodos(isNew ? undefined : workspaceId, isNew ? undefined : conversationId ?? undefined, count, ended, working)
  // Each running task shows on the turn that started it; an ended one is a note after the turn it ended in.
  const taskViews = useMemo(() => {
    const running = new Map<string, { count: number; steps: Set<string> }>()
    const notes = new Map<string, string[]>()
    const latest = turns.at(-1)?.id
    for (const task of tasks) {
      if (taskRunning(task)) {
        const id = turns.some(turn => turn.id === task.origin) ? task.origin! : latest
        if (!id) continue
        const view = running.get(id) ?? { count: 0, steps: new Set<string>() }
        view.count++
        if (task.step) view.steps.add(task.step)
        running.set(id, view)
        continue
      }
      const endedAt = task.endedAt ?? 0
      const index = turns.findLastIndex(turn => turn.at <= endedAt)
      const turn = turns[index]
      if (!turn?.ended || endedAt <= turn.ended.at || isTaskWake(turns[index + 1]?.request.text)) continue
      notes.set(turn.id, [...notes.get(turn.id) ?? [], taskEndWords(task)])
    }
    return { running, notes }
  }, [tasks, turns])
  const review = useRead<ReviewView>('review.open', { conversationId }, `${conversationId}:${ended}`, !isNew && ended > 0)

  // A file a reply names opens its change when this conversation changed it.
  const lookup = useMemo(() => remote && conversationId ? new ReplyFiles((text, more) =>
    remote.request<ReplyLookup>('files.resolve', { conversationId, text, ...(more.length ? { more } : {}) })) : undefined,
    [remote, conversationId])
  useEffect(() => {
    lookup?.setOnline(online && !stale)
    return () => lookup?.setOnline(false)
  }, [lookup, online, stale])
  // Updating review metadata must not render every completed turn again.
  // The latest change is only needed when somebody actually opens a link.
  const changed = useRef(review.data?.files)
  changed.current = review.data?.files
  const fileLinks = useMemo(() => conversationId ? {
    opens: () => true,
    open: ({ relPath, line, endLine }: { relPath: string; line?: number; endLine?: number }) => {
      const file = changed.current?.find(item => item.path === relPath)
      if (!file) { setExplorer({ source: { relPath, lineStart: line, lineEnd: endLine } }); return }
      router.push({ pathname: '/review/[workspaceId]/[conversationId]/file', params: { ...hostParam, workspaceId, conversationId, path: relPath, ...(file?.previousPath ? { previousPath: file.previousPath } : {}) } })
    },
  } : undefined, [conversationId, workspaceId, paired?.host.id])
  // A conversation that ran out of usage, and when Ambio continues it.
  const waiting = useRead<ResumeEntry[]>('resume.list', {}, `${conversationId}:${ended}`, !!conversationId)
  const resume = waiting.data?.find(entry => entry.threadId === conversationId)
  const resumeAct = async (op: 'resume.now' | 'resume.cancel') => {
    if (!resume) return
    tap()
    if (await run(op, { id: resume.id })) waiting.reload()
  }
  // Stable, so completed turns do not draw again.
  const savedActions = useMemo<SavedNoteActions>(() => ({
    busy,
    open: (turn, note) => router.push({ pathname: '/memory/[workspaceId]/note', params: { ...hostParam, workspaceId: workspaceId!, clientId: turn.clientId, noteId: note.id, ...(conversationId ? { conversationId } : {}) } }),
    ...(mayEdit && online ? { undo: (turn, note) => { tap(); void run('memory.undo', { workspaceId, run: turn.run, noteId: note.id }).then(done => { if (done) reloadSaved() }) } } : {}),
  }), [busy, mayEdit, online, run, reloadSaved, workspaceId, paired?.host.id])
  const openConversation = (id: string) => router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { ...hostParam, workspaceId: workspaceId!, conversationId: id } })
  const conversations = { open: openConversation, here: conversationId }
  const openReview = () => router.push({ pathname: '/review/[workspaceId]/[conversationId]', params: { ...hostParam, workspaceId, conversationId: conversationId! } })
  const switchAgent = (next: TurnChoice) => {
    const target = agents.find(item => item.client === next.client)
    if (!target) return
    const same = next.client === choice?.client
    const before = same ? choice : choiceFor(target, preferences)
    if (next.model !== before?.model || next.thinking !== before?.thinking) {
      const patch = rememberedPatch(next, { model: next.model, thinking: next.thinking })
      void savePreferences(patch).catch(() => { /* keep the selection in the draft */ })
    }
    if (isNew || same || (state && continuesConversation(target, { ...state.summary, model: last?.model }))) {
      if (isNew) setDraftClient(next.client)
      else if (!same) setJoining(next.client === has ? undefined : next.client)
      setOwn(next)
      return
    }
    router.push({ pathname: '/new', params: { ...hostParam, workspaceId, client: next.client,
      model: next.model ?? '', thinking: next.thinking ?? '' } })
  }

  const sent = () => {
    draft.sent()
    transcript.latest()
  }
  const send = async (sending: TurnChoice) => {
    const { model, thinking, access, plan, where } = sending
    const command = fork || reply || attachedFile || clashes?.length ? undefined : remoteCommandCall(text.trim(), commands.data ?? [], commandClient ?? sending.client)
    const body = fork ? forkedNote(fork.transcript, outgoing) : outgoing
    if (body.length > 100_000) {
      Alert.alert('Message too long', fork ? 'This fork exceeds the message limit. Try an earlier message or quote just the part you need.' : 'Shorten your message or quote before sending.')
      return
    }
    tap()
    if (isNew) {
      // Keep the actual draft intact until acknowledgement so a rejection restores it, including its uploads.
      setFirst({ client: sending.client, request: {
        text: body, plan,
        attachments: [...attachments.items.map(({ kind, name, uri }) => ({ kind, label: name, uri })), ...(clashes ?? []).map(reference => ({ kind: 'clash' as const, label: clashLabel(reference), uri: '' }))],
      } })
    }
    const result = await run<{ conversationId: string; turnId?: string }>('send', {
      workspaceId, text: body, client: sending.client, plan,
      ...(attachments.ready.length ? { attachments: attachments.ready } : {}),
      ...(clashes?.length ? { clashes } : {}),
      ...(command ? { command } : {}),
      ...(conversationId ? { conversationId } : {}), ...(!isNew && leavesTeam(sending.client, state?.summary) ? { leaveTeam: true } : {}),
      ...(model ? { model } : {}), ...(thinking ? { thinking } : {}), ...(access ? { access } : {}), ...(isNew && where ? { where } : {}),
    })
    if (!result) {
      if (isNew) setFirst(undefined)
      return
    }
    if (remote && result.turnId) rememberSent(remote, result.conversationId, result.turnId, attachments.items.filter(item => item.state === 'ready'))
    sent()
    attachments.clear()
    if (isNew) {
      // Carry over the exact settings sent, including access chosen on the way to Send.
      setOwn({ client: sending.client, model, thinking, access, plan: false })
      void savePreferences({ lastClient: sending.client }).catch(() => {})
      // The next new conversation starts on this computer too.
      if (paired) setActive(paired.host.id)
      if (agent?.team?.leadSeat) setJoining(sending.client)
      setCreated({ workspaceId, conversationId: result.conversationId })
    } else change({ plan: false })
  }

  // While the agent works: into the turn, or for when it ends.
  const steer = async () => {
    tap()
    if (await run('steer', { conversationId, text: outgoing })) sent()
  }
  const queue = async (sending: TurnChoice) => {
    const { model, thinking, access, plan } = sending
    const command = fork || reply || attachedFile || clashes?.length ? undefined : remoteCommandCall(text.trim(), commands.data ?? [], commandClient ?? sending.client)
    tap()
    const result = await run('queue', {
      workspaceId, conversationId, text: outgoing, client: sending.client, plan,
      ...(leavesTeam(sending.client, state?.summary) ? { leaveTeam: true } : {}),
      ...(attachments.ready.length ? { attachments: attachments.ready } : {}),
      ...(clashes?.length ? { clashes } : {}),
      ...(command ? { command } : {}),
      ...(model ? { model } : {}), ...(thinking ? { thinking } : {}), ...(access ? { access } : {}),
    })
    if (!result) return
    sent()
    attachments.clear()
    change({ plan: false })
  }
  const queued = state?.summary.queued ?? []

  const marker = useReadMarker(conversationId, state, stale, !!explorer || handoff || search || renaming || !!selected, transcript.away)

  const summary = state?.summary ?? (conversationId ? remote?.feedSummary(workspaceId, conversationId) : undefined)
  // Only the list says which session started one, or which lead handed it out.
  const listed = conversationId ? remote?.feedSummary(workspaceId, conversationId) : undefined
  const parentId = listed?.delegation?.leadId ?? listed?.parentId
  const parent = parentId ? remote?.feedSummary(workspaceId, parentId) : undefined
  const title = isNew && fork ? 'Fork conversation' : isNew ? 'New conversation' : summary?.title || 'Conversation'
  const loading = !!conversationId && !state && !opening && !refused && online
  const loadingAgents = online && !routesLoaded && !agents.length && !agentsProblem
  // The message box rides the keyboard frame by frame, on the UI thread, instead of catching up after it.
  const keyboard = useAnimatedKeyboard()
  const keyboardRoom = useAnimatedStyle(() => ({ paddingBottom: keyboard.height.value }))
  const footerRoom = useAnimatedStyle(() => ({ paddingBottom: Math.max(Math.max(insets.bottom, 10) - keyboard.height.value, 10) }))
  const follow = useFollowAction(state, stale)
  useAutoFollow(state, stale)
  const actions: MenuAction[] = [
    ...follow,
    ...(canConverse ? [{ label: 'Continue on desktop', icon: 'computer' as const, onPress: () => setHandoff(true) }] : []),
    { label: 'New conversation', icon: 'new', onPress: () => router.push({ pathname: '/new', params: { ...hostParam, workspaceId } }) },
    ...(turns.length ? [{ label: 'Find in conversation', icon: 'search' as const, onPress: () => setSearch(true) }] : []),
    ...(canConverse && online && state ? [{ label: 'Rename', icon: 'rename' as const, onPress: () => setRenaming(true) }] : []),
    ...(ended ? [{ label: 'Review changes', icon: 'changes' as const, onPress: openReview }] : []),
    ...(workspaceId ? [{ label: 'Memory', icon: 'document' as const, onPress: () => router.push({ pathname: '/memory/[workspaceId]', params: { ...hostParam, workspaceId, ...(conversationId ? { conversationId } : {}) } }) }] : []),
  ]
  const destination = conversationId && canConverse ? { conversationId, project, title } : undefined
  const subtitle = isNew && fork ? project : isNew ? host : computers.length > 1 ? `${project} on ${host}` : project

  return (
    <Animated.View style={[styles.screen, { backgroundColor: paper }, keyboardRoom]}>
      <NavigationBar title={title} subtitle={subtitle} actions={conversationId ? actions : undefined}
        onExplore={workspaceId && !sendingFirst ? () => setExplorer({}) : undefined}
        parent={parent && { title: parent.title || 'Conversation', onPress: () => openConversation(parent.id) }}
        beside={state?.summary.context && <ContextGauge context={state.summary.context} agent={agentName(state.summary.client)} />} />
      {isNew ? (
        <View style={styles.empty} onLayout={event => setSpace(event.nativeEvent.layout.height)}>
          <ConnectionBanner reach={reach} />
          <View style={styles.welcome}>
            {fork ? <>
              {space >= 205 && <View style={[styles.origin, { borderColor: palette.line }]}>
                <View style={styles.originLabel}>
                  <Icon name="thread" color={palette.muted} size={15} />
                  <Text numberOfLines={1} style={[type.small, { flex: 1, color: palette.muted }]}>{fork.title || 'Original conversation'}</Text>
                </View>
                <Text numberOfLines={space >= 290 ? 3 : 1} style={[type.body, { color: palette.ink }]}>{fork.point.text}</Text>
              </View>}
              <View style={styles.branch}>
                <Icon name="fork" color={palette.accent} size={20} />
                <Text style={[type.heading, { color: palette.accent }]}>{fork.point.side === 'prompt' ? 'Edit your prompt' : 'Continue from this reply'}</Text>
              </View>
              {space >= 130 && <Text style={[type.small, styles.excerpt, { color: palette.muted }]}>{!fork.transcript
                ? 'Sending starts a new conversation.'
                : fork.point.side === 'prompt' ? 'Your new conversation keeps the messages before this prompt.' : 'Your new conversation includes everything through this reply.'}</Text>}
            </> : <>
              {space >= 290 && <Lookout miniature />}
              {space >= 138 && <Text accessibilityRole="header" style={[type.title, styles.prompt, { color: palette.ink }]}>What’s next?</Text>}
              <Pressable accessibilityRole={canPickProject ? 'button' : undefined}
                accessibilityLabel={canPickProject ? `Choose project, ${project}` : undefined}
                disabled={!canPickProject} onPress={() => setPickingProject(true)}
                style={({ pressed }) => [styles.projectCard, { opacity: pressed ? 0.65 : 1 }]}>
                <Icon name="folder" color={palette.accent} size={19} />
                <Text numberOfLines={2} style={[type.heading, styles.projectTitle, { color: palette.accent }]}>{project}</Text>
                {canPickProject && <Icon name="down" color={palette.accent} size={16} />}
              </Pressable>
            </>}
            {!agent && online && !loadingAgents && <Text style={[type.body, { color: palette.muted, textAlign: 'center' }]}>
              {agentsProblem ?? 'No agents are available on this computer.'}
            </Text>}
          </View>
          <View style={styles.balance} />
        </View>
      ) : (
        <View style={styles.screen}>
          <ScrollView {...transcript.props} style={styles.screen} contentInsetAdjustmentBehavior="never" keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.content}>
            {/* One child, so what is being read is never held in place by it (useTranscript). */}
            <View collapsable={false} style={styles.above}>
              <View ref={transcript.origin} collapsable={false} style={styles.top} />
              <ConnectionBanner reach={reach} stale={!!state && stale} />
              {!!refused && <Text accessibilityRole="alert" style={[type.small, { color: palette.muted }]}>{refused.message}</Text>}
              {older.before > 0 && <View style={styles.older}>
                {older.failed || !online ? <TextAction label="Load older messages" quiet onPress={older.more} />
                  : <ActivityIndicator accessibilityLabel="Loading older messages" color={palette.muted} />}
              </View>}
            </View>
            {loading && <ChatSkeleton />}
            {opening && <FirstTurn {...opening} accepted={!!conversationId} />}
            {state && <AttachImage.Provider value={canAttach ? attachments.addImage : undefined}><RevealMatch.Provider value={transcript.reveal}><OpenConversation.Provider value={conversations}><FinishedTasks.Provider value={finishedTasks}><LoadStep.Provider value={loadStep}>
              {turns.map((turn, index) => <Fragment key={turn.id}><TurnView turn={turn} index={older.before + index} old={!turn.ended && (updating || (behind && phase === 'idle'))} compacting={!turn.ended && state.summary.context?.compacting} marks={matches.marksOf(turn.id)} background={taskViews.running.get(turn.id)} notes={taskViews.notes.get(turn.id)} saved={saved?.find(item => item.turnId === turn.id)} savedActions={savedActions} marker={marker?.id === turn.id ? marker.before : undefined} receipts={receipts} record={transcript.record}
                waiting={turn === last && state.attention.some(item => !item.pinned && (item.kind === 'permission' || item.kind === 'question'))}
                actions={messageActions} conversationId={conversationId} files={fileLinks} lookup={lookup}
                next={nextTurn(index + 1 < turns.length, turns[index + 1]?.ended?.failure)}
                resume={turn === last && turn.ended?.failure?.class === 'usage_limit' ? resume : undefined} />
                {handed[index]?.map(task => <TeamTaskLine key={task.id} task={task} workspaceId={workspaceId} />)}
              </Fragment>)}
              {!!resume && !working && last?.ended?.failure?.class === 'usage_limit' && !!paired?.grants.converse && (
                <View style={styles.resume}>
                  <TextAction label="Continue now" disabled={busy || !online || !!paused} onPress={() => { void resumeAct('resume.now') }} />
                  {resume.state === 'scheduled' && <TextAction label="Cancel" quiet disabled={busy || !online} onPress={() => { void resumeAct('resume.cancel') }} />}
                </View>
              )}
              {state.attention.filter(item => item.kind === 'permission' || item.kind === 'question').map(attention => (
                attention === custom
                ? <Text key={attention.id} selectable style={{ color: palette.ink, fontSize: 17, lineHeight: 24 }}>{singleQuestion(attention)?.question}</Text>
                : attention.pinned && conversationId && singleQuestion(attention) && paired?.grants.approve
                ? <PinnedQuestionCard key={attention.id} request={attention} conversationId={conversationId} client={client ?? ''} write={() => setAnswering(attention.id)} />
                : <AttentionCard key={attention.id} attention={attention} busy={busy} canAnswer={!!paired?.grants.approve && online && !stale}
                  onDecide={allow => { void run('decide', { conversationId, attentionId: attention.id, allow, ...(attention.requestHash ? { requestHash: attention.requestHash } : {}) }) }}
                  onAnswer={answers => { void run('answer', { conversationId, attentionId: attention.id, answers }) }} />
              ))}
              {unread.map(entry => <AnswerRecord key={entry.id} received={false} agent={agentName(client ?? '')}
                answer={{ id: entry.id, question: entry.question, answer: entry.text, ...entry.pinned }} />)}
            </LoadStep.Provider></FinishedTasks.Provider></OpenConversation.Provider></RevealMatch.Provider></AttachImage.Provider>}
          </ScrollView>
          {/* What scrolls under the header fades out instead of being cut off. */}
          <View pointerEvents="none" style={[styles.fade, { experimental_backgroundImage: `linear-gradient(to bottom, ${paper}, ${paper}cc 35%, ${paper}00)` }]} />
          {updating && !matches.total && <CatchingUp reach={reach} />}
          {matches.total > 0 && <MatchStepper index={matches.index} total={matches.total} step={matches.step} onClose={matches.close} />}
          {transcript.away && <Pressable accessibilityRole="button" accessibilityLabel="Jump to latest" onPress={() => { tap(); transcript.latest() }}
            style={({ pressed }) => [styles.latest, { borderColor: palette.line, backgroundColor: pressed ? palette.accentSoft : palette.raised }]}>
            <Icon name="latest" color={palette.accent} size={19} />
          </Pressable>}
        </View>
      )}
      {selected && <MessageMenu selection={selected} canWrite={canConverse && !busy} onClose={() => setSelected(undefined)} choose={action => act(selected.message, action)} />}
      {search && <ConversationSearch turns={state?.turns ?? []} earlier={state?.earlier ?? 0} readAll={older.readAll} onClose={() => setSearch(false)} jump={goTo} />}
      <Animated.View style={[styles.footer, footerRoom]}>
        {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
        {custom && conversationId && client
          ? <QuestionComposer key={custom.id} request={custom} conversationId={conversationId} client={client}
              turnId={state?.summary.activeTurnId ?? undefined} model={agent?.models.find(model => model.id === last?.model)?.label ?? last?.model} stale={stale}
              close={() => setAnswering(undefined)} />
          : <>
            {!isNew && canConverse && (
              <QueuedMessages queued={queued} busy={busy || !online}
                canSendNow={item => !working || (!!agent?.canSteer && !item.attachments?.length && phase === 'running')}
                onSendNow={item => { tap(); void run('queue.send', { conversationId, queueId: item.id }) }}
                onRemove={item => { void run('unqueue', { conversationId, queueId: item.id }) }} />
            )}
            {!sendingFirst && canConverse && clashes?.map(reference => <View key={reference} style={[styles.reply, { borderColor: palette.accent }]}>
              <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40 }}>
                <Icon name="branch" color={palette.accent} />
                <Text numberOfLines={1} style={[type.small, { flex: 1, color: palette.accent }]}>{clashLabel(reference)}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Remove map clash" disabled={busy} style={styles.cancel}
                onPress={() => { const left = clashes.filter(item => item !== reference); draft.update({ text, reply, file: attachedFile, ...(left.length ? { clashes: left } : {}) }) }}>
                <Icon name="close" size={14} color={palette.muted} />
              </Pressable>
            </View>)}
            {!sendingFirst && attachedFile && canConverse && <View style={[styles.reply, { borderColor: palette.accent }]}>
              <Pressable accessibilityRole="button" style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40 }}
                onPress={() => setExplorer({ source: attachedFile })}>
                <Icon name="code" color={palette.accent} />
                <Text numberOfLines={1} ellipsizeMode="head" style={[type.small, { flex: 1, color: palette.accent }]}>{sourceLabel(attachedFile)}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Remove file reference" disabled={busy} onPress={() => draft.update({ text, reply, clashes })} style={styles.cancel}>
                <Icon name="close" size={14} color={palette.muted} />
              </Pressable>
            </View>}
            {!sendingFirst && reply && canConverse && <View style={[styles.reply, { borderColor: palette.accent }]}>
              <View style={{ flex: 1 }}>
                <Text style={[type.small, { color: palette.accent }]}>{reply.author === 'You' ? 'Replying to yourself' : 'Replying to ' + reply.author}</Text>
                <Text numberOfLines={1} style={[type.small, { color: palette.muted }]}>{reply.text}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Remove reply" disabled={busy} onPress={() => draft.update({ text, file: attachedFile, clashes })} style={styles.cancel}>
                <Icon name="close" size={14} color={palette.muted} />
              </Pressable>
            </View>}
            {!canConverse ? <Text style={[type.small, { color: palette.muted, textAlign: 'center' }]}>This phone may follow conversations but not send to them.</Text>
              : loading || (loadingAgents && !opening) ? <ChatSkeleton composer />
              : !isNew && !opening && agentsProblem ? <Text style={[type.small, { color: palette.warning }]}>{agentsProblem}</Text>
              : (
                <Composer inputRef={input} agents={agents} choice={choice} onChange={change} onAgent={switchAgent} continues={isNew || !state ? undefined : item => continuesConversation(item, { ...state.summary, model: last?.model })} waits={item => waitsForTeam(item.client, state?.summary)}
                  text={sendingFirst ? '' : text} onText={setText} onSend={sending => { void send(sending) }}
                  working={working} onSteer={outgoing.length <= MESSAGE_LIMIT && !clashes?.length ? () => { void steer() } : undefined} onQueue={sending => { void queue(sending) }} onStop={!conversationId || phase === 'stopping' ? undefined : () => { tap(); void run('stop', { conversationId }) }}
                  busy={busy} disabled={!online || !!paused || !agent || !workspaceId || !!opening} isNew={isNew}
                  placeholder={paused ? `Relay paused until ${new Date(paused.until).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}` : isNew ? (agent ? `Message ${agent.team ? agent.label : agentName(agent.client)}` : 'What should the agent do?') : working ? (agent?.canSteer ? 'Message the agent while it works' : 'Queue a message for when it finishes') : agent ? `Message ${agent.team ? agent.label : agentName(agent.client)}` : `Work on ${host}`}
                  accessNote={agent ? accessNote(agent, preferences) : undefined}
                  attachments={workspaceId && !sendingFirst ? attachments : undefined} commands={fork || reply || attachedFile || clashes?.length ? undefined : commands.data}
                  beside={!isNew && !!workspaceId && !!conversationId && <><AgentTodosButton list={todos} working={working} /><RunningNowButton workspaceId={workspaceId} conversationId={conversationId}
                    team={delegationOrder(team?.tasks.filter(delegationLive) ?? [])} onStopTeam={task => { tap(); void run('team.stop', { workspaceId, conversationId, taskId: task.id }) }}
                    tasks={tasks.filter(taskRunning)} working={working} busy={busy} canStop={!!paired?.grants.converse && online}
                    onStop={task => { tap(); void run('task.stop', { workspaceId, conversationId, taskId: task.id }) }} /></>} />
              )}
        </>}
      </Animated.View>
      {handoff && destination && <Handoff destination={destination} file={attachedFile} onClose={() => setHandoff(false)} />}
      {explorer && <Explorer key={workspaceId} workspaceId={workspaceId} project={project}
        initial={explorer.source} destination={destination} onClose={() => setExplorer(undefined)}
        onAttach={canConverse && !busy ? file => { draft.update({ text, reply, clashes, file }); setExplorer(undefined) } : undefined} />}
      {!isNew && <RenameSheet open={renaming} title={state?.summary.title ?? ''} busy={busy} onClose={() => setRenaming(false)}
        onRename={async name => { if (await run('conversation.rename', { conversationId, title: name })) setRenaming(false) }} />}
      {isNew && <ProjectPicker open={pickingProject} value={`${paired?.host.id}/${workspaceId}`}
        options={projectOptions} host={paired?.host.id} onChoose={chooseProject} onAdded={(hostId, added) => chooseProject(`${hostId}/${added.id}`)} onClose={() => setPickingProject(false)} />}
    </Animated.View>
  )
}

/** Between turns. */
const GAP = 20

const styles = StyleSheet.create({
  latest: { position: 'absolute', alignSelf: 'center', bottom: 10, width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 1, boxShadow: '0 3px 10px #0002' },
  reply: { flexDirection: 'row', marginLeft: 8, alignItems: 'center', borderLeftWidth: 3, paddingLeft: 10 },
  cancel: { width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  origin: { width: '100%', maxWidth: 360, borderLeftWidth: 2, paddingLeft: 17, paddingBottom: 16, marginBottom: 10, gap: 7 },
  originLabel: { flexDirection: 'row', gap: 7, alignItems: 'center' },
  branch: { width: '100%', maxWidth: 360, flexDirection: 'row', alignItems: 'center', gap: 10, marginLeft: -10 },
  excerpt: { width: '100%', maxWidth: 360, paddingLeft: 25, marginTop: 6 },
  resume: { flexDirection: 'row', flexWrap: 'wrap', gap: 18 },
  screen: { flex: 1 },
  above: { gap: GAP },
  older: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  top: { height: 0 },
  fade: { position: 'absolute', top: 0, left: 0, right: 0, height: FADE },
  // The first gap follows `above`, also when nothing is in it.
  content: { paddingHorizontal: 14, paddingTop: FADE - 4 - GAP, paddingBottom: 16, gap: GAP },
  empty: { flex: 1, paddingHorizontal: 20 },
  balance: { flex: 0.24 },
  welcome: { flex: 1, justifyContent: 'center', width: '100%', maxWidth: 480, alignSelf: 'center', alignItems: 'center' },
  prompt: { marginTop: 16, letterSpacing: -1 },
  projectCard: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  projectTitle: { flexShrink: 1, textAlign: 'center' },
  footer: { paddingHorizontal: 8, paddingTop: 6, gap: 8 },
})
