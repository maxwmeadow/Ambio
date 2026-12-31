import { createContext, Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, Image, Pressable, StyleSheet, Text, useColorScheme, View, type StyleProp, type TextStyle } from 'react-native'
import Motion, { FadeIn, LinearTransition, useReducedMotion } from 'react-native-reanimated'
import { activityBlocks } from '@shared/agentActivity.ts'
import { normalizeThinkingText } from '@shared/agentChat.ts'
import { betweenSteps, errorLine, stepGroup, stepLabel, stepView, tasksReturned, thinkingMark, workSummary, type WorkItem } from '@shared/turnPresentation.ts'
import { saidRequest, turnNotice } from '@shared/agentSessions.ts'
import { AgentLetter, TurnNotice } from './TurnNotice'
import { activityTime } from '@shared/remote/activity.ts'
import { AgentMark, agentName } from './Artwork'
import { Icon } from './Icon'
import { Markdown, type ReplyImages } from './Markdown'
import { tick } from './feedback'
import { MarkedText, MatchPlace } from './Marks'
import type { Marks } from '@shared/remote/turnMatches.ts'
import type { TurnMarks } from './useMatches'
import { mono, usePalette, type Palette } from './theme'

const day = require('../../assets/remote/lookout-day.png')
const birds = require('../../assets/remote/lookout-day-sky.png')
const night = require('../../assets/remote/lookout-night.png')
const stars = require('../../assets/remote/lookout-night-sky.png')

const move = LinearTransition.duration(230)
const appear = FadeIn.duration(180)

// Only the sky and the words for live work move. Do not keep a JS frame loop running in the transcript.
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

/** Words for a tool call or a command that still runs. They breathe, as the desktop's shimmer does; nothing else moves. */
function LiveText({ live, style, children }: { live: boolean; style?: StyleProp<TextStyle>; children: ReactNode }) {
  return live ? <Breathing style={style}>{children}</Breathing> : <Text numberOfLines={1} style={style}>{children}</Text>
}

function Breathing({ style, children }: { style?: StyleProp<TextStyle>; children: ReactNode }) {
  const progress = usePulse(2100)
  return <Animated.Text numberOfLines={1} style={[style, { opacity: progress.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 0.5, 1] }) }]}>{children}</Animated.Text>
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

/** What the agent is doing while it works, with how long it has been quiet, as the desktop says it. Ticks alone, like the clock. */
function UnderWay({ items, agent, style }: { items: WorkItem[]; agent: string; style?: StyleProp<TextStyle> }) {
  const [now, setNow] = useState(Date.now)
  const last = items.at(-1)
  const said = `${items.length}:${last?.key}:${last?.status}:${last?.text.length}`
  const [heard, setHeard] = useState({ said, at: now })
  if (heard.said !== said) setHeard({ said, at: Date.now() })
  const mark = thinkingMark(items)
  const [thought, setThought] = useState({ mark, at: now })
  if (thought.mark !== mark) setThought({ mark, at: Date.now() })
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <Text numberOfLines={1} style={style}>{betweenSteps(items, agent, Math.max(0, now - heard.at), Math.max(0, now - thought.at)) ?? 'Working…'}</Text>
}

/** What every part of one turn's work is drawn with. */
interface WorkContext {
  palette: Palette
  rootPath?: string
  images?: ReplyImages
  marks?: TurnMarks
  working: boolean
  /** Kept from before: whether anything here still runs is not known. */
  old: boolean
  /** Steps whose command still runs in the background after the reply. */
  background?: ReadonlySet<string>
}

/** The search's words in one item, and whether it is the match the person is at. */
function marksOf(marks: TurnMarks | undefined, key: string): { here: boolean; marks?: Marks } {
  const here = marks?.current?.part === 'step' && marks.current.row === key
  return { here, ...(marks ? { marks: { query: marks.query, ...(here ? { at: 0 } : {}) } } : {}) }
}

/** Reads what a step was asked and answered, when the conversation came without it. */
export const LoadStep = createContext<(itemId: string) => Promise<void>>(async () => {})

/**
 * One tool call, on one line laid out like a group's: the word for what it
 * did, what it acted on, and how it went when that needs saying. In a group's
 * list (`listed`) the words share a column, so what each acted on lines up.
 */
function Step({ item, context, listed }: { item: WorkItem; context: WorkContext; listed?: boolean }) {
  const { palette, rootPath, working, old, background } = context
  const { here, marks } = marksOf(context.marks, item.key)
  const [open, setOpen] = useState(false)
  useEffect(() => { if (here) setOpen(true) }, [here])
  const load = useContext(LoadStep)
  const [unread, setUnread] = useState(false)
  useEffect(() => {
    if (!open || !item.cut) return
    let current = true
    setUnread(false)
    load(item.key).catch(() => { if (current) setUnread(true) })
    return () => { current = false }
  }, [open, item.cut, item.key, load])
  const step = stepView(item, rootPath, working)
  const live = !old && (step.live || !!background?.has(item.key))
  const state = old && step.live ? '' : step.state
  return <MatchPlace at={here ? item.key : undefined}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
      onPress={() => { tick(); setOpen(value => !value) }} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      <Icon name={open ? 'down' : 'next'} size={11} color={palette.muted} />
      <Text style={[styles.rowTitle, listed && styles.listed, { color: step.badge === 'ambio' ? palette.accent : palette.muted }]}>{step.verb}</Text>
      <View style={styles.what}>
        {!!step.subagent && <Text numberOfLines={1} style={[styles.quiet, { color: palette.muted }]}>{step.subagent}</Text>}
        <LiveText live={live} style={[step.badge === 'ambio' ? styles.ambio : styles.code, { color: palette.ink }]}><MarkedText text={step.name} marks={marks} /></LiveText>
      </View>
      {!!state && <Text style={[styles.quiet, { color: step.failed ? palette.danger : palette.muted }]}>{state}</Text>}
    </Pressable>
    {open && <View style={[styles.details, { backgroundColor: palette.surface }]}>
      <Text selectable style={[styles.code, { color: palette.ink }]}><MarkedText text={step.fullName ?? step.name} marks={marks} /></Text>
      {!!step.about && !step.fullName && <Text selectable style={[styles.code, { color: palette.muted }]}><MarkedText text={step.about} marks={marks} /></Text>}
      {step.details.filter(section => section.text !== step.name).map(section => <View key={section.label} style={styles.section}>
        <Text style={[styles.quiet, { color: palette.muted }]}>{section.label}</Text>
        <Text selectable style={[styles.code, { color: palette.ink }]}>{section.text}</Text>
      </View>)}
      {item.cut && <Text style={[styles.quiet, { color: palette.muted }]}>{unread ? 'Could not load this step. Close and open it to try again.' : 'Loading…'}</Text>}
    </View>}
  </MatchPlace>
}

/** Consecutive tool calls under one line, which names the one under way. */
function StepGroup({ items, context }: { items: WorkItem[]; context: WorkContext }) {
  const { palette, rootPath, working, old, background } = context
  const [open, setOpen] = useState(false)
  const wanted = items.some(item => marksOf(context.marks, item.key).here)
  useEffect(() => { if (wanted) setOpen(true) }, [wanted])
  const summary = stepGroup(items, rootPath, working && !old)
  const still = summary.running || old ? undefined : items.findLast(item => background?.has(item.key))
  const running = summary.running ?? (still && stepLabel(still, rootPath))
  const said = running && !open ? running : summary.detail
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
      onPress={() => { tick(); setOpen(value => !value) }} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      <Icon name={open ? 'down' : 'next'} size={11} color={running ? palette.accent : palette.muted} />
      <Text style={[styles.rowTitle, { color: running ? palette.accent : palette.ink }]}>{summary.title}</Text>
      {!!said && <View style={styles.what}><LiveText live={!!running && !open} style={[styles.quiet, { color: running && !open ? palette.accent : palette.muted }]}>{said}</LiveText></View>}
    </Pressable>
    {open && <View style={[styles.steps, { borderColor: palette.line }]}>
      {items.map(item => <Step key={item.key} item={item} context={context} listed />)}
    </View>}
  </View>
}

/** A lead's finished tasks, and how one is drawn, for the work it came back in the middle of. */
export const FinishedTasks = createContext<{ ids: ReadonlySet<string>; line: (id: string) => ReactNode }>({ ids: new Set(), line: () => null })

/** What the agent thought, said or was told between its tool calls. */
function Said({ item, context }: { item: WorkItem; context: WorkContext }) {
  const { palette, rootPath, images } = context
  const { here, marks } = marksOf(item.kind === 'thinking' ? undefined : context.marks, item.key)
  const sent = saidRequest(item.kind === 'sent' ? item.text : '')
  return <MatchPlace at={here ? item.key : undefined}>
    {item.kind === 'error' ? <Text selectable style={[styles.said, { color: palette.danger }]}><MarkedText text={errorLine(item.text, rootPath)} marks={marks} /></Text>
      : item.kind === 'sent' && turnNotice(item.text) ? <TurnNotice text={item.text} />
      : sent.from || sent.lead ? <AgentLetter from={sent.from}><Markdown size="work" text={sent.text} rootPath={rootPath} images={images} /></AgentLetter>
      : item.kind === 'sent' ? <View style={[styles.sent, { backgroundColor: palette.accent }]}>
        <Text selectable style={{ color: palette.onAccent, fontSize: 17, lineHeight: 24 }}>{sent.text === item.text ? <MarkedText text={item.text} marks={marks} /> : sent.text}</Text>
      </View>
        : item.kind === 'compacted' ? <Text style={[styles.quiet, { color: palette.muted }]}>{item.text}</Text>
        : <Markdown size="work" text={item.kind === 'thinking' ? normalizeThinkingText(item.text) : item.text} rootPath={rootPath} images={images} marks={marks} />}
  </MatchPlace>
}

interface Props {
  /** The words a search lights up here. */
  marks?: TurnMarks
  client: string
  start?: number
  end?: number
  /** What it did folds away: its answer follows, or it ran out of usage (turnFolds). */
  folds?: boolean
  images?: ReplyImages
  rootPath?: string
  work?: WorkItem[]
  /** It asked the person something and waits for the answer. */
  waiting?: boolean
  /** Its conversation is being compacted, which is said beside it. */
  compacting?: boolean
  onMenu?: () => void
  /** What this turn left running after its reply: it says so, and the steps that started them stay live. */
  background?: { count: number; steps: ReadonlySet<string> }
  /** What this phone kept of a turn that had not ended: nothing in it moves until the computer says how it stands. */
  old?: boolean
}

/**
 * The agent's name, then its work as on the desktop (AgentTurn.tsx): open
 * while it works, with what it thinks and says in the clear and its tool
 * calls grouped between, then folded above the answer or the usage line.
 */
export function TurnActivity({ client, start, end, folds, rootPath, images, work = [], waiting, compacting, onMenu, background, marks, old = false }: Props) {
  const palette = usePalette()
  const working = end === undefined
  // What the person chose holds until the turn ends; then it folds, or stays open when how it ended needs reading.
  const [chosen, setChosen] = useState<{ working: boolean; open: boolean }>()
  const open = chosen?.working === working ? chosen.open : !folds
  const wanted = marks?.current?.part === 'step' ? marks.current.row : undefined
  useEffect(() => { if (wanted) setChosen({ working, open: true }) }, [wanted, working])
  const still = working ? 0 : background?.count ?? 0
  const live = !old && (working ? !waiting : still > 0)
  const summary = working && !old ? start === undefined ? 'Sending…' : waiting ? 'Waiting for you' : 'Working…'
    : still ? still === 1 ? '1 background task running' : `${still} background tasks running`
      : workSummary(work, start, end)
  const blocks = useMemo(() => open ? activityBlocks(work) : [], [open, work])
  const finished = useContext(FinishedTasks)
  const returned = tasksReturned(work, finished.ids)
  const context: WorkContext = { palette, rootPath, images, marks, working, old, background: working ? undefined : background?.steps }
  return <View>
    <View style={styles.heading}>
      <AgentMark client={client} />
      <Text numberOfLines={1} accessibilityActions={onMenu ? [{ name: 'actions', label: 'Reply actions' }] : undefined}
        onAccessibilityAction={onMenu} style={[styles.name, { color: palette.ink }]}>{agentName(client)}</Text>
      {start !== undefined && working && !old && <Clock start={start} color={palette.muted} />}
      {working && !waiting && !old && <Lookout />}
    </View>
    {(!!work.length || working && !old || still > 0) && <Pressable disabled={!work.length}
      accessibilityRole={work.length ? 'button' : 'text'} accessibilityState={work.length ? { expanded: open } : undefined}
      onPress={() => { tick(); setChosen({ working, open: !open }) }} style={({ pressed }) => [styles.fold, pressed && styles.pressed]}>
      {!!work.length && <Icon name={open ? 'down' : 'next'} size={12} color={palette.muted} />}
      {summary === 'Working…' && !compacting ? <UnderWay items={work} agent={agentName(client)} style={[styles.summary, { color: palette.muted }]} />
        : <LiveText live={live && still > 0} style={[styles.summary, { color: palette.muted }]}>{summary}</LiveText>}
    </Pressable>}
    {!!blocks.length && <View style={[styles.work, { borderColor: palette.line }]}>
      {blocks.map(block => {
        const key = block.kind === 'group' ? block.key : block.item.key
        return <Motion.View key={key} layout={live && working ? move : undefined} entering={live && working ? appear : undefined}>
          {block.kind === 'group' ? <StepGroup items={block.items} context={context} />
            : returned.has(key) ? <View style={styles.tasks}>{returned.get(key)!.map(id => <Fragment key={id}>{finished.line(id)}</Fragment>)}</View>
            : block.item.kind === 'tool' ? <Step item={block.item} context={context} />
              : <Said item={block.item} context={context} />}
        </Motion.View>
      })}
    </View>}
  </View>
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48 },
  name: { fontSize: 16, fontWeight: '600', flexShrink: 1 },
  time: { fontSize: 13, fontVariant: ['tabular-nums'] },
  art: { flexGrow: 1, flexBasis: 0, height: 48, marginRight: -10, alignItems: 'flex-end' },
  layer: { position: 'absolute', right: 0, width: '100%', maxWidth: 133, height: '100%' },
  pressed: { opacity: 0.65 },
  fold: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, minHeight: 44, paddingRight: 12 },
  summary: { fontSize: 15, fontWeight: '500' },
  tasks: { gap: 6, paddingVertical: 2 },
  work: { gap: 6, marginLeft: 5, paddingLeft: 13, borderLeftWidth: 2, marginBottom: 6 },
  said: { fontSize: 15.5, lineHeight: 22 },
  // The person's own bubble (PromptBubble), said mid-turn.
  sent: { alignSelf: 'flex-end', maxWidth: '87%', borderRadius: 23, borderBottomRightRadius: 6, paddingHorizontal: 14, paddingVertical: 10, marginVertical: 4 },
  // Every tool line, alone or a run of them. A run's guide falls from its
  // chevron and its rows start under its title (5 + 2 + 11 = 11 + 7).
  row: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44 },
  rowTitle: { fontSize: 14.5, fontWeight: '500' },
  listed: { minWidth: 46 },
  steps: { marginLeft: 5, paddingLeft: 11, borderLeftWidth: 2 },
  what: { flex: 1, minWidth: 0 },
  ambio: { fontSize: 14, fontWeight: '600' },
  quiet: { fontSize: 13 },
  details: { paddingHorizontal: 12, paddingVertical: 9, marginBottom: 8, gap: 6, borderRadius: 12 },
  section: { gap: 3 },
  code: { fontFamily: mono, fontSize: 12.5, lineHeight: 19 },
})
