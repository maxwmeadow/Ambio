import { useState } from 'react'
import { router, useLocalSearchParams } from 'expo-router'
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { ReviewClaim, ReviewFile, ReviewView } from '@shared/remote/review.ts'
import { ComputerScope, useHostParam, useRead } from '../../../../remote/connection'
import { mono, type, usePalette } from '../../../../ui/theme'

const STATUS: Record<ReviewFile['status'], string> = { added: 'Added', modified: 'Changed', deleted: 'Deleted', renamed: 'Renamed' }

function Claim({ claim }: { claim: ReviewClaim }) {
  const palette = usePalette()
  const [open, setOpen] = useState(false)
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} disabled={!claim.evidence.length} onPress={() => setOpen(value => !value)}
      style={[styles.card, { backgroundColor: palette.surface, borderColor: claim.createsCycle ? palette.warning : palette.line }]}>
      <Text style={[type.heading, { color: palette.ink }]}>{claim.title}</Text>
      {!!claim.subtitle && <Text style={[type.small, { color: palette.muted }]}>{claim.subtitle}</Text>}
      {claim.createsCycle && <Text style={[type.small, { color: palette.warning, fontWeight: '600' }]}>Closes a dependency loop between systems</Text>}
      {!!claim.evidence.length && <Text style={[type.small, { color: palette.accent }]}>{open ? 'Hide the evidence' : `${claim.evidence.length} ${claim.evidence.length === 1 ? 'piece' : 'pieces'} of evidence`}</Text>}
      {open && claim.evidence.map((item, index) => (
        <View key={index} style={[styles.evidence, { borderColor: palette.line }]}>
          <Text style={[type.small, { color: palette.ink }]}>{item.label}</Text>
          {!!item.detail && <Text style={[type.small, { color: palette.muted }]}>{item.detail}</Text>}
        </View>
      ))}
    </Pressable>
  )
}

function Section({ title }: { title: string }) {
  const palette = usePalette()
  return <Text accessibilityRole="header" style={[type.caption, styles.section, { color: palette.muted }]}>{title}</Text>
}

function FileRow({ file, onPress }: { file: ReviewFile; onPress: () => void }) {
  const palette = usePalette()
  const slash = file.path.lastIndexOf('/')
  const folder = slash >= 0 ? file.path.slice(0, slash + 1) : ''
  const name = file.path.slice(slash + 1)
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${STATUS[file.status]} ${file.path}`} onPress={onPress}
      style={({ pressed }) => [styles.file, { borderColor: palette.line, backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
      <View style={styles.fileName}>
        <Text numberOfLines={1} style={{ color: palette.ink, fontFamily: mono, fontSize: 14 }}>{name}</Text>
        {!!folder && <Text numberOfLines={1} style={{ color: palette.faint, fontFamily: mono, fontSize: 12 }}>{folder}</Text>}
      </View>
      <Text style={[type.small, { color: palette.muted }]}>{STATUS[file.status]}</Text>
      {file.binary ? <Text style={[type.small, { color: palette.muted }]}>binary</Text> : (
        <Text style={[type.small, { fontFamily: mono }]}>
          <Text style={{ color: palette.success }}>+{file.additions}</Text> <Text style={{ color: palette.danger }}>{'−'}{file.deletions}</Text>
        </Text>
      )}
    </Pressable>
  )
}

/**
 * A conversation's work, judged from the phone (plan §5.3): what changed in
 * the architecture first, then the agent's own account, then the files.
 */
function ReviewScreen() {
  const hostParam = useHostParam()
  const { workspaceId, conversationId } = useLocalSearchParams<{ workspaceId: string; conversationId: string }>()
  const palette = usePalette()
  const { data, error, loading, reload } = useRead<ReviewView>('review.open', { conversationId }, conversationId)

  if (!data) {
    return <View style={styles.center}>{error ? <Text style={{ color: palette.danger, padding: 24, textAlign: 'center' }}>{error}</Text> : <ActivityIndicator />}</View>
  }
  return (
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}>
      {data.running && <Text style={[type.small, { color: palette.accent }]}>Still working: compared with the code as it is now.</Text>}
      {data.ownCheckout && <Text style={[type.small, { color: palette.muted }]}>The agent worked in a worktree of its own.</Text>}

      <Section title="Architecture" />
      {data.claims.length ? data.claims.map(claim => <Claim key={claim.id} claim={claim} />)
        : <Text style={[type.body, { color: palette.muted }]}>{data.mapUnavailable ? 'The map could not be read just now. Pull down to try again.' : 'No change to the architecture.'}</Text>}

      {data.notes.length > 0 && <>
        <Section title="What the agent said it did" />
        {data.notes.map((note, index) => (
          <View key={index} style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.line }]}>
            <Text style={[type.heading, { color: palette.ink }]}>{note.goal}</Text>
            {!!note.summary && <Text style={[type.body, { color: palette.ink }]}>{note.summary}</Text>}
            {note.notes.map((text, i) => <Text key={i} style={[type.small, { color: palette.muted }]}>{text}</Text>)}
          </View>
        ))}
      </>}

      <Section title={data.files.length ? `Files (${data.files.length})` : 'Files'} />
      {!data.recorded ? <Text style={[type.body, { color: palette.muted }]}>Ambio keeps file changes for Git projects only.</Text>
        : data.files.length ? (
          <View style={[styles.files, { backgroundColor: palette.surface, borderColor: palette.line }]}>
            {data.files.map(file => (
              <FileRow key={file.path} file={file} onPress={() => router.push({
                pathname: '/review/[workspaceId]/[conversationId]/file',
                params: { ...hostParam, workspaceId, conversationId, path: file.path, ...(file.previousPath ? { previousPath: file.previousPath } : {}) },
              })} />
            ))}
          </View>
        ) : <Text style={[type.body, { color: palette.muted }]}>No files changed.</Text>}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 16, gap: 10, paddingBottom: 48 },
  section: { marginTop: 12 },
  card: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 6 },
  evidence: { borderLeftWidth: 2, paddingLeft: 10, gap: 2 },
  files: { borderWidth: 1, borderRadius: 14, overflow: 'hidden' },
  file: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  fileName: { flex: 1, gap: 1 },
})

/** On the computer the route names (`host`), else the one used last. */
export default function Review() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><ReviewScreen /></ComputerScope>
}
