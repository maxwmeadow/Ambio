import { useEffect, useMemo, useState } from 'react'
import { Redirect, router } from 'expo-router'
import { ActivityIndicator, Pressable, ScrollView, SectionList, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { inboxSections } from '@shared/remote/inbox.ts'
import { useConnection, useFeed } from '../remote/connection'
import { Button } from '../ui/Button'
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
 * Home: the paired computer, then every conversation the phone may see in
 * three places: what needs you, what is working, and the rest.
 */
export default function Home() {
  const { loading, paired, status } = useConnection()
  const feed = useFeed()
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const now = useMinuteClock()
  const [project, setProject] = useState<string>()
  const projects = paired?.grants.projects ?? []
  const names = useMemo(() => new Map(projects.map(item => [item.id, item.name])), [projects])
  const sections = useMemo(() => inboxSections(project ? feed.conversations.filter(item => item.workspaceId === project) : feed.conversations)
    .map(section => ({ ...section, data: section.conversations })), [feed.conversations, project])

  if (loading) return <View style={styles.center}><ActivityIndicator /></View>
  if (!paired) return <Redirect href="/pair" />
  const canStart = status.kind === 'online' && paired.grants.converse

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]}>
      <SectionList
        sections={sections}
        keyExtractor={item => item.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={[styles.list, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 96 }]}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text accessibilityRole="header" style={[type.title, { color: palette.ink }]}>Ambio</Text>
            <MachineStatus name={paired.host.name} status={status} onPress={() => router.push('/machine')} />
            <ConnectionBanner status={status} stale={feed.stale} />
            {projects.length > 1 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
                {[{ id: undefined, name: 'All projects' }, ...projects].map(item => {
                  const selected = project === item.id
                  return (
                    <Pressable key={item.id ?? 'all'} accessibilityRole="button" accessibilityState={{ selected }} onPress={() => setProject(item.id)}
                      style={[styles.filter, { backgroundColor: selected ? palette.accent : palette.surface, borderColor: selected ? palette.accent : palette.line }]}>
                      <Text style={{ color: selected ? palette.onAccent : palette.ink, fontWeight: selected ? '600' : '400' }}>{item.name}</Text>
                    </Pressable>
                  )
                })}
              </ScrollView>
            )}
          </View>
        }
        renderSectionHeader={({ section }) => (
          <Text style={[type.caption, styles.section, { color: section.key === 'needs-you' ? palette.warning : palette.muted }]}>{section.title}</Text>
        )}
        renderItem={({ item }) => (
          <ConversationRow summary={item} project={projects.length > 1 ? names.get(item.workspaceId) : undefined} now={now}
            onPress={() => router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { workspaceId: item.workspaceId, conversationId: item.id } })} />
        )}
        ListEmptyComponent={feed.stale && status.kind !== 'online' ? undefined : (
          <View style={[styles.empty, { borderColor: palette.line }]}>
            <Text style={[type.heading, { color: palette.ink }]}>Nothing running yet</Text>
            <Text style={[type.small, { color: palette.muted, textAlign: 'center' }]}>
              Start a conversation and follow it here while the agent works on {paired.host.name}. Requests that need you show up first.
            </Text>
          </View>
        )}
      />
      <View pointerEvents="box-none" style={[styles.fab, { bottom: insets.bottom + 16 }]}>
        <Button label="New conversation" disabled={!canStart} onPress={() => router.push(project ? { pathname: '/new', params: { workspaceId: project } } : '/new')} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { paddingHorizontal: 16, gap: 10 },
  header: { gap: 12, marginBottom: 4 },
  filters: { gap: 8 },
  filter: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 },
  section: { marginTop: 14, marginBottom: 2 },
  empty: { marginTop: 24, borderWidth: 1, borderStyle: 'dashed', borderRadius: 16, padding: 24, alignItems: 'center', gap: 8 },
  fab: { position: 'absolute', left: 16, right: 16 },
})
