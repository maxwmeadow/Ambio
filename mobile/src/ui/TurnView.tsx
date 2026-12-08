import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { TurnItem } from '@shared/remote/changes.ts'
import type { TurnState } from '@shared/remote/projection.ts'
import { usePalette, type Palette } from './theme'

const OUTCOME: Record<string, string> = {
  completed: 'Finished', failed: 'Failed', 'launch-failed': "Didn't start", stopped: 'Stopped',
  interrupted: 'Cut off', unknown: 'Unknown: check on your computer before sending it again',
}

function ToolRow({ item, palette }: { item: TurnItem; palette: Palette }) {
  const [open, setOpen] = useState(false)
  const detail = item.tool?.input || item.tool?.output || item.tool?.diff
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} disabled={!detail} onPress={() => setOpen(value => !value)}
      style={[styles.tool, { borderColor: palette.line }]}>
      <Text numberOfLines={open ? undefined : 1} style={{ color: palette.muted, fontSize: 13 }}>
        {item.tool?.name || item.text}{item.tool?.status && item.tool.status !== 'completed' ? `  ${item.tool.status}` : ''}
      </Text>
      {open && !!detail && <Text selectable style={[styles.code, { color: palette.ink }]}>{[item.tool?.input, item.tool?.output, item.tool?.diff].filter(Boolean).join('\n\n')}</Text>}
    </Pressable>
  )
}

/** One turn: what was asked, what the agent did and said, and how it ended. */
export function TurnView({ turn }: { turn: TurnState }) {
  const palette = usePalette()
  const by = turn.by.kind === 'device' ? `From ${turn.by.name}` : turn.by.kind === 'desktop' ? 'From your computer' : ''
  return (
    <View style={styles.turn}>
      <View style={[styles.request, { backgroundColor: palette.accent }]}>
        <Text selectable style={{ color: palette.onAccent, fontSize: 16 }}>{turn.request.text}</Text>
        <Text style={{ color: palette.onAccent, opacity: 0.7, fontSize: 12 }}>{[by, turn.request.plan ? 'Plan' : ''].filter(Boolean).join(', ')}</Text>
      </View>
      {turn.items.map(item => item.kind === 'tool' ? <ToolRow key={item.id} item={item} palette={palette} />
        : item.kind === 'thinking' ? <Text key={item.id} numberOfLines={2} style={{ color: palette.muted, fontStyle: 'italic' }}>{item.text}</Text>
        : item.kind === 'error' ? <Text key={item.id} style={{ color: palette.danger }}>{item.text}</Text>
        : <Text key={item.id} selectable style={{ color: palette.ink, fontSize: 16, lineHeight: 22 }}>{item.text}</Text>)}
      {turn.ended
        ? <Text style={{ color: turn.ended.outcome === 'completed' ? palette.muted : palette.danger, fontWeight: '600' }}>
            {OUTCOME[turn.ended.outcome] ?? turn.ended.outcome}{turn.ended.detail && turn.ended.outcome !== 'completed' ? `. ${turn.ended.detail}` : ''}
          </Text>
        : <Text style={{ color: palette.muted }}>Working…</Text>}
    </View>
  )
}

const styles = StyleSheet.create({
  turn: { gap: 10 },
  request: { alignSelf: 'flex-end', maxWidth: '88%', borderRadius: 14, padding: 12, gap: 4 },
  tool: { borderLeftWidth: 2, paddingLeft: 8, paddingVertical: 2, gap: 6 },
  code: { fontFamily: 'Menlo', fontSize: 12 },
})
