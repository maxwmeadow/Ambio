import { useEffect, useMemo, useState } from 'react'
import { Redirect, router, useIsFocused } from 'expo-router'
import { ActivityIndicator, Pressable, SectionList, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { inboxSections, standing } from '@shared/remote/inbox.ts'
import type { ConversationSummary } from '@shared/remote/changes.ts'
import { ComputerScope, useComputers, useConnection, useConversation, useFeeds, useRequest } from '../remote/connection'
import { AgentMark, agentName, Lookout } from '../ui/Artwork'
import { AttentionCard } from '../ui/AttentionCard'
import { ConnectionBanner } from '../ui/ConnectionBanner'
import { ConversationRow } from '../ui/ConversationRow'
import { Icon } from '../ui/Icon'
import { useAmbioAccount } from '../remote/ambioAccount'
import { PlansToReview } from '../ui/PlansToReview'
import { MachineStatus, connectionWord } from '../ui/MachineStatus'
import { Picker, Sheet, SheetSearch, type PickerOption } from '../ui/Picker'
import { type, usePalette } from '../ui/theme'

// Keep host-local IDs intact for routing and delivery. Only list keys are composite.
const keyOf = (hostId: string, id: string) => `${hostId}/${id}`
type Session = ConversationSummary & { hostId: string }

function openConversation(item: Session) {
  router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: {
    host: item.hostId, workspaceId: item.workspaceId, conversationId: item.id,
  } })
}

/** Only the leading request in the current workspace needs a transcript subscription.
 * Questions stay in the chat so switching projects cannot discard a partial answer. */
function Waiting({ item, now }: { item: Session; now: number }) {
  const { paired, status } = useConnection()
  const { state, stale } = useConversation(item.workspaceId, item.id)
  const { busy, error, run } = useRequest()
  const palette = usePalette()
  const request = state?.attention.find(entry => entry.kind === 'permission' || entry.kind === 'question')
  if (paired?.host.id !== item.hostId || !request || request.kind !== 'permission' || stale || status.kind !== 'online') {
    return <ConversationRow summary={item} now={now} first last onPress={() => openConversation(item)} />
  }
  return (
    <View style={styles.lead}>
      <AttentionCard key={request.id} attention={request} busy={busy} canAnswer={!!paired?.grants.approve}
        heading={
          <Pressable accessibilityRole="button" accessibilityLabel={`Open ${item.title || 'conversation'} with ${agentName(item.client)}`}
            onPress={() => openConversation(item)} style={styles.byline}>
            <AgentMark client={item.client} />
            <Text numberOfLines={2} style={[styles.name, { color: palette.muted }]}>{agentName(item.client)} needs you</Text>
            <Icon name="next" color={palette.faint} size={13} />
          </Pressable>
        }
        onDecide={allow => { void run('decide', {
          conversationId: item.id, attentionId: request.id, allow,
          ...(request.requestHash ? { requestHash: request.requestHash } : {}),
        }) }} />
      {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
    </View>
  )
}

export default function Home() {
  const { loading, computers, active } = useComputers()
  const { signedIn, withoutAccount } = useAmbioAccount()
  const feeds = useFeeds()
  const several = computers.length > 1
  const [choosingComputer, setChoosingComputer] = useState(false)
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const focused = useIsFocused()
  const [now, setNow] = useState(Date.now)
  const [projectId, setProjectId] = useState<string>()
  const [picking, setPicking] = useState(false)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  const projects = useMemo(() => computers.flatMap(({ paired }) => paired.grants.projects.map(item => ({
    id: keyOf(paired.host.id, item.id), hostId: paired.host.id, workspaceId: item.id, name: item.name,
    hostName: paired.host.name, converse: paired.grants.converse,
  }))), [computers])
  const preferred = projects.find(entry => entry.hostId === active) ?? projects[0]
  const project = projects.find(entry => entry.id === projectId) ?? (projectId === '' && projects.length > 1 ? undefined : preferred)
  const machine = computers.find(entry => entry.paired.host.id === (project?.hostId ?? active)) ?? computers[0]
  const names = new Map(projects.map(item => [item.id, several ? `${item.name} on ${item.hostName}` : item.name]))
  const nameOf = (item: Session) => project ? undefined : names.get(keyOf(item.hostId, item.workspaceId))
  const stale = project ? feeds.find(entry => entry.hostId === project.hostId)?.view.stale !== false : feeds.every(entry => entry.view.stale)
  const visible = feeds.flatMap(({ hostId, view }) => {
    const granted = computers.find(entry => entry.paired.host.id === hostId)?.paired.grants.projects ?? []
    return inboxSections(view.conversations, granted).flatMap(section => section.conversations.map(item => ({ ...item, hostId })))
  })
  const all = visible.filter(item => !project || project.id === keyOf(item.hostId, item.workspaceId)).sort((a, b) => b.updatedAt - a.updatedAt)
  const needs: Session[] = [], working: Session[] = [], recent: Session[] = []
  for (const item of all) {
    const { tone } = standing(item)
    if (tone === 'attention') needs.push(item)
    else if (tone === 'working') working.push(item)
    else recent.push(item)
  }
  const sessions = [
    { key: 'needs', title: 'Needs you', data: needs },
    { key: 'working', title: 'In progress', data: working },
    { key: 'recent', title: 'Recent', data: recent },
  ].filter(section => section.data.length)
  const search = query.trim().toLowerCase()
  const matches = searching ? all.filter(item => [item.title, nameOf(item), agentName(item.client)]
    .some(value => value?.toLowerCase().includes(search))) : []

  if (loading) return <View style={[styles.center, { backgroundColor: palette.background }]}><ActivityIndicator color={palette.accent} /></View>
  if (!machine) return <Redirect href={signedIn || withoutAccount ? '/pair' : '/welcome'} />
  const { paired, state: { status } } = machine
  const paper = project ? palette.background : palette.chat
  const start = project ?? projects.find(entry => entry.converse && entry.hostId === active) ?? projects.find(entry => entry.converse)
  const waitingElsewhere = project && visible.some(item => item.waiting && keyOf(item.hostId, item.workspaceId) !== project.id)
  const openComputer = (host: string) => router.push({ pathname: '/machine', params: { host } })
  const options: PickerOption<string>[] = [
    { value: '', label: 'All projects', icon: 'folders', detail: waitingElsewhere ? 'Requests waiting in other projects' : undefined },
    ...projects.map(entry => ({ value: entry.id, label: entry.name, detail: several ? entry.hostName : undefined, icon: 'folder' as const })),
  ]
  const title = project?.name ?? (projects.length ? 'All projects' : 'Sessions')
  const closeSearch = () => { setSearching(false); setQuery('') }
  const intro = (key: string) => key === 'needs' && project && focused && !stale && !searching && !picking

  return (
    <View style={[styles.screen, { backgroundColor: paper, paddingTop: insets.top }]}>
      <View style={[styles.safe, { height: insets.top }]}>
        <View style={{ height: insets.top + 180 }}><Lookout /></View>
      </View>
      <SectionList
        key={project?.id ?? ''}
        sections={sessions}
        keyExtractor={item => keyOf(item.hostId, item.id)}
        stickySectionHeadersEnabled={false}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{ paddingBottom: start?.converse ? 12 : insets.bottom + 24 }}
        ListHeaderComponent={
          <>
            <View style={styles.hero}>
              <Lookout />
              <View style={styles.top}>
                <MachineStatus name={paired.host.name} status={status} onPress={() => several ? setChoosingComputer(true) : openComputer(paired.host.id)} />
                <Pressable accessibilityRole="button" accessibilityLabel="Search sessions" onPress={() => setSearching(true)}
                  style={({ pressed }) => [styles.search, { opacity: pressed ? 0.6 : 1 }]}>
                  <Icon name="search" color="white" size={21} />
                </Pressable>
              </View>
              <Pressable accessibilityRole={projects.length > 1 ? 'button' : 'header'}
                accessibilityLabel={projects.length > 1 ? `Switch project, ${title}` : title}
                disabled={projects.length < 2} onPress={() => setPicking(true)}
                style={({ pressed }) => [styles.project, { opacity: pressed ? 0.72 : 1 }]}>
                <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.62} style={[type.display, styles.title]}>{title}</Text>
                {projects.length > 1 && <Icon name="down" color="white" size={19} />}
              </Pressable>
              <Text style={styles.total} numberOfLines={1} adjustsFontSizeToFit>{waitingElsewhere ? 'Requests in other projects' : all.length === 1 ? '1 session' : `${all.length} sessions`}</Text>
              <View style={[styles.lip, { backgroundColor: paper }]} />
            </View>
            <View style={{ paddingHorizontal: 16, gap: 8 }}>
              {computers.map(entry => {
                const host = entry.paired.host
                const view = feeds.find(feed => feed.hostId === host.id)?.view
                const latest = view?.conversations.reduce((at, item) => Math.max(at, item.updatedAt), 0) ?? 0
                return (
                  <ComputerScope key={host.id} hostId={host.id}>
                    {(!project || project.hostId === host.id) && <ConnectionBanner status={entry.state.status} stale={view?.stale} />}
                    <PlansToReview computer={several ? host.name : undefined} refresh={`${now}:${latest}`} />
                  </ComputerScope>
                )
              })}
            </View>
          </>
        }
        renderSectionHeader={({ section }) => intro(section.key) ? null : (
          <Text accessibilityRole="header" style={[styles.heading, { color: palette.ink }]}>{section.title}</Text>
        )}
        renderItem={({ item, index, section }) => intro(section.key) && index === 0
          ? <ComputerScope key={keyOf(item.hostId, item.id)} hostId={item.hostId}><Waiting item={item} now={now} /></ComputerScope>
          : <ConversationRow summary={item} project={nameOf(item)} now={now}
              first={index === (intro(section.key) ? 1 : 0)} last={index === section.data.length - 1}
              onPress={() => openConversation(item)} />}
        ListEmptyComponent={<Text style={[type.body, styles.none, { color: palette.muted }]}>
          {!projects.length ? 'No projects are available to this phone.' : stale ? 'Loading sessions…' : 'No conversations yet.'}
        </Text>}
      />
      {start?.converse && <View style={[styles.dock, { paddingBottom: Math.max(insets.bottom, 14) }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="New conversation"
          onPress={() => router.push({ pathname: '/new', params: { host: start.hostId, workspaceId: start.workspaceId } })}
          style={({ pressed }) => [styles.compose, { backgroundColor: palette.accent, opacity: pressed ? 0.8 : 1 }]}>
          <Icon name="new" color={palette.onAccent} size={20} />
          <Text style={[styles.label, { color: palette.onAccent }]}>New conversation</Text>
        </Pressable>
      </View>}
      <Picker title="Computers" open={choosingComputer} value={paired.host.id}
        options={computers.map(entry => ({ value: entry.paired.host.id, label: entry.paired.host.name,
          detail: connectionWord(entry.state.status).word, icon: 'computer' as const }))}
        onChoose={openComputer} onClose={() => setChoosingComputer(false)} />
      <Picker title="Projects" open={picking} value={project?.id ?? ''} options={options} searchLabel="Search projects"
        onChoose={setProjectId} onClose={() => setPicking(false)} />
      <Sheet title="Search sessions" open={searching} onClose={closeSearch}
        controls={<SheetSearch label="Search by title, project or agent" value={query} onChange={setQuery} />}>
        {matches.map((item, index) => <ConversationRow key={keyOf(item.hostId, item.id)} summary={item} now={now} first={!index} last={index === matches.length - 1}
          project={nameOf(item)} onPress={() => { closeSearch(); openConversation(item) }} />)}
        {!matches.length && <Text style={[styles.none, { color: palette.muted }]}>No matching sessions</Text>}
      </Sheet>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  safe: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  hero: { paddingTop: 4, paddingHorizontal: 21, paddingBottom: 42, minHeight: 180 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  search: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#0b35365c', borderWidth: 1, borderColor: '#ffffff55', justifyContent: 'center', alignItems: 'center' },
  project: { marginTop: 19, minHeight: 44, maxWidth: '60%', flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 9 },
  title: { color: 'white', flexShrink: 1, letterSpacing: -1.4 },
  total: { maxWidth: '60%', fontSize: 15, color: '#e1eee8', marginTop: 2 },
  lip: { position: 'absolute', left: 0, right: 0, bottom: -1, height: 21, borderTopLeftRadius: 21, borderTopRightRadius: 21 },
  heading: { marginTop: 18, marginBottom: 9, marginHorizontal: 22, fontSize: 21, fontWeight: '700', letterSpacing: -0.55 },
  lead: { marginHorizontal: 16, marginTop: 1, marginBottom: 8 },
  byline: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 44 },
  name: { fontWeight: '600', flex: 1, fontSize: 15 },
  dock: { alignItems: 'center', paddingTop: 8 },
  compose: { maxWidth: '92%', borderRadius: 32, minHeight: 52, paddingHorizontal: 24, paddingVertical: 10,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, shadowColor: '#041c19', shadowOpacity: 0.2, shadowRadius: 12, shadowOffset: { width: 0, height: 5 } },
  label: { flexShrink: 1, fontWeight: '600', fontSize: 16 },
  none: { margin: 30, textAlign: 'center' },
})
