import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View, type ViewInstance } from 'react-native'
import { markPieces, type MarkedRun, type Marks } from '@shared/remote/turnMatches.ts'
import { tick } from './feedback'
import { Icon } from './Icon'
import { usePalette } from './theme'

/** Brings what holds the current match into view (useTranscript's `reveal`). */
export const RevealMatch = createContext<((view: ViewInstance) => void) | undefined>(undefined)

/** Around the part of a message that may hold the current match. `at` changes with each step. */
export function MatchPlace({ at, children }: { at?: string | number; children: ReactNode }) {
  const reveal = useContext(RevealMatch)
  const view = useRef<ViewInstance>(null)
  useEffect(() => {
    if (at === undefined) return
    // Once it is laid out: the row it is in may only just have opened.
    const frame = requestAnimationFrame(() => { if (view.current) reveal?.(view.current) })
    return () => cancelAnimationFrame(frame)
  }, [at, reveal])
  return <View ref={view} collapsable={false}>{children}</View>
}

/** Text split at its matches, inside a Text. */
export function MarkedRuns({ runs, at }: { runs: MarkedRun[]; at?: number }) {
  const palette = usePalette()
  return runs.map(({ text, nth }, index) => nth === undefined ? text : (
    <Text key={index} style={nth === at ? { backgroundColor: palette.foundHere, color: palette.onFoundHere } : { backgroundColor: palette.found, color: palette.onFound }}>{text}</Text>
  ))
}

/** A whole plain text with its matches lit, inside a Text. */
export function MarkedText({ text, marks }: { text: string; marks?: Marks }) {
  return marks ? <MarkedRuns runs={markPieces([text], marks.query)[0]} at={marks.at} /> : text
}

/** Steps through the matches in a conversation opened from search. */
export function MatchStepper({ index, total, step, onClose }: { index: number; total: number; step: (by: number) => void; onClose: () => void }) {
  const palette = usePalette()
  const button = (label: string, icon: 'up' | 'down' | 'close', onPress: () => void) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => { tick(); onPress() }}
      style={({ pressed }) => [styles.button, { opacity: pressed ? 0.6 : 1 }]}>
      <Icon name={icon} color={palette.onAccent} size={15} />
    </Pressable>
  )
  return (
    <View style={[styles.pill, { backgroundColor: palette.accent }]}>
      <Text accessibilityLiveRegion="polite" style={[styles.count, { color: palette.onAccent }]}>{Math.max(0, index) + 1} of {total}</Text>
      {button('Previous match', 'up', () => step(-1))}
      {button('Next match', 'down', () => step(1))}
      {button('Close matches', 'close', onClose)}
    </View>
  )
}

const styles = StyleSheet.create({
  pill: { position: 'absolute', top: 8, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', borderRadius: 22, paddingLeft: 16, paddingRight: 4, boxShadow: '0 3px 10px #0003' },
  count: { fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'], marginRight: 4 },
  button: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
})
