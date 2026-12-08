import { useEffect, useMemo, useState } from 'react'
import { Redirect, router } from 'expo-router'
import { ActivityIndicator, Pressable, SectionList, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { inboxSections } from '@shared/remote/inbox.ts'
import { startingAgent } from '@shared/remote/turnChoice.ts'
import { useConnection, useFeed } from '../remote/connection'
import { ConnectionBanner } from '../ui/ConnectionBanner'
import { ConversationRow } from '../ui/ConversationRow'
import { MachineStatus } from '../ui/MachineStatus'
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

/**
 * Home, as coding agents' apps lay it out: the computer, what waits on you,
 * then each project with its conversations and a button to start one there,
 * and a message box at the bottom that opens a new chat.
 */
export default function Home() {
  const { loading, paired, status, agents, preferences } = useConnection()
  const feed = useFeed()
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const now = useMinuteClock()
  const projects = useMemo(() => paired?.grants.projects ?? [], [paired?.grants.projects])
  const names = useMemo(() => new Map(projects.map(item => [item.id, item.name])), [projects])
  const sections = useMemo(() => inboxSections(feed.conversations, projects).map(section => ({ ...section, data: section.conversations })), [feed.conversations, projects])

  if (loading) return <View style={styles.center}><ActivityIndicator /></View>
  if (!paired) return <Redirect href="/pair" />
  const canStart = paired.grants.converse
  const agent = startingAgent(agents, preferences)
  const start = (workspaceId?: string) => router.push(workspaceId ? { pathname: '/new', params: { workspaceId } } : '/new')

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]}>
      <SectionList
        sections={sections}
        keyExtractor={item => item.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={[styles.list, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 100 }]}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text accessibilityRole="header" style={[type.title, { color: palette.ink }]}>Ambio</Text>
            <MachineStatus name={paired.host.name} status={status} onPress={() => router.push('/machine')} />
            <ConnectionBanner status={status} stale={feed.stale} />
          </View>
        }
        renderSectionHeader={({ section }) => (
          <View style={styles.section}>
            <View style={styles.mark}>{!section.workspaceId && <View style={[styles.dot, { backgroundColor: palette.warning }]} />}</View>
            <Text numberOfLines={1} style={[type.heading, { color: section.workspaceId ? palette.ink : palette.warning, flexShrink: 1 }]}>{section.title}</Text>
            {!!section.workspaceId && <Text style={[type.small, { color: palette.faint }]}>{paired.host.name}</Text>}
            <View style={styles.spacer} />
            {!!section.workspaceId && canStart && (
              <Pressable accessibilityRole="button" accessibilityLabel={`New conversation in ${section.title}`} hitSlop={10} onPress={() => start(section.workspaceId)}
                style={({ pressed }) => [styles.compose, { backgroundColor: pressed ? palette.surface : 'transparent' }]}>
                <Text style={{ color: palette.ink, fontSize: 22, fontWeight: '300' }}>+</Text>
              </Pressable>
            )}
          </View>
        )}
        renderSectionFooter={({ section }) => section.workspaceId && !section.data.length
          ? <Text style={[type.small, styles.none, { color: palette.faint }]}>No conversations yet</Text> : null}
        renderItem={({ item, section }) => (
          <ConversationRow summary={item} project={section.workspaceId ? undefined : names.get(item.workspaceId)} now={now}
            onPress={() => router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { workspaceId: item.workspaceId, conversationId: item.id } })} />
        )}
      />
      {canStart && (
        <View pointerEvents="box-none" style={[styles.ask, { bottom: insets.bottom + 10 }]}>
          <Pressable accessibilityRole="button" accessibilityLabel="New conversation" onPress={() => start()}
            style={({ pressed }) => [styles.pill, { backgroundColor: pressed ? palette.surface : palette.raised, borderColor: palette.line }]}>
            <Text style={{ color: palette.ink, fontSize: 22, fontWeight: '300', width: 28, textAlign: 'center' }}>+</Text>
            <Text numberOfLines={1} style={{ flex: 1, color: palette.faint, fontSize: 17 }}>{agent ? `Ask ${agent.label}` : 'Start a conversation'}</Text>
          </Pressable>
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { paddingHorizontal: 8 },
  header: { gap: 12, paddingHorizontal: 8, marginBottom: 8 },
  section: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 12, paddingRight: 4, paddingTop: 20, paddingBottom: 4 },
  mark: { width: 18, alignItems: 'center' },
  dot: { width: 9, height: 9, borderRadius: 5 },
  spacer: { flex: 1 },
  compose: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  none: { paddingLeft: 40, paddingVertical: 8 },
  ask: { position: 'absolute', left: 14, right: 14 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 999, paddingHorizontal: 12, height: 54 },
})
