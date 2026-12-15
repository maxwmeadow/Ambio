import { useEffect, useMemo, useRef, useState } from 'react'
import { router, Stack } from 'expo-router'
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ReviewView } from '@shared/remote/review.ts'
import type { AgentRouteView } from '@shared/remote/routes.ts'
import { remoteCommandCall, type AgentCommandView } from '@shared/agentCommands.ts'
import type { ResumeEntry } from '@shared/agentResume.ts'
import { accessNote, choiceFor, rememberedPatch, startingAgent, type TurnChoice } from '@shared/remote/turnChoice.ts'
import type { TurnState } from '@shared/remote/projection.ts'
import { useDraftAttachments } from '../remote/attachments'
import { useComputers, useConnection, useConversation, useHostParam, useRead, useRequest } from '../remote/connection'
import { agentName, Lookout } from './Artwork'
import { AttentionCard } from './AttentionCard'
import { ChangesCard } from './ChangesCard'
import { Composer } from './Composer'
import { ConnectionBanner } from './ConnectionBanner'
import { Icon } from './Icon'
import { Picker } from './Picker'
import { RenameSheet } from './RenameSheet'
import { Button } from './Button'
import { TurnView } from './TurnView'
import { QueuedMessages } from './QueuedMessages'
import { TeamTasks } from './TeamTasks'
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

/** The title in the header: the conversation's name over where it runs. */
function HeaderTitle({ title, subtitle }: { title: string; subtitle: string }) {
  const palette = usePalette()
  return (
    <View accessibilityRole="header" style={styles.title}>
      <Text numberOfLines={1} style={{ color: palette.ink, fontSize: 16, fontWeight: '600' }}>{title}</Text>
      <Text numberOfLines={1} style={{ color: palette.muted, fontSize: 12 }}>{subtitle}</Text>
    </View>
  )
}

/**
 * One conversation as a chat, new or open: the turns, what the agent waits
 * on, what it changed, and the composer. A new conversation is the same
 * screen with no turns yet; its first message creates it on the computer.
 */
export function ChatScreen({ workspaceId: initialWorkspace, conversationId, client: wantedClient, initialModel }: {
  workspaceId?: string; conversationId?: string; client?: string; initialModel?: InitialModel
}) {
  const { paired, status, agents, agentsProblem, preferences, savePreferences, refreshPreferences } = useConnection()
  const { state, stale } = useConversation(initialWorkspace ?? '', conversationId ?? '')
  const { run, busy, error } = useRequest()
  const hostParam = useHostParam()
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const scroll = useRef<ScrollViewInstance>(null)
  const projects = paired?.grants.projects ?? []
  const [draftProject, setDraftProject] = useState(initialWorkspace ?? projects[0]?.id)
  const [pickingProject, setPickingProject] = useState(false)
  const [draftClient, setDraftClient] = useState(wantedClient)
  const [text, setText] = useState('')
  const [renaming, setRenaming] = useState(false)
  const isNew = !conversationId
  const requestedProject = draftProject ?? projects[0]?.id
  const workspaceId = isNew ? projects.find(item => item.id === requestedProject)?.id ?? '' : initialWorkspace ?? ''
  // A new conversation may start in any computer's project; choosing one elsewhere moves the screen to that computer.
  const { computers, setActive } = useComputers()
  const elsewhere = computers.filter(item => item.paired.host.id !== paired?.host.id && item.paired.grants.converse)
  const projectOptions = [paired, ...elsewhere.map(item => item.paired)].flatMap(computer => computer ? computer.grants.projects.map(item => ({
    value: `${computer.host.id}/${item.id}`, label: item.name, icon: 'folder' as const,
    ...(elsewhere.length ? { detail: computer.host.name } : {}),
  })) : [])
  const canPickProject = projectOptions.length > 1 || (!workspaceId && projectOptions.length === 1)
  const chooseProject = (value: string) => {
    const at = value.indexOf('/')
    const hostId = value.slice(0, at)
    const id = value.slice(at + 1)
    if (hostId === paired?.host.id) setDraftProject(id)
    else router.setParams({ host: hostId, workspaceId: id })
  }
  const turns = state?.turns ?? []
  const last = turns.at(-1)
  const client = isNew ? startingAgent(agents, preferences, draftClient)?.client : state?.summary.client
  const agent = agents.find(item => item.client === client)
  const { choice, change, setOwn } = useTurnChoice(agent, isNew ? undefined : last,
    isNew && client === wantedClient ? initialModel : undefined)
  const attachments = useDraftAttachments(workspaceId)
  const commands = useRead<AgentCommandView[]>('commands.list', { workspaceId, client, ...(conversationId ? { conversationId } : {}) },
    `${workspaceId}:${client}:${conversationId ?? ''}`, !!workspaceId && !!client && !!paired?.grants.converse)
  const working = !!state && state.summary.status !== 'idle'
  const online = status.kind === 'online'
  // Past the relay allowance: reading, stopping and deciding still work; new messages wait.
  const paused = status.kind === 'online' ? status.paused : undefined
  const canConverse = !!paired?.grants.converse
  const project = projects.find(item => item.id === workspaceId)?.name ?? (isNew && canPickProject ? 'Choose a project' : 'Project unavailable')
  const host = paired?.host.name ?? 'your computer'

  // The desktop may have changed a choice since the phone last asked.
  useEffect(() => { refreshPreferences() }, [refreshPreferences])

  // What the conversation changed, read again whenever a turn ends.
  const ended = turns.filter(turn => turn.ended).length
  const review = useRead<ReviewView>('review.open', { conversationId }, `${conversationId}:${ended}`, !isNew && ended > 0)
  const showChanges = !isNew && !working && ended > 0 && !!review.data

  // A file a reply names opens its change when this conversation changed it.
  const changed = review.data?.files
  const fileLinks = useMemo(() => changed && conversationId ? {
    opens: (relPath: string) => changed.some(file => file.path === relPath),
    open: ({ relPath }: { relPath: string }) => {
      const file = changed.find(item => item.path === relPath)
      router.push({ pathname: '/review/[workspaceId]/[conversationId]/file', params: { ...hostParam, workspaceId, conversationId, path: relPath, ...(file?.previousPath ? { previousPath: file.previousPath } : {}) } })
    },
  } : undefined, [changed, conversationId, workspaceId])
  // A conversation that ran out of usage, and when Ambio continues it.
  const waiting = useRead<ResumeEntry[]>('resume.list', {}, `${conversationId}:${ended}`, !isNew)
  const resume = waiting.data?.find(entry => entry.threadId === conversationId)
  const resumeAct = async (op: 'resume.now' | 'resume.cancel') => { if (resume && await run(op, { id: resume.id })) waiting.reload() }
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
    if (isNew || same) {
      if (isNew) setDraftClient(next.client)
      setOwn(next)
      return
    }
    router.push({ pathname: '/new', params: { ...hostParam, workspaceId, client: next.client,
      model: next.model ?? '', thinking: next.thinking ?? '' } })
  }

  const send = async (sending: TurnChoice) => {
    const { model, thinking, access, plan, where } = sending
    const command = remoteCommandCall(text.trim(), commands.data ?? [], sending.client)
    const result = await run<{ conversationId: string }>('send', {
      workspaceId, text: text.trim(), client: sending.client, plan,
      ...(attachments.ready.length ? { attachments: attachments.ready } : {}),
      ...(command ? { command } : {}),
      ...(conversationId ? { conversationId } : {}),
      ...(model ? { model } : {}), ...(thinking ? { thinking } : {}), ...(access ? { access } : {}), ...(isNew && where ? { where } : {}),
    })
    if (!result) return
    setText('')
    attachments.clear()
    change({ plan: false })
    if (isNew) {
      void savePreferences({ lastClient: sending.client }).catch(() => {})
      // The next new conversation starts on this computer too.
      if (paired) setActive(paired.host.id)
      router.replace({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { ...hostParam, workspaceId, conversationId: result.conversationId } })
    }
  }

  // While the agent works: into the turn, or for when it ends.
  const steer = async () => {
    if (await run('steer', { conversationId, text: text.trim() })) setText('')
  }
  const queue = async (sending: TurnChoice) => {
    const { model, thinking, access, plan } = sending
    const command = remoteCommandCall(text.trim(), commands.data ?? [], sending.client)
    const result = await run('queue', {
      workspaceId, conversationId, text: text.trim(), client: sending.client, plan,
      ...(attachments.ready.length ? { attachments: attachments.ready } : {}),
      ...(command ? { command } : {}),
      ...(model ? { model } : {}), ...(thinking ? { thinking } : {}), ...(access ? { access } : {}),
    })
    if (!result) return
    setText('')
    attachments.clear()
    change({ plan: false })
  }
  const queued = state?.summary.queued ?? []

  // Open on this phone: what has ended here is seen.
  const { client: remote } = useConnection()
  const endedAt = state?.summary.lastEndedAt
  useEffect(() => {
    if (!remote || !online || isNew || !conversationId || !endedAt) return
    remote.request('conversation.read', { conversationId }).catch(() => {})
  }, [remote, online, isNew, conversationId, endedAt])

  const title = isNew ? 'New conversation' : state?.summary.title ?? 'New conversation'
  const subtitle = isNew ? host : computers.length > 1 ? `${project} on ${host}` : project

  return (
    <KeyboardAvoidingView style={[styles.screen, { backgroundColor: isNew ? palette.background : palette.chat }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen options={{ headerTitle: () => <HeaderTitle title={title} subtitle={subtitle} /> }} />
      {!isNew && (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="Conversation actions">
            <Stack.Toolbar.MenuAction icon="doc.text.magnifyingglass" disabled={!ended} onPress={openReview}>Review changes</Stack.Toolbar.MenuAction>
            {canConverse && <Stack.Toolbar.MenuAction icon="pencil" disabled={!online} onPress={() => setRenaming(true)}>Rename</Stack.Toolbar.MenuAction>}
            <Stack.Toolbar.MenuAction icon="square.and.pencil" onPress={() => router.push({ pathname: '/new', params: { ...hostParam, workspaceId } })}>New conversation</Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      )}
      <ScrollView ref={scroll} contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, isNew && styles.empty]} onContentSizeChange={() => { if (!isNew) scroll.current?.scrollToEnd({ animated: false }) }}>
        <ConnectionBanner status={status} stale={!isNew && stale} />
        {isNew ? (
          <View style={styles.welcome}>
            <Lookout miniature />
            <Text accessibilityRole="header" style={[type.title, styles.prompt, { color: palette.ink }]}>What’s next?</Text>
            <Pressable accessibilityRole={canPickProject ? 'button' : undefined}
              accessibilityLabel={canPickProject ? `Choose project, ${project}` : undefined}
              disabled={!canPickProject} onPress={() => setPickingProject(true)}
              style={({ pressed }) => [styles.projectCard, { opacity: pressed ? 0.65 : 1 }]}>
              <Icon name="folder" color={palette.accent} size={19} />
              <Text numberOfLines={2} style={[type.heading, styles.projectTitle, { color: palette.accent }]}>{project}</Text>
              {canPickProject && <Icon name="down" color={palette.accent} size={16} />}
            </Pressable>
            {!agent && <Text style={[type.body, { color: palette.muted }]}>
              {agentsProblem ?? (online ? 'Asking your computer which agents this phone may start.' : `Connect to ${host} to start a conversation.`)}
            </Text>}
          </View>
        ) : !state ? (
          <View style={styles.loading}>{online && <ActivityIndicator />}</View>
        ) : <>
          {turns.map(turn => <TurnView key={turn.id} turn={turn} conversationId={conversationId} files={fileLinks}
            resume={turn === last && turn.ended?.failure?.class === 'usage_limit' ? resume : undefined} />)}
          {!!resume && !working && last?.ended?.failure?.class === 'usage_limit' && !!paired?.grants.converse && (
            <View style={styles.resume}>
              <Button label="Continue now" kind="secondary" disabled={busy || !online || !!paused} onPress={() => { void resumeAct('resume.now') }} />
              {resume.state === 'scheduled' && <Button label="Don’t continue" kind="secondary" disabled={busy || !online} onPress={() => { void resumeAct('resume.cancel') }} />}
            </View>
          )}
          {!isNew && !!conversationId && (
            <TeamTasks workspaceId={workspaceId} conversationId={conversationId} ended={ended} busy={busy}
              canStop={!!paired?.grants.converse && online}
              onStop={task => { void run('team.stop', { workspaceId, conversationId, taskId: task.id }) }} />
          )}
          {showChanges && <ChangesCard review={review.data!} onOpen={openReview}
            onFile={(path, previousPath) => router.push({ pathname: '/review/[workspaceId]/[conversationId]/file', params: { ...hostParam, workspaceId, conversationId: conversationId!, path, ...(previousPath ? { previousPath } : {}) } })} />}
          {state.attention.filter(item => item.kind === 'permission' || item.kind === 'question').map(attention => (
            <AttentionCard key={attention.id} attention={attention} busy={busy} canAnswer={!!paired?.grants.approve && online && !stale}
              onDecide={allow => { void run('decide', { conversationId, attentionId: attention.id, allow, ...(attention.requestHash ? { requestHash: attention.requestHash } : {}) }) }}
              onAnswer={answers => { void run('answer', { conversationId, attentionId: attention.id, answers }) }} />
          ))}
        </>}
        {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 10) }]}>
        {!isNew && canConverse && (
          <QueuedMessages queued={queued} busy={busy || !online}
            canSendNow={item => !working || (!!agent?.canSteer && !item.attachments?.length && state?.summary.status === 'running')}
            onSendNow={item => { void run('queue.send', { conversationId, queueId: item.id }) }}
            onRemove={item => { void run('unqueue', { conversationId, queueId: item.id }) }} />
        )}
        {!canConverse ? <Text style={[type.small, { color: palette.muted, textAlign: 'center' }]}>This phone may follow conversations but not send to them.</Text>
          : !isNew && agentsProblem ? <Text style={[type.small, { color: palette.warning }]}>{agentsProblem}</Text>
          : (
            <Composer agents={agents} choice={choice} onChange={change} onAgent={switchAgent} lockedClient={isNew ? undefined : client}
              text={text} onText={setText} onSend={sending => { void send(sending) }}
              working={working} onSteer={() => { void steer() }} onQueue={sending => { void queue(sending) }} onStop={state?.summary.status === 'stopping' ? undefined : () => { void run('stop', { conversationId }) }}
              busy={busy} disabled={!online || !!paused || !agent || !workspaceId} isNew={isNew}
              placeholder={paused ? `Sending is paused until ${new Date(paused.until).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}` : isNew ? (agent ? `Message ${agent.team ? agent.label : agentName(agent.client)}` : 'What should the agent do?') : working ? (agent?.canSteer ? 'Message the agent while it works' : 'Queue a message for when it finishes') : agent ? `Message ${agent.team ? agent.label : agentName(agent.client)}` : `Work on ${host}`}
              accessNote={agent ? accessNote(agent, preferences) : undefined}
              attachments={workspaceId ? attachments : undefined} commands={commands.data} />
          )}
      </View>
      {!isNew && <RenameSheet open={renaming} title={state?.summary.title ?? ''} busy={busy} onClose={() => setRenaming(false)}
        onRename={async name => { if (await run('conversation.rename', { conversationId, title: name })) setRenaming(false) }} />}
      {isNew && <Picker title="Choose a project" open={pickingProject} value={`${paired?.host.id}/${workspaceId}`} searchLabel="Search projects"
        options={projectOptions} onChoose={chooseProject} onClose={() => setPickingProject(false)} />}
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  resume: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  screen: { flex: 1 },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 16, gap: 20 },
  empty: { flexGrow: 1, justifyContent: 'center' },
  welcome: { width: '100%', maxWidth: 480, alignSelf: 'center', alignItems: 'center' },
  prompt: { marginTop: 16, letterSpacing: -1 },
  projectCard: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  projectTitle: { flexShrink: 1, textAlign: 'center' },
  loading: { paddingTop: 80, alignItems: 'center' },
  title: { alignItems: 'center', maxWidth: 240 },
  footer: { paddingHorizontal: 14, paddingTop: 6, gap: 8 },
})
