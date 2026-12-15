import { Stack, useLocalSearchParams } from 'expo-router'
import { FlatList, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { DiffLine } from '@shared/lineDiff.ts'
import type { ReviewFileDiff } from '@shared/remote/review.ts'
import { ComputerScope, useRead } from '../../../../remote/connection'
import { mono, type, usePalette, type Palette } from '../../../../ui/theme'

type Row = { key: string; line?: DiffLine; gap?: boolean }

function Line({ line, palette }: { line: DiffLine; palette: Palette }) {
  const background = line.kind === 'added' ? palette.successSurface : line.kind === 'removed' ? palette.dangerSurface : 'transparent'
  const sign = line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '
  return (
    <View style={[styles.line, { backgroundColor: background }]}>
      <Text style={[styles.number, { color: palette.faint }]}>{line.before ?? ''}</Text>
      <Text style={[styles.number, { color: palette.faint }]}>{line.after ?? ''}</Text>
      <Text style={[styles.code, { color: line.kind === 'added' ? palette.success : line.kind === 'removed' ? palette.danger : palette.faint }]}>{sign}</Text>
      <Text selectable style={[styles.code, { color: palette.ink }]}>{line.text || ' '}</Text>
    </View>
  )
}

/** One file's change in a conversation, line by line, as the computer diffed it. */
function FileDiffScreen() {
  const { conversationId, path, previousPath } = useLocalSearchParams<{ conversationId: string; path: string; previousPath?: string }>()
  const palette = usePalette()
  const { data, error } = useRead<ReviewFileDiff>('review.file', { conversationId, path, ...(previousPath ? { previousPath } : {}) }, `${conversationId}:${path}`)
  const name = path.split('/').pop() ?? path
  const rows: Row[] = (data?.diff?.hunks ?? []).flatMap((hunk, h) => [
    ...(h > 0 ? [{ key: `gap${h}`, gap: true }] : []),
    ...hunk.lines.map((line, i) => ({ key: `${h}:${i}`, line })),
  ])

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: name }} />
      <View style={[styles.header, { borderColor: palette.line }]}>
        <Text numberOfLines={2} style={[styles.path, { color: palette.muted }]}>{previousPath ? `${previousPath} → ${path}` : path}</Text>
        {!!rows.length && <Text style={[styles.counts]}>
          <Text style={{ color: palette.success }}>+{rows.filter(row => row.line?.kind === 'added').length}</Text>  <Text style={{ color: palette.danger }}>{'−'}{rows.filter(row => row.line?.kind === 'removed').length}</Text>
        </Text>}
      </View>
      {!data ? (
        error ? <View style={styles.center}><Text style={[type.body, { color: palette.muted, padding: 24, textAlign: 'center' }]}>{error}</Text></View>
          : <View accessible accessibilityLabel="Loading the change" accessibilityState={{ busy: true }} style={styles.loading}>
            {[0.62, 0.8, 0.45, 0.7, 0.55, 0.74].map((width, index) => <View key={index} style={[styles.loadingLine, { width: `${width * 100}%`, backgroundColor: palette.line }]} />)}
          </View>
      ) : data.binary || data.tooLarge || !rows.length ? (
        <Text style={[type.body, styles.note, { color: palette.muted }]}>
          {data.binary ? 'A binary file: nothing to show as text.' : data.tooLarge ? 'Too large to show here. Open it in Review Changes on the computer.' : 'No change to the text.'}
        </Text>
      ) : (
        <ScrollView horizontal contentContainerStyle={styles.wide}>
          <FlatList
            data={rows}
            keyExtractor={row => row.key}
            initialNumToRender={60}
            renderItem={({ item }) => item.gap
              ? <Text style={[styles.gap, { color: palette.faint, backgroundColor: palette.code }]}>{'⋯'}</Text>
              : <Line line={item.line!} palette={palette} />}
            ListFooterComponent={data.truncated ? <Text style={[type.small, styles.note, { color: palette.muted }]}>The rest of this file's change is on the computer.</Text> : undefined}
          />
        </ScrollView>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  path: { flex: 1, fontFamily: mono, fontSize: 12 },
  counts: { fontFamily: mono, fontSize: 13 },
  loading: { padding: 20, gap: 12 },
  loadingLine: { height: 11, borderRadius: 6 },
  note: { padding: 16 },
  wide: { minWidth: '100%' },
  line: { flexDirection: 'row', paddingRight: 16 },
  number: { fontFamily: mono, fontSize: 12, lineHeight: 18, width: 40, textAlign: 'right', paddingRight: 6 },
  code: { fontFamily: mono, fontSize: 12, lineHeight: 18, paddingRight: 6 },
  gap: { fontFamily: mono, fontSize: 12, paddingVertical: 2, paddingLeft: 92 },
})

/** On the computer the route names (`host`), else the one used last. */
export default function FileDiff() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><FileDiffScreen /></ComputerScope>
}
