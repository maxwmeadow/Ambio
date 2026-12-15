import { useState } from 'react'
import { router, useLocalSearchParams } from 'expo-router'
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { ReviewClaim, ReviewFile, ReviewView } from '@shared/remote/review.ts'
import { ComputerScope, useHostParam, useRead } from '../../../../remote/connection'
import { Icon } from '../../../../ui/Icon'
import { mono, type, usePalette, type Palette } from '../../../../ui/theme'

const STATUS: Record<ReviewFile['status'], string> = { added: 'Added', modified: 'Changed', deleted: 'Deleted', renamed: 'Renamed' }

function statusColor(status: ReviewFile['status'], palette: Palette) {
  return status === 'added' ? palette.success : status === 'deleted' ? palette.danger : status === 'renamed' ? palette.warning : palette.accent
}

function Claim({ claim, last }: { claim: ReviewClaim; last: boolean }) {
  const palette = usePalette()
  const [open, setOpen] = useState(false)
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} disabled={!claim.evidence.length} onPress={() => setOpen(value => !value)}
      style={({ pressed }) => [styles.row, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line }, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
      <View style={[styles.mark, { backgroundColor: claim.createsCycle ? palette.warning : palette.accent }]} />
      <View style={styles.rowText}>
        <Text style={[type.heading, { color: palette.ink, fontSize: 16 }]}>{claim.title}</Text>
        {!!claim.subtitle && <Text style={[type.small, { color: palette.muted }]}>{claim.subtitle}</Text>}
        {claim.createsCycle && <Text style={[type.small, { color: palette.warning, fontWeight: '600' }]}>Closes a dependency loop between systems</Text>}
        {open && claim.evidence.map((item, index) => (
          <View key={index} style={[styles.evidence, { borderColor: palette.line }]}>
            <Text style={[type.small, { color: palette.ink }]}>{item.label}</Text>
            {!!item.detail && <Text style={[type.small, { color: palette.muted }]}>{item.detail}</Text>}
          </View>
        ))}
      </View>
      {!!claim.evidence.length && <Icon name={open ? 'down' : 'next'} color={palette.faint} size={14} />}
    </Pressable>
  )
}

function Section({ title, detail }: { title: string; detail?: string }) {
  const palette = usePalette()
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[type.heading, { color: palette.ink }]}>{title}</Text>
      {!!detail && <Text style={[type.small, { color: palette.muted }]}>{detail}</Text>}
    </View>
  )
}

function FileRow({ file, last, onPress }: { file: ReviewFile; last: boolean; onPress: () => void }) {
  const palette = usePalette()
  const slash = file.path.lastIndexOf('/')
  const folder = slash >= 0 ? file.path.slice(0, slash + 1) : ''
  const name = file.path.slice(slash + 1)
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${STATUS[file.status]} ${file.path}`} onPress={onPress}
      style={({ pressed }) => [styles.row, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line }, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
      <View style={[styles.mark, { backgroundColor: statusColor(file.status, palette) }]} />
      <View style={styles.rowText}>
        <Text numberOfLines={1} style={{ color: palette.ink, fontFamily: mono, fontSize: 14 }}>{name}</Text>
        <Text numberOfLines={1} style={[type.small, { color: palette.muted }]}>{STATUS[file.status]}{folder ? `  in ${folder}` : ''}</Text>
      </View>
      {file.binary ? <Text style={[type.small, { color: palette.muted }]}>Binary</Text> : (
        <Text style={[type.small, { fontFamily: mono }]}>
          <Text style={{ color: palette.success }}>+{file.additions}</Text>  <Text style={{ color: palette.danger }}>{'−'}{file.deletions}</Text>
        </Text>
      )}
      <Icon name="next" color={palette.faint} size={14} />
    </Pressable>
  )
}

function ReviewSkeleton() {
  const palette = usePalette()
  const fill = { backgroundColor: palette.line }
  return (
    <View accessible accessibilityLabel="Loading changes" accessibilityState={{ busy: true }} style={styles.content}>
      <View style={[fill, styles.bar, { width: '55%', height: 26 }]} />
      <View style={[fill, styles.bar, { width: '30%' }]} />
      <View style={[styles.card, { backgroundColor: palette.surface, marginTop: 22 }]}>
        {[0.7, 0.5, 0.62, 0.44].map((width, index) => (
          <View key={index} style={[styles.row, index < 3 && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line }]}>
            <View style={[fill, styles.mark]} />
            <View style={[styles.rowText, { gap: 7 }]}>
              <View style={[fill, styles.bar, { width: `${width * 100}%` }]} />
              <View style={[fill, styles.bar, { width: '35%', height: 9 }]} />
            </View>
          </View>
        ))}
      </View>
    </View>
  )
}

/**
 * A conversation's work, from the phone: how much changed, the files, then
 * what moved in the architecture and the agent's own account.
 */
function ReviewScreen() {
  const hostParam = useHostParam()
  const { workspaceId, conversationId } = useLocalSearchParams<{ workspaceId: string; conversationId: string }>()
  const palette = usePalette()
  const { data, error, loading, reload } = useRead<ReviewView>('review.open', { conversationId }, conversationId)

  if (!data) {
    return error
      ? <View style={styles.center}><Text style={[type.body, { color: palette.muted, textAlign: 'center' }]}>{error}</Text></View>
      : <ReviewSkeleton />
  }
  const added = data.files.reduce((sum, file) => sum + file.additions, 0)
  const removed = data.files.reduce((sum, file) => sum + file.deletions, 0)
  const headline = !data.recorded ? 'No file history' : data.files.length ? `${data.files.length} ${data.files.length === 1 ? 'file' : 'files'} changed` : 'No files changed'
  return (
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} tintColor={palette.muted} />}>
      <Text style={[type.title, { color: palette.ink }]}>{headline}</Text>
      {data.recorded && data.files.length > 0 && <Text style={[styles.totals, { fontFamily: mono }]}>
        <Text style={{ color: palette.success }}>+{added}</Text>   <Text style={{ color: palette.danger }}>{'−'}{removed}</Text>
      </Text>}
      {(data.running || data.ownCheckout || !data.recorded) && <View style={styles.tags}>
        {data.running && <Text style={[styles.tag, { color: palette.accent, backgroundColor: palette.accentSoft }]}>Still working</Text>}
        {data.ownCheckout && <Text style={[styles.tag, { color: palette.muted, backgroundColor: palette.surface }]}>In its own worktree</Text>}
        {!data.recorded && <Text style={[type.small, { color: palette.muted }]}>Ambio keeps file changes for Git projects only.</Text>}
      </View>}

      {data.files.length > 0 && (
        <View style={[styles.card, { backgroundColor: palette.surface, marginTop: 18 }]}>
          {data.files.map((file, index) => (
            <FileRow key={file.path} file={file} last={index === data.files.length - 1} onPress={() => router.push({
              pathname: '/review/[workspaceId]/[conversationId]/file',
              params: { ...hostParam, workspaceId, conversationId, path: file.path, ...(file.previousPath ? { previousPath: file.previousPath } : {}) },
            })} />
          ))}
        </View>
      )}

      <Section title="Architecture" detail={data.claims.length ? undefined : data.mapUnavailable ? 'The map could not be read just now. Pull down to try again.' : 'No change to the architecture.'} />
      {data.claims.length > 0 && <View style={[styles.card, { backgroundColor: palette.surface }]}>
        {data.claims.map((claim, index) => <Claim key={claim.id} claim={claim} last={index === data.claims.length - 1} />)}
      </View>}

      {data.notes.length > 0 && <>
        <Section title="What the agent said it did" />
        {data.notes.map((note, index) => (
          <View key={index} style={[styles.card, styles.note, { backgroundColor: palette.surface }]}>
            <Text style={[type.heading, { color: palette.ink, fontSize: 16 }]}>{note.goal}</Text>
            {!!note.summary && <Text style={[type.body, { color: palette.ink }]}>{note.summary}</Text>}
            {note.notes.map((text, i) => <Text key={i} style={[type.small, { color: palette.muted }]}>{text}</Text>)}
          </View>
        ))}
      </>}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 },
  content: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 48, gap: 6 },
  totals: { fontSize: 15 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  tag: { fontSize: 13, fontWeight: '600', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4, overflow: 'hidden' },
  section: { marginTop: 26, marginBottom: 4, gap: 2 },
  card: { borderRadius: 20, overflow: 'hidden' },
  note: { padding: 16, gap: 6, marginBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 58 },
  rowText: { flex: 1, gap: 2 },
  mark: { width: 4, alignSelf: 'stretch', borderRadius: 2 },
  evidence: { borderLeftWidth: 2, paddingLeft: 10, gap: 2, marginTop: 4 },
  bar: { height: 12, borderRadius: 6 },
})

/** On the computer the route names (`host`), else the one used last. */
export default function Review() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><ReviewScreen /></ComputerScope>
}
