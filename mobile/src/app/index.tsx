import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react'
import { Redirect, router, useIsFocused } from 'expo-router'
import { ActivityIndicator, Pressable, RefreshControl, SectionList, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { inboxSections } from '@shared/remote/inbox.ts'
import { homeSections, liveActivity, sessionKey, singleQuestion, teamsApart, type Session } from '@shared/remote/liveInbox.ts'
import { useFiling } from '../remote/inbox'
import { InboxQuestion } from '../ui/InboxQuestion'
import { RenameForm } from '../ui/RenameSheet'
import { tap, tick } from '../ui/feedback'
import { useShownComputers } from '../remote/shownComputers'
import { ComputerScope, useComputers, useConnection, useConversation, useFeeds, useRequest } from '../remote/connection'
import { AgentMark, agentName, Lookout } from '../ui/Artwork'
import { AlertsOffer } from '../ui/AlertsOffer'
import { AttentionCard } from '../ui/AttentionCard'
import { ConnectionBanner } from '../ui/ConnectionBanner'
import { ConversationRow } from '../ui/ConversationRow'
import { MapClashes } from '../ui/MapClashes'
import { SearchResultRow } from '../ui/SearchResultRow'
import { useMessageSearch } from '../remote/sessionSearch'
import { searchSessions, type SessionResult } from '@shared/remote/sessionSearch.ts'
import { Icon } from '../ui/Icon'
import { useAmbioAccount } from '../remote/ambioAccount'
import { ProjectPicker } from '../ui/ProjectPicker'
import { ComputerPills } from '../ui/MachineStatus'
import { Sheet, SheetOption, SheetSearch, type PickerOption } from '../ui/Picker'
import { type, usePalette } from '../ui/theme'

// Keep host-local IDs intact for routing and delivery. Only list keys are composite.
const keyOf = (hostId: string, id: string) => `${hostId}/${id}`
function openConversation(item: Session, answerId?: string) {
  router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: {
    host: item.hostId, workspaceId: item.workspaceId, conversationId: item.id, ...(answerId ? { answerId } : {}),
  } })
}

/** A result opens where its words are; one found by its name opens as usual. */
function openResult({ hostId, workspaceId, conversationId, turnId, part }: SessionResult, query: string) {
  router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: {
    host: hostId, workspaceId, conversationId, ...(turnId ? { find: query, turn: turnId, part } : {}),
  } })
}

/** Only follow visible, active conversations. A subscription doesn't mark a turn as read. */
function LiveRow({ item, row, project }: {
  item: Session; row: ComponentProps<typeof ConversationRow>; project?: string
}) {
  const { paired, status } = useConnection()
  const { state, stale } = useConversation(item.workspaceId, item.id)
  const { busy, error, run } = useRequest()
  const palette = usePalette()
  const asks = state?.attention.filter(entry => entry.kind === 'permission' || entry.kind === 'question')
  // One that stops the agent comes before one it carries on without.
  const request = asks?.find(entry => !entry.pinned) ?? asks?.[0]
  if (paired?.host.id !== item.hostId || stale || status.kind !== 'online' || !state || state.summary.id !== item.id ||
      state.summary.workspaceId !== item.workspaceId || state.summary.activeTurnId !== item.activeTurnId) return <ConversationRow {...row} />
  if (!item.waiting) return <ConversationRow {...row} activity={liveActivity(item, state)} />
  if (!request || request.workspaceId !== item.workspaceId || (request.conversationId && request.conversationId !== item.id)) return <ConversationRow {...row} />
  if (request.kind === 'question') {
    if (!singleQuestion(request) || !paired.grants.approve) return <ConversationRow {...row} />
    return <InboxQuestion key={request.id} request={request} item={item} project={project} now={row.now}
      open={id => openConversation(item, id)} />
  }
  return (
    <View style={styles.lead}>
      <AttentionCard key={request.id} attention={request} busy={busy} canAnswer={!!paired?.grants.approve}
        heading={
          <Pressable accessibilityRole="button" accessibilityLabel={`Open ${item.title || 'conversation'} with ${agentName(item.client)}`}
            onPress={() => openConversation(item)} style={styles.byline}>
            <AgentMark client={item.client} />
            <Text numberOfLines={2} style={[styles.name, { color: palette.muted }]}>{[agentName(item.client), project].filter(Boolean).join(', ')}</Text>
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

function Actions({ item, pinned, pin, archive, close }: {
  item: Session; pinned: boolean; pin: () => void; archive: () => void; close: () => void
}) {
  const { paired, status } = useConnection()
  const [renaming, setRenaming] = useState(false)
  const { run, error, busy } = useRequest()
  const canRename = paired?.host.id === item.hostId && paired.grants.converse && status.kind === 'online'
  return <Sheet open title={renaming ? 'Rename' : item.title || 'Conversation'} onClose={close} note={error}>
    {renaming ? <RenameForm title={item.title ?? ''} busy={busy || !canRename}
      onRename={async title => { if (await run('conversation.rename', { conversationId: item.id, title })) close() }} />
      : <>
        <SheetOption label={pinned ? 'Unpin' : 'Pin'} icon={pinned ? 'unpin' : 'pin'} onPress={pin} />
        {canRename && <SheetOption label="Rename" icon="rename" onPress={() => setRenaming(true)} />}
        <SheetOption label="Archive" icon="archive" onPress={archive} />
      </>}
  </Sheet>
}

export default function Home() {
  const { loading, computers, active } = useComputers()
  const { signedIn, withoutAccount } = useAmbioAccount()
  const feeds = useFeeds()
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const focused = useIsFocused()
  const { width } = useWindowDimensions()
  const [now, setNow] = useState(Date.now)
  const [projectId, setProjectId] = useState('')
  const { shown, selected, toggle } = useShownComputers(computers)
  const { placement, file } = useFiling(computers.map(entry => entry.paired.host.id))
  const [revealed, setRevealed] = useState('')
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  const [openTeams, setOpenTeams] = useState<ReadonlySet<string>>(new Set())
  const [menu, setMenu] = useState<Session>()
  const [undo, setUndo] = useState<{ item: Session; pinned: boolean }>()
  const [composeHeight, setComposeHeight] = useState(52)
  const [inView, setInView] = useState(new Set<string>())
  const track = useCallback(({ viewableItems }: { viewableItems: { item: Session }[] }) => {
    const keys = viewableItems.filter(entry => entry.item?.id).map(entry => sessionKey(entry.item))
    setInView(current => current.size === keys.length && keys.every(key => current.has(key)) ? current : new Set(keys))
  }, [])
  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo(undefined), 5000)
    return () => clearTimeout(timer)
  }, [undo])
  const [refreshing, setRefreshing] = useState(false)
  const [picking, setPicking] = useState(false)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [archiveOnly, setArchiveOnly] = useState(false)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  const everyProject = useMemo(() => computers.flatMap(({ paired }) => paired.grants.projects.map(item => ({
    id: keyOf(paired.host.id, item.id), hostId: paired.host.id, workspaceId: item.id, name: item.name,
    hostName: paired.host.name, converse: paired.grants.converse,
  }))), [computers])
  const projects = everyProject.filter(entry => shown.has(entry.hostId))
  const preferred = projects.find(entry => entry.hostId === active) ?? projects[0]
  const project = projects.find(entry => entry.id === projectId) ?? (projects.length > 1 ? undefined : preferred)
  // The one computer in view, if there is only one.
  const onlyHost = project?.hostId ?? (shown.size === 1 ? [...shown][0] : undefined)
  const machine = computers.find(entry => entry.paired.host.id === (onlyHost ?? active)) ?? computers[0]
  const names = new Map(projects.map(item => [item.id, shown.size > 1 ? `${item.name} on ${item.hostName}` : item.name]))
  const nameOf = (item: Session) => project ? undefined : names.get(keyOf(item.hostId, item.workspaceId))
  const shownFeeds = feeds.filter(entry => shown.has(entry.hostId))
  const stale = onlyHost ? feeds.find(entry => entry.hostId === onlyHost)?.view.stale !== false : shownFeeds.every(entry => entry.view.stale)
  const visible = shownFeeds.flatMap(({ hostId, view }) => {
    const granted = computers.find(entry => entry.paired.host.id === hostId)?.paired.grants.projects ?? []
    return inboxSections(view.conversations, granted).flatMap(section => section.conversations.map(item => ({ ...item, hostId })))
  })
  const all = visible.filter(item => !project || project.id === keyOf(item.hostId, item.workspaceId)).sort((a, b) => b.updatedAt - a.updatedAt)
  const { sections: sessions, archived, nesting } = homeSections(all, placement, item => folded.has(sessionKey(item)))
  const pin = (item: Session) => {
    tick()
    file(item, placement(item) === 'pinned' ? undefined : 'pinned')
    setMenu(undefined)
    setRevealed('')
  }
  const archive = (item: Session) => {
    tap()
    file(item, 'archived')
    setRevealed('')
    setMenu(undefined)
    setUndo({ item, pinned: placement(item) === 'pinned' })
  }
  // The projects in view that agents worked in lately: a merge there can leave clashes on the map.
  const mapped = project ? [project] : [...new Set(all.map(item => keyOf(item.hostId, item.workspaceId)))].slice(0, 5)
    .flatMap(id => projects.find(entry => entry.id === id) ?? [])
  const search = query.trim()
  const namesOf = (item: Session) => [nameOf(item), agentName(item.client)]
  const messages = useMessageSearch(searching && !archiveOnly ? query : '')
  const found = searching && !archiveOnly && search ? searchSessions(all, messages.hits.filter(hit => {
    const id = keyOf(hit.hostId, hit.workspaceId)
    return project ? project.id === id : names.has(id)
  }), search, namesOf) : []
  const matchingArchive = archiveOnly ? archived.filter(item => [item.title, ...namesOf(item)].some(value => value?.toLowerCase().includes(search.toLowerCase()))) : []
  const unreachable = machine?.state.reach.state === 'unreachable'

  if (loading) return <View style={[styles.center, { backgroundColor: palette.background }]}><ActivityIndicator color={palette.accent} /></View>
  if (!machine) return <Redirect href={signedIn || withoutAccount ? '/pair' : '/welcome'} />
  const { paired } = machine
  const paper = palette.background
  const dockBottom = Math.max(insets.bottom, 14)
  const startable = (shown.size ? projects : everyProject).filter(entry => entry.converse)
  const start = project ?? startable.find(entry => entry.hostId === active) ?? startable[0]
  const waitingElsewhere = project && visible.some(item => item.waiting && keyOf(item.hostId, item.workspaceId) !== project.id)
  const openComputer = (host: string) => router.push({ pathname: '/machine', params: { host } })
  const refresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      const targets = onlyHost ? [machine] : computers.filter(entry => shown.has(entry.paired.host.id))
      await Promise.all(targets.map(entry => entry.client?.refreshFeed()))
      setNow(Date.now())
    } finally { setRefreshing(false) }
  }
  const options: PickerOption<string>[] = projects.map(entry => ({
    value: entry.id, label: entry.name, detail: shown.size > 1 ? entry.hostName : undefined,
  }))
  const title = project?.name ?? (everyProject.length ? 'All projects' : 'Sessions')
  // The picker also adds projects, so one project, or none, is enough to open it.
  const canPick = projects.length > 1 || computers.some(entry => entry.paired.grants.converse)
  const closeSearch = () => { setSearching(false); setQuery(''); setArchiveOnly(false) }
  const render = (item: Session, index: number, count: number, key: string) => {
    const id = sessionKey(item)
    const row = {
      summary: item, project: nameOf(item), now, first: key === 'needs' || index === 0, last: key === 'needs' || index === count - 1,
      nesting: nesting.get(id), onFold: () => setFolded(current => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next }),
      team: { open: openTeams.has(id), toggle: () => setOpenTeams(current => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next }),
        onTask: (task: Session) => { if (revealed) setRevealed(''); else openConversation(task) } },
      onPress: () => { if (revealed) setRevealed(''); else openConversation(item) },
      actions: key === 'needs' ? undefined : {
        placement: placement(item), revealed: revealed === id, reveal: (show: boolean) => setRevealed(show ? id : ''),
        menu: () => { tap(); setRevealed(''); setMenu(item) }, pin: () => pin(item), archive: () => archive(item),
      },
    }
    const active = !!item.waiting || key === 'working'
    if (!active || !focused || searching || picking || !inView.has(id) || feeds.find(e => e.hostId === item.hostId)?.view.stale) {
      return <ConversationRow {...row} />
    }
    return <ComputerScope key={id} hostId={item.hostId}>
      <LiveRow item={item} row={row} project={names.get(keyOf(item.hostId, item.workspaceId))} />
    </ComputerScope>
  }

  return (
    <View style={[styles.screen, { backgroundColor: paper }]}>
      <View style={[styles.hero, { paddingTop: insets.top + 4 }]}>
        <Lookout />
        <ComputerPills computers={computers} selected={selected} onOpen={openComputer}
          onToggle={host => { setRevealed(''); toggle(host) }} />
        <View style={styles.top}>
          <Pressable accessibilityRole={canPick ? 'button' : 'header'}
            accessibilityLabel={canPick ? `Switch project, ${title}` : title}
            disabled={!canPick} onPress={() => setPicking(true)}
            style={({ pressed }) => [styles.project, { opacity: pressed ? 0.72 : 1 }]}>
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.62} style={[type.display, styles.title, { fontSize: Math.min(32, width * 0.082) }]}>{title}</Text>
            {canPick && <Icon name="down" color="white" size={19} />}
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Search sessions" onPress={() => setSearching(true)}
            style={({ pressed }) => [styles.search, { opacity: pressed ? 0.6 : 1 }]}>
            <Icon name="search" color="white" size={21} />
          </Pressable>
        </View>
      </View>
      {/* Overlaps the picture with rounded corners, and the list fills it, so rows scroll right up to its edge. */}
      <View style={[styles.panel, { backgroundColor: paper }]}><SectionList
        key={project?.id ?? ''}
        sections={sessions}
        keyExtractor={sessionKey}
        onViewableItemsChanged={track}
        onScrollBeginDrag={() => setRevealed('')}
        stickySectionHeadersEnabled={false}
        contentInsetAdjustmentBehavior="never"
        alwaysBounceVertical
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={palette.accent} colors={[palette.accent]} />}
        scrollIndicatorInsets={{ top: LIP }}
        contentContainerStyle={{ paddingTop: LIP, paddingBottom: start?.converse ? dockBottom + composeHeight + 12 : insets.bottom + 24 }}
        ListHeaderComponent={!all.length ? undefined :
          <View style={{ paddingHorizontal: 16, gap: 8 }}>
            <AlertsOffer />
            {/* With several in view, their pills say which are offline. */}
            {computers.filter(entry => onlyHost === entry.paired.host.id).map(entry => (
              <ConnectionBanner key={entry.paired.host.id} reach={entry.state.reach}
                stale={feeds.find(feed => feed.hostId === entry.paired.host.id)?.view.stale} />
            ))}
            {mapped.map(entry => {
              const own = all.filter(item => item.hostId === entry.hostId && item.workspaceId === entry.workspaceId)
              return <ComputerScope key={entry.id} hostId={entry.hostId}>
                <MapClashes workspaceId={entry.workspaceId} project={project ? undefined : names.get(entry.id)} sessions={own} enabled={focused}
                  refresh={`${own[0]?.updatedAt ?? 0}:${Math.floor(now / 60_000)}`} />
              </ComputerScope>
            })}
          </View>
        }
        renderSectionHeader={({ section }) => (
          <Text accessibilityRole="header" style={[styles.heading, { color: palette.ink }]}>{section.title}</Text>
        )}
        renderItem={({ item, index, section }) => render(item, index, section.data.length, section.key)}
        ListFooterComponent={archived.length ? (
          <Pressable accessibilityRole="button" onPress={() => { setArchiveOnly(true); setSearching(true) }} style={styles.archived}>
            <Icon name="archive" color={palette.muted} size={16} />
            <Text style={{ color: palette.muted }}>Archived ({archived.length})</Text>
          </Pressable>
        ) : undefined}
        ListEmptyComponent={<Text style={[type.body, styles.none, { color: palette.muted }]}>
          {!shown.size ? 'Turn on a computer above to see its conversations.'
            : !projects.length ? 'No projects are available to this phone.'
            : unreachable ? `${paired.host.name} isn’t reachable, and nothing from it is saved on this phone yet. Open Ambio on it to see your conversations here.`
            : stale ? 'Loading conversations…' : archived.length ? 'All conversations are archived.' : 'No conversations yet.'}
        </Text>}
      /></View>
      {menu && <ComputerScope hostId={menu.hostId}>
        <Actions item={menu} pinned={placement(menu) === 'pinned'} pin={() => pin(menu)} archive={() => archive(menu)} close={() => setMenu(undefined)} />
      </ComputerScope>}
      {/* Floats over the list, which scrolls behind it; only the controls take touches. */}
      <View pointerEvents="box-none" style={[styles.dock, { bottom: dockBottom }]}>
        {undo && <View style={[styles.undo, styles.floating, { backgroundColor: palette.raised, borderColor: palette.line }]}>
          <Text style={{ flex: 1, color: palette.ink }} accessibilityLiveRegion="polite">Conversation archived</Text>
          <Pressable accessibilityRole="button" style={styles.restore} onPress={() => { tick(); file(undo.item, undo.pinned ? 'pinned' : undefined); setUndo(undefined) }}>
            <Text style={{ color: palette.accent, fontWeight: '600' }}>Undo</Text>
          </Pressable>
        </View>}
        {start?.converse && <Pressable accessibilityRole="button" accessibilityLabel="New conversation"
          onLayout={event => setComposeHeight(event.nativeEvent.layout.height)}
          onPress={() => router.push({ pathname: '/new', params: { host: start.hostId, workspaceId: start.workspaceId } })}
          style={({ pressed }) => [styles.compose, styles.floating, { backgroundColor: palette.accent, transform: [{ scale: pressed ? 0.97 : 1 }] }]}>
          <Icon name="new" color={palette.onAccent} size={20} />
          <Text style={[styles.label, { color: palette.onAccent }]}>New conversation</Text>
        </Pressable>}
      </View>
      <ProjectPicker open={picking} value={project?.id ?? ''} options={options} includeAll waitingElsewhere={waitingElsewhere}
        host={onlyHost ?? active} onChoose={setProjectId} onClose={() => setPicking(false)}
        onAdded={(host, added) => router.push({ pathname: '/new', params: { host, workspaceId: added.id } })} />
      <Sheet title={archiveOnly ? 'Archived' : 'Search sessions'} open={searching} onClose={closeSearch}
        controls={<SheetSearch label={archiveOnly ? 'Search by title, project or agent' : 'Search sessions'} value={query} onChange={setQuery} />}>
        {!archiveOnly && search && found.map(result => <SearchResultRow key={result.key} result={result} query={search} now={now}
          project={project ? undefined : names.get(keyOf(result.hostId, result.workspaceId))} onPress={() => { closeSearch(); openResult(result, search) }} />)}
        {!archiveOnly && !search && teamsApart(all).own.map((item, index, rows) => <ConversationRow key={sessionKey(item)} summary={item} now={now} first={!index} last={index === rows.length - 1}
          project={nameOf(item)} onPress={() => { closeSearch(); openConversation(item) }} />)}
        {matchingArchive.map(item => (
          <View key={sessionKey(item)} style={styles.byline}>
            <Pressable accessibilityRole="button" style={styles.name} onPress={() => { closeSearch(); openConversation(item) }}>
              <Text style={{ color: palette.ink, fontSize: 16 }}>{item.title || 'New conversation'}</Text>
              <Text style={{ color: palette.muted }}>{nameOf(item) || agentName(item.client)}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => { tick(); file(item); setUndo(undefined); if (archiveOnly && archived.length === 1) closeSearch() }} style={styles.restore}>
              <Text style={{ color: palette.accent }}>Restore</Text>
            </Pressable>
          </View>
        ))}
        {!messages.searching && !(archiveOnly ? matchingArchive : search ? found : all).length && <Text style={[styles.none, { color: palette.muted }]}>No matching sessions</Text>}
      </Sheet>
    </View>
  )
}

/** How far the session list's rounded top reaches over the picture. */
const LIP = 21

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  hero: { paddingHorizontal: 21, paddingBottom: 35 },
  archived: { flexDirection: 'row', gap: 8, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  undo: { alignSelf: 'stretch', marginHorizontal: 16, paddingHorizontal: 16, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center' },
  restore: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  top: { marginTop: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  search: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#0b35365c', borderWidth: 1, borderColor: '#ffffff55', justifyContent: 'center', alignItems: 'center' },
  project: { minHeight: 44, flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 9 },
  title: { color: 'white', flexShrink: 1, letterSpacing: -1.4,
    textShadowColor: '#051d2366', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 4 },
  panel: { flex: 1, marginTop: -LIP, borderTopLeftRadius: LIP, borderTopRightRadius: LIP, overflow: 'hidden' },
  heading: { marginTop: 4, marginBottom: 9, marginHorizontal: 18, fontSize: 21, fontWeight: '700', letterSpacing: -0.55 },
  lead: { marginHorizontal: 8, marginTop: 1, marginBottom: 8 },
  byline: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 44 },
  name: { fontWeight: '600', flex: 1, fontSize: 15 },
  dock: { position: 'absolute', left: 0, right: 0, alignItems: 'center', gap: 10 },
  compose: { maxWidth: '92%', borderRadius: 32, minHeight: 52, paddingHorizontal: 24, paddingVertical: 10,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  floating: { shadowColor: '#041c19', shadowOpacity: 0.35, shadowRadius: 14, shadowOffset: { width: 0, height: 5 }, elevation: 6 },
  label: { flexShrink: 1, fontWeight: '600', fontSize: 16 },
  none: { margin: 30, textAlign: 'center' },
})
