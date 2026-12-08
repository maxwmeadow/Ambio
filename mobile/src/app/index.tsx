import { Redirect, router } from 'expo-router'
import { ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native'
import type { ConversationSummary } from '@shared/remote/changes.ts'
import { useConnection, useFeed } from '../remote/connection'
import { Button } from '../ui/Button'
import { ConnectionBanner } from '../ui/ConnectionBanner'
import { usePalette } from '../ui/theme'

const STATUS: Record<ConversationSummary['status'], string> = { idle: '', starting: 'Starting', running: 'Working', stopping: 'Stopping' }

/** Conversations on the paired computer, newest first, the ones running on top. */
export default function Inbox() {
  const { loading, paired, status, forget } = useConnection()
  const feed = useFeed()
  const palette = usePalette()
  if (loading) return <View style={styles.center}><ActivityIndicator /></View>
  if (!paired) return <Redirect href="/pair" />
  const projects = new Map(paired.grants.projects.map(project => [project.id, project.name]))
  const conversations = [...feed.conversations].sort((a, b) => Number(b.status !== 'idle') - Number(a.status !== 'idle') || b.updatedAt - a.updatedAt)
  return (
    <View style={styles.screen}>
      <ConnectionBanner status={status} stale={feed.stale} />
      <FlatList
        data={conversations}
        keyExtractor={item => item.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Text style={[styles.empty, { color: palette.muted }]}>No conversations yet. Start one, and follow it here while the agent works on {paired.host.name}.</Text>}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { workspaceId: item.workspaceId, conversationId: item.id } })}
            style={[styles.row, { backgroundColor: palette.surface, borderColor: palette.line }]}
          >
            <Text numberOfLines={1} style={[styles.title, { color: palette.ink }]}>{item.title ?? 'Conversation'}</Text>
            <Text style={{ color: item.status === 'idle' ? palette.muted : palette.accent }}>
              {[projects.get(item.workspaceId) ?? 'Project', STATUS[item.status] || (item.lastOutcome && item.lastOutcome !== 'completed' ? item.lastOutcome : '')].filter(Boolean).join(', ')}
            </Text>
          </Pressable>
        )}
      />
      <View style={styles.footer}>
        <Button label="New conversation" disabled={status.kind !== 'online' || !paired.grants.converse} onPress={() => router.push('/new')} />
        <Button label={`Forget ${paired.host.name}`} kind="secondary" onPress={() => Alert.alert('Forget this computer?', 'You will need a new pairing code from the computer to connect again.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Forget', style: 'destructive', onPress: () => { void forget() } },
        ])} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 16, gap: 10 },
  empty: { textAlign: 'center', marginTop: 40, fontSize: 15, lineHeight: 21 },
  row: { borderWidth: 1, borderRadius: 12, padding: 14, gap: 4 },
  title: { fontSize: 16, fontWeight: '600' },
  footer: { padding: 16, gap: 10 },
})
