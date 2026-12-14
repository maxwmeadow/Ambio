import { useEffect, useMemo, useState } from 'react'
import { Redirect, router } from 'expo-router'
import { ActivityIndicator, Image, Pressable, SectionList, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { inboxSections } from '@shared/remote/inbox.ts'
import { ComputerScope, useComputers, useFeeds } from '../remote/connection'
import { useAmbioAccount } from '../remote/ambioAccount'
import { PlansToReview } from '../ui/PlansToReview'
import type { ConversationSummary } from '@shared/remote/changes.ts'
import { ConnectionBanner } from '../ui/ConnectionBanner'
import { ConversationRow } from '../ui/ConversationRow'
import { Icon } from '../ui/Icon'
import { MachineStatus } from '../ui/MachineStatus'
import { Picker, type PickerOption } from '../ui/Picker'
import { type, usePalette } from '../ui/theme'

/** A clock for "5 min ago", ticking twice a minute. */
function useMinuteClock() {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** A project or conversation on one computer, keyed so two computers never clash. */
const keyOf = (hostId: string, id: string) => `${hostId}/${id}`

/**
 * The session inbox: every paired computer's conversations together (plan
 * §5.2), scoped to the selected project or all of them. With several
 * computers each project says which one it is on.
 */
export default function Home() {
  const { loading, computers, active } = useComputers()
  const { signedIn, withoutAccount } = useAmbioAccount()
  const feeds = useFeeds()
  const several = computers.length > 1
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const now = useMinuteClock()
  const [projectId, setProjectId] = useState('')
  const [pickingProject, setPickingProject] = useState(false)
  // Each computer's projects and conversations, keyed by computer; where each really lives.
  const places = useMemo(() => new Map(computers.flatMap(({ paired }) => paired.grants.projects.map(item => [keyOf(paired.host.id, item.id), {
    hostId: paired.host.id, workspaceId: item.id, converse: paired.grants.converse,
    name: several ? `${item.name} on ${paired.host.name}` : item.name,
  }] as const))), [computers, several])
  const projects = useMemo(() => [...places].map(([id, place]) => ({ id, name: place.name })), [places])
  const names = useMemo(() => new Map(projects.map(item => [item.id, item.name])), [projects])
  const conversations = useMemo(() => feeds.flatMap(({ hostId, view }) => view.conversations.map((summary): ConversationSummary & { hostId: string; ownId: string } => ({
    ...summary, id: keyOf(hostId, summary.id), workspaceId: keyOf(hostId, summary.workspaceId), hostId, ownId: summary.id,
  }))), [feeds])
  const project = projects.find(item => item.id === projectId)
  const scopedId = project?.id
  const sections = useMemo(() => {
    const scoped = scopedId ? projects.filter(item => item.id === scopedId) : projects
    return inboxSections(conversations, scoped).map(section => ({ ...section, data: section.conversations as typeof conversations }))
  }, [conversations, projects, scopedId])

  if (loading) return <View style={[styles.center, { backgroundColor: palette.background }]}><ActivityIndicator color={palette.accent} /></View>
  // First run: sign in or create an account, unless set up without one; then pair.
  if (!computers.length) return <Redirect href={signedIn || withoutAccount ? '/pair' : '/welcome'} />
  const startable = [...places].filter(([, place]) => place.converse)
  const canStart = startable.length > 0
  const projectOptions: PickerOption<string>[] = [
    { value: '', label: 'All projects', icon: 'folders' },
    ...projects.map(item => ({ value: item.id, label: item.name, icon: 'folder' as const })),
  ]
  // A project's own computer; else the computer used last, if it may start conversations, else the first that may.
  const start = (key?: string) => {
    const place = key ? places.get(key) : undefined
    const hostId = place?.hostId ?? (startable.some(([, item]) => item.hostId === active) ? active : startable[0]?.[1].hostId)
    router.push({ pathname: '/new', params: { ...(hostId ? { host: hostId } : {}), ...(place ? { workspaceId: place.workspaceId } : {}) } })
  }
  const stale = feeds.every(feed => feed.view.stale)
  const first = computers[0]!

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]}>
      <SectionList
        sections={sections}
        keyExtractor={item => item.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={[styles.list, { paddingTop: insets.top + 14, paddingBottom: insets.bottom + 22 }]}
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={styles.top}>
              <View style={styles.brand}>
                <Image source={require('../../assets/icon.png')} style={styles.logo} />
                <Text accessibilityRole="header" style={[type.display, styles.title, { color: palette.ink }]}>Sessions</Text>
              </View>
              {canStart && <Pressable accessibilityRole="button" accessibilityLabel="New conversation" onPress={() => start(scopedId)}
                style={({ pressed }) => [styles.newButton, { backgroundColor: palette.accent, opacity: pressed ? 0.78 : 1 }]}>
                <Icon name="new" color={palette.onAccent} size={18} />
                <Text style={[styles.newLabel, { color: palette.onAccent }]}>New</Text>
              </Pressable>}
            </View>
            <View style={styles.machines}>
              {computers.map(({ paired, state }) => (
                <MachineStatus key={paired.host.id} name={paired.host.name} status={state.status} onPress={() => router.push({ pathname: '/machine', params: { host: paired.host.id } })} />
              ))}
            </View>
            {/* With several computers each one's chip says how it stands. */}
            {!several && <ConnectionBanner status={first.state.status} stale={stale} />}
            {/* Plans agents wait on, from every computer: asked again as conversations change, and every half minute. */}
            {computers.map(({ paired }) => (
              <ComputerScope key={paired.host.id} hostId={paired.host.id}>
                <PlansToReview computer={several ? paired.host.name : undefined}
                  refresh={`${now}:${feeds.find(feed => feed.hostId === paired.host.id)?.view.conversations.reduce((latest, item) => Math.max(latest, item.updatedAt), 0) ?? 0}`} />
              </ComputerScope>
            ))}
            {!!projects.length && (
              <Pressable accessibilityRole={projects.length > 1 ? 'button' : undefined}
                accessibilityLabel={projects.length > 1 ? `Switch project, ${project?.name ?? 'All projects'}` : undefined}
                disabled={projects.length < 2} onPress={() => setPickingProject(true)}
                style={({ pressed }) => [styles.project, { backgroundColor: pressed ? palette.accentSoft : palette.raised, borderColor: palette.line }]}>
                <View style={[styles.projectIcon, { backgroundColor: palette.accentSoft }]}>
                  <Icon name={project || projects.length === 1 ? 'folder' : 'folders'} color={palette.accent} size={22} />
                </View>
                <View style={styles.projectText}>
                  <Text style={[styles.kicker, { color: palette.muted }]}>Project</Text>
                  <Text numberOfLines={2} style={[type.heading, { color: palette.ink }]}>{project?.name ?? (projects.length === 1 ? projects[0].name : 'All projects')}</Text>
                </View>
                {projects.length > 1 && <Icon name="down" color={palette.accent} size={15} />}
              </Pressable>
            )}
          </View>
        }
        renderSectionHeader={({ section }) => (
          <View style={styles.section}>
            <Text accessibilityRole="header" numberOfLines={1}
              style={[type.heading, { color: section.workspaceId ? palette.ink : palette.warning, flexShrink: 1 }]}>
              {scopedId && section.workspaceId ? 'Conversations' : section.title}
            </Text>
            {!section.workspaceId && <View style={[styles.count, { backgroundColor: palette.warningSurface }]}>
              <Text style={{ color: palette.warning, fontWeight: '700' }}>{section.data.length}</Text>
            </View>}
            <View style={styles.spacer} />
            {!!section.workspaceId && !scopedId && projects.length > 1 && canStart && (
              <Pressable accessibilityRole="button" accessibilityLabel={`New conversation in ${section.title}`} hitSlop={8} onPress={() => start(section.workspaceId)}
                style={({ pressed }) => [styles.compose, { backgroundColor: pressed ? palette.accentSoft : palette.surface }]}>
                <Icon name="new" color={palette.accent} size={16} />
              </Pressable>
            )}
          </View>
        )}
        renderSectionFooter={({ section }) => section.workspaceId && !section.data.length
          ? <Text style={[type.small, styles.none, { color: palette.muted }]}>No conversations yet</Text> : null}
        ListEmptyComponent={<Text style={[type.small, styles.none, { color: palette.muted }]}>No projects are available to this phone.</Text>}
        ItemSeparatorComponent={() => <View style={styles.separator} />}
        renderItem={({ item, section }) => (
          <ConversationRow summary={item} project={section.workspaceId ? undefined : names.get(item.workspaceId)} now={now}
            onPress={() => router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { host: item.hostId, workspaceId: places.get(item.workspaceId)?.workspaceId ?? '', conversationId: item.ownId } })} />
        )}
      />
      <Picker title="Projects" open={pickingProject} value={scopedId ?? ''} options={projectOptions} searchLabel="Search projects"
        onChoose={setProjectId} onClose={() => setPickingProject(false)} />
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { paddingHorizontal: 18 },
  header: { gap: 12, marginBottom: 6 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  brand: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, gap: 11 },
  logo: { width: 34, height: 34, borderRadius: 10 },
  title: { flexShrink: 1 },
  newButton: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 15, minHeight: 44, paddingHorizontal: 13 },
  newLabel: { fontSize: 15, fontWeight: '700' },
  project: { flexDirection: 'row', alignItems: 'center', gap: 13, borderRadius: 21, padding: 13, borderWidth: StyleSheet.hairlineWidth },
  projectIcon: { width: 45, height: 45, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  projectText: { flex: 1, gap: 3 },
  kicker: { fontSize: 12, fontWeight: '600' },
  machines: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  section: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 20, paddingBottom: 8, paddingHorizontal: 2, minHeight: 53 },
  count: { minWidth: 24, minHeight: 24, borderRadius: 12, paddingHorizontal: 5, justifyContent: 'center', alignItems: 'center' },
  separator: { height: 6 },
  spacer: { flex: 1 },
  compose: { width: 34, height: 34, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  none: { paddingHorizontal: 2, paddingVertical: 10 },
})
