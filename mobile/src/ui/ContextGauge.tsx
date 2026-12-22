import { useState } from 'react'
import { Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native'
import { contextLevel, contextLine, contextPercent, contextRows, contextWords, partColor, tokenCount, type ContextReading } from '@shared/agentContext.ts'
import { Sheet } from './Picker'
import { tick } from './feedback'
import { type, usePalette } from './theme'

const SIZE = 36
const STROKE = 2.5

/** One side of the ring: a half circle turned out from behind the middle line. */
function Half({ side, share, color }: { side: 'left' | 'right'; share: number; color: string }) {
  const right = side === 'right'
  return <View style={[styles.half, right ? { right: 0 } : { left: 0 }]}>
    <View style={[styles.circle, right ? { right: 0 } : { left: 0 }, {
      borderTopColor: color, [right ? 'borderRightColor' : 'borderLeftColor']: color,
      // Two borders make a half circle, 45 degrees off upright. It starts turned out of sight and comes round clockwise.
      transform: [{ rotate: `${(right ? 45 : -45) - 180 + share * 180}deg` }],
    }]} />
  </View>
}

/**
 * How full the agent's context window is, in the top bar as on the computer:
 * the percentage inside its ring, and a sheet with what fills it. An agent
 * that does not say has no gauge.
 */
export function ContextGauge({ context, agent }: { context: ContextReading; agent: string }) {
  const palette = usePalette()
  const dark = useColorScheme() === 'dark'
  const [open, setOpen] = useState(false)
  const percent = contextPercent(context)
  const level = contextLevel(context)
  const color = level === 'full' ? palette.danger : level === 'high' ? palette.warning : palette.accent
  const line = contextLine(context, agent)
  const rows = contextRows(context)
  const swatch = (id: string) => partColor(id)[dark ? 1 : 0]
  const share = (tokens: number) => `${Math.min(100, tokens / context.window * 100)}%` as const
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={`Context ${percent}% full`} onPress={() => { tick(); setOpen(true) }} style={styles.target}>
      {({ pressed }) => <View style={[styles.gauge, { backgroundColor: pressed || open ? palette.accentSoft : 'transparent' }]}>
        <View style={[styles.track, { borderColor: palette.line }]} />
        <Half side="right" share={Math.min(1, percent / 50)} color={color} />
        <Half side="left" share={Math.max(0, percent / 50 - 1)} color={color} />
        <Text allowFontScaling={false} style={[styles.number, { color, fontSize: percent === 100 ? 10.5 : 12 }]}>{percent}</Text>
      </View>}
    </Pressable>
    <Sheet title="Context" open={open} onClose={() => setOpen(false)}>
      <View style={styles.total}>
        <Text style={[styles.percent, { color: level === 'full' ? palette.danger : palette.ink }]}>{percent}%</Text>
        <Text style={[type.small, { color: palette.muted }]}>{contextWords(context)}</Text>
      </View>
      <View style={[styles.bar, { backgroundColor: palette.surface }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={styles.fill}>
          {context.parts?.length && level !== 'full'
            ? context.parts.map(part => <View key={part.id} style={{ width: share(part.tokens), backgroundColor: swatch(part.id) }} />)
            : <View style={{ width: share(context.used), backgroundColor: color }} />}
        </View>
        {!!context.compactsAt && <View style={[styles.mark, { left: share(context.compactsAt), backgroundColor: palette.ink }]} />}
      </View>
      {!!line && <Text style={[type.small, { color: level === 'normal' ? palette.muted : color }]}>{line}</Text>}
      <View>
        {rows.map((row, index) => <View key={row.id} style={[styles.row, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line }]}>
          {!!context.parts?.length && <View style={[styles.swatch, { backgroundColor: row.free ? palette.surface : swatch(row.id) }, row.free && { borderWidth: 1, borderColor: palette.line }]} />}
          <Text style={[type.body, { flex: 1, color: palette.ink }]}>{row.label}</Text>
          <Text style={[type.small, { color: palette.muted, fontVariant: ['tabular-nums'] }]}>{tokenCount(row.tokens)}</Text>
        </View>)}
      </View>
    </Sheet>
  </>
}

const styles = StyleSheet.create({
  target: { width: 44, height: 52, alignItems: 'center', justifyContent: 'center' },
  gauge: { width: SIZE, height: SIZE, borderRadius: SIZE / 2, alignItems: 'center', justifyContent: 'center' },
  track: { ...StyleSheet.absoluteFill, borderRadius: SIZE / 2, borderWidth: STROKE },
  half: { position: 'absolute', top: 0, width: SIZE / 2, height: SIZE, overflow: 'hidden' },
  circle: { position: 'absolute', top: 0, width: SIZE, height: SIZE, borderRadius: SIZE / 2, borderWidth: STROKE, borderColor: 'transparent' },
  number: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  total: { flexDirection: 'row', alignItems: 'baseline', gap: 9 },
  percent: { fontSize: 28, fontWeight: '700', letterSpacing: -0.4, fontVariant: ['tabular-nums'] },
  bar: { height: 10, borderRadius: 3, marginVertical: 8 },
  fill: { flex: 1, flexDirection: 'row', borderRadius: 3, overflow: 'hidden' },
  mark: { position: 'absolute', top: -3, bottom: -3, width: 2, borderRadius: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40 },
  swatch: { width: 10, height: 10, borderRadius: 3 },
})
