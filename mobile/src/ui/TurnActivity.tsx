import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Animated, Easing, Image, Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native'
import Motion, { FadeIn, LinearTransition, useReducedMotion } from 'react-native-reanimated'
import type { StepView, WorkItem } from '@shared/turnPresentation.ts'
import { activityRows, activityTime, recentActivity, type ActivityRow } from '@shared/remote/activity.ts'
import { AgentMark, agentName } from './Artwork'
import { Icon } from './Icon'
import { Markdown, type ReplyImages } from './Markdown'
import { tick } from './feedback'
import { MarkedText, MatchPlace } from './Marks'
import { rowText, type Marks } from '@shared/remote/turnMatches.ts'
import { findMatches } from '@shared/conversationSearch.ts'
import type { TurnMarks } from './useMatches'
import { mono, usePalette, type Palette } from './theme'

const day = require('../../assets/remote/lookout-day.png')
const birds = require('../../assets/remote/lookout-day-sky.png')
const night = require('../../assets/remote/lookout-night.png')
const stars = require('../../assets/remote/lookout-night-sky.png')

const move = LinearTransition.duration(230)
const appear = FadeIn.duration(180)

// Only the sky and the live dot move. Do not keep a JS frame loop running in the transcript.
function usePulse(period: number) {
  const progress = useRef(new Animated.Value(0)).current
  const reduced = useReducedMotion()
  useEffect(() => {
    if (reduced) return
    const animation = Animated.loop(Animated.timing(progress, {
      toValue: 1, duration: period, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    }))
    animation.start()
    return () => animation.stop()
  }, [progress, period, reduced])
  return progress
}

const Lookout = memo(function Lookout() {
  const dark = useColorScheme() === 'dark'
  const progress = usePulse(dark ? 4200 : 8600)
  const drift = (values: number[]) => progress.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: values })
  const sky = dark ? { opacity: drift([1, 0.65, 0.28, 0.65, 1]) } : {
    transform: [{ translateX: drift([0, 7, 0, -7, 0]) }, { translateY: drift([0, -1, 0, 1, 0]) }],
  }
  return (
    <Motion.View pointerEvents="none" style={styles.art} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Image source={dark ? night : day} resizeMode="contain" style={styles.layer} />
      <Animated.Image source={dark ? stars : birds} resizeMode="contain" style={[styles.layer, sky]} />
    </Motion.View>
  )
})

function LiveDot({ color }: { color: string }) {
  const progress = usePulse(1900)
  return <>
    <Animated.View style={[styles.dot, {
      backgroundColor: color,
      opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.42, 0] }),
      transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 2.7] }) }],
    }]} />
    <View style={[styles.dot, { backgroundColor: color }]} />
  </>
}

/** Isolate the clock so ticking never rebuilds a tool list, Markdown or a prompt. */
export function Clock({ start, end, color }: { start: number; end?: number; color: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (end !== undefined) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [end])
  return <Text style={[styles.time, { color }]}>{activityTime((end ?? now) - start)}</Text>
}

function ToolDetails({ step, palette, grouped, marks }: { marks?: Marks; step: StepView; palette: Palette; grouped: boolean }) {
  const [open, setOpen] = useState(false)
  const file = ['read', 'edit', 'list'].includes(step.badge)
  const name = step.fullName ?? (file && step.about ? step.about + '/' + step.name : step.name)
  const sections = step.details.filter(section => section.text !== name)
  const toggle = grouped && sections.length > 0
  const label = <Text selectable={!toggle} style={[styles.code, { color: palette.ink, flexShrink: 1 }]}><MarkedText text={name} marks={marks} /></Text>
  return <View style={styles.detail}>
    {toggle
      ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
          onPress={() => { tick(); setOpen(value => !value) }} style={styles.file}>
          {label}
          <Icon name={open ? 'down' : 'next'} size={11} color={palette.muted} />
        </Pressable>
      : label}
    {!file && !!step.about && <Text selectable style={[styles.code, { color: palette.muted }]}><MarkedText text={step.about} marks={marks} /></Text>}
    {(!toggle || open) && sections.map(section => <View key={section.label} style={styles.detail}>
      <Text style={{ color: palette.muted, fontSize: 12 }}>{section.label}</Text>
      <Text selectable style={[styles.code, { color: palette.ink }]}>{section.text}</Text>
    </View>)}
  </View>
}

function Details({ row, palette, rootPath, images, marks }: { marks?: Marks; row: ActivityRow; palette: Palette; images?: ReplyImages; rootPath?: string }) {
  const message = row.message
  return <View style={[styles.details, { backgroundColor: palette.surface }]}>
    {message?.kind === 'text' ? <Markdown text={message.text} rootPath={rootPath} images={images} marks={marks} size="small" />
      : message ? <Text selectable style={{ color: row.state === 'failed' ? palette.danger : palette.ink }}><MarkedText text={message.kind === 'error' ? row.label : message.text} marks={marks} /></Text>
        : row.steps.map((step, i) => <ToolDetails key={i} step={step} palette={palette} grouped={row.steps.length > 1} marks={marks} />)}
  </View>
}

function Step({ row, last, palette, rootPath, images, live, running, still, marks, here }: {
  marks?: Marks
  /** The current match is in this row. */
  here?: boolean
  row: ActivityRow; last: boolean; palette: Palette; images?: ReplyImages; rootPath?: string; live: boolean
  /** Its command still runs in the background. */
  running?: boolean
  /** Kept from before: whether it still runs is not known. */
  still?: boolean
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => { if (here) setOpen(true) }, [here])
  const active = (row.state === 'live' || !!running) && !still
  const failed = row.state === 'failed'
  const unknown = !!still && row.state === 'live'
  const label = unknown ? row.steps[0]?.name ?? 'Thinking' : row.label
  const icon = failed ? 'close' : row.state === 'waiting' || unknown ? 'later' : row.state === 'interrupted' ? 'stop' : 'check'
  const color = failed ? palette.danger : active ? palette.ink : palette.muted
  return <Motion.View layout={live ? move : undefined} entering={live ? appear : undefined}>
    {!last && <View style={[styles.line, { backgroundColor: palette.line }]} />}
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
      onPress={() => { tick(); setOpen(value => !value) }} style={({ pressed }) => [styles.task, pressed && { opacity: 0.65 }]}>
      <View style={styles.indicator}>
        {active ? <LiveDot color={palette.accent} /> : <Icon name={icon} color={failed ? palette.danger : palette.accent} size={15} />}
      </View>
      <Text numberOfLines={1} style={[styles.label, { color, fontWeight: active ? '600' : '400' }]}>{label}</Text>
      <Icon name={open ? 'down' : 'next'} size={12} color={palette.muted} />
    </Pressable>
    {open && <MatchPlace at={here ? row.key : undefined}><Details row={row} palette={palette} rootPath={rootPath} images={images} marks={marks} /></MatchPlace>}
  </Motion.View>
}

interface Props {
  /** The words a search lights up here. */
  marks?: TurnMarks
  client: string
  start?: number
  end?: number
  images?: ReplyImages
  rootPath?: string
  work?: WorkItem[]
  waiting?: boolean
  onMenu?: () => void
  /** What this turn left running after its reply: it says so, and the steps that started them stay live. */
  background?: { count: number; steps: ReadonlySet<string> }
  /** What this phone kept of a turn that had not ended: nothing in it moves until the computer says how it stands. */
  old?: boolean
}

export function TurnActivity({ client, start, end, rootPath, images, work, waiting, onMenu, background, marks, old }: Props) {
  const palette = usePalette()
  const working = end === undefined
  const phase = waiting ? 'waiting' : working ? 'running' : 'finished'
  const [expandedFor, setExpandedFor] = useState<typeof phase>()
  const expanded = expandedFor === phase
  const wanted = marks?.current?.part === 'step' ? marks.current.row : undefined
  useEffect(() => { if (wanted) setExpandedFor(phase) }, [wanted, phase])
  const showRows = (working && !waiting) || expanded
  const all = useMemo(() => showRows && work ? activityRows(work, rootPath, working) : [],
    [work, rootPath, working, showRows])
  const recent = recentActivity(all)
  const rows = expanded ? all : recent
  const canOpen = !!work?.length && (waiting || !working || all.length > recent.length || expanded)
  return <View>
    <View style={styles.heading}>
      <AgentMark client={client} />
      <Text numberOfLines={1} accessibilityActions={onMenu ? [{ name: 'actions', label: 'Reply actions' }] : undefined}
        onAccessibilityAction={onMenu} style={[styles.name, { color: palette.ink }]}>{agentName(client)}</Text>
      {start !== undefined && !(working && old) && <Pressable disabled={!canOpen} style={styles.timer}
        accessibilityRole={canOpen ? 'button' : 'text'} accessibilityState={canOpen ? { expanded } : undefined}
        accessibilityHint={canOpen ? 'Toggle activity details' : undefined}
        onPress={() => { tick(); setExpandedFor(expanded ? undefined : phase) }}>
        <Icon name="later" color={palette.muted} size={13} />
        <Clock start={start} end={end} color={palette.muted} />
        {canOpen && (waiting || !working || expanded) && <Icon name={expanded ? 'down' : 'next'} color={palette.muted} size={11} />}
      </Pressable>}
      {working && !waiting && !old && <Lookout />}
    </View>
    {!working && !!background?.count && (
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} accessibilityHint="Toggle activity details"
        onPress={() => { tick(); setExpandedFor(expanded ? undefined : phase) }} style={styles.task}>
        <View style={styles.indicator}><LiveDot color={palette.accent} /></View>
        <Text style={[styles.label, { color: palette.ink }]}>{background.count === 1 ? '1 background task running' : `${background.count} background tasks running`}</Text>
      </Pressable>
    )}
    {rows.map((row, index) => <Step key={row.key} row={row} last={index === rows.length - 1} palette={palette} rootPath={rootPath} images={images} live={working && !old} still={old}
      running={!working && !!background?.steps.has(row.key)} here={wanted === row.key} marks={wanted === row.key ? { query: marks!.query, at: 0 } : marks && findMatches(rowText(row), marks.query).length ? { query: marks.query } : undefined} />)}
    {working && !waiting && !old && !rows.length && <Text style={[styles.starting, { color: palette.muted }]}>{start === undefined ? 'Sending…' : 'Starting…'}</Text>}
  </View>
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48 },
  name: { fontSize: 16, fontWeight: '600', flexShrink: 1 },
  timer: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 4 },
  time: { fontSize: 13, fontVariant: ['tabular-nums'] },
  art: { flexGrow: 1, flexBasis: 0, height: 48, marginRight: -10, alignItems: 'flex-end' },
  layer: { position: 'absolute', right: 0, width: '100%', maxWidth: 133, height: '100%' },
  file: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, gap: 6 },
  task: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 10 },
  label: { flex: 1, fontSize: 15.5, lineHeight: 21, letterSpacing: -0.21, paddingVertical: 6 },
  starting: { fontSize: 15, paddingVertical: 8 },
  line: { position: 'absolute', top: 34, bottom: -10, width: 1, left: 9.5 },
  indicator: { width: 20, height: 20, alignSelf: 'flex-start', marginTop: 12, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4, position: 'absolute' },
  details: { paddingHorizontal: 12, paddingVertical: 8, marginLeft: 30, marginBottom: 10, gap: 4, borderRadius: 12 },
  detail: { gap: 3 },
  code: { fontFamily: mono, fontSize: 12, lineHeight: 19 },
})
