import { useEffect, useMemo, useRef, useState } from 'react'
import { Animated, Easing, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native'
import { useReducedMotion } from 'react-native-reanimated'
import type { ConversationSummary } from '@shared/remote/changes.ts'
import { taskOf, type Nesting, type Placement, type Session } from '@shared/remote/liveInbox.ts'
import { ago, standing } from '@shared/remote/inbox.ts'
import { delegationLive, delegationMark, delegationPage, delegationSentence, delegationWords, moreTasksLabel, TASK_PAGE, teamLine } from '@shared/teamTasks.ts'
import { AgentMark, agentName, TeamMark } from './Artwork'
import { Icon } from './Icon'
import { Clock } from './TurnActivity'
import { tick } from './feedback'
import { usePalette } from './theme'

function Wave({ color }: { color: string }) {
  const phase = useRef(new Animated.Value(0)).current
  const reduced = useReducedMotion()
  useEffect(() => {
    if (reduced) return
    const motion = Animated.loop(Animated.timing(phase, {
      toValue: 1, easing: Easing.linear, duration: 1300, useNativeDriver: true, isInteraction: false,
    }))
    motion.start()
    return () => motion.stop()
  }, [phase, reduced])
  return <View style={styles.wave} accessible={false}>
    {[[0.4, 1, 0.6, 0.3, 0.4], [1, 0.6, 0.3, 0.4, 1], [0.6, 0.3, 0.4, 1, 0.6]].map((outputRange, i) => (
      <Animated.View key={i} style={[styles.bar, { backgroundColor: color, transform: [{ scaleY: phase.interpolate({
        inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange,
      }) }] }]} />
    ))}
  </View>
}

export interface RowActions {
  placement?: Placement
  revealed: boolean
  reveal: (open: boolean) => void
  menu: () => void
  pin: () => void
  archive: () => void
}

/** A lead's team, unfolded or not, and how one of its tasks opens. */
export interface TeamActions { open: boolean; toggle: () => void; onTask: (task: Session) => void }

const width = 146

/*
 * The tree. Each level's line hangs from the middle of the icon above it, and
 * a nested row starts right after its line, so a deeper level costs little
 * width. Past the third level rows stay where they are.
 */
const STEP = 20, FIRST = 21, ELBOW = 7, DEEPEST = 3
const lineAt = (level: number) => FIRST + (Math.min(level, DEEPEST) - 1) * STEP
const startOf = (depth: number) => depth ? lineAt(depth) + ELBOW + 4 : 10

/** The lines beside a nested row: one for each level that goes on below it, and the elbow into the row. */
function Tree({ lines }: { lines: boolean[] }) {
  const palette = usePalette()
  const line = { backgroundColor: palette.faint }
  return <>
    {lines.map((goesOn, index) => {
      const own = index === lines.length - 1
      if (!own && (!goesOn || index + 1 >= DEEPEST)) return null
      return <View key={index} pointerEvents="none" style={[styles.line, line, { left: lineAt(index + 1), top: 0 }, goesOn ? { bottom: 0 } : { height: '50%' }]} />
    })}
    {lines.length > 0 && <View pointerEvents="none" style={[styles.line, line, { left: lineAt(lines.length), top: '50%', width: ELBOW, height: 1.5 }]} />}
  </>
}

/**
 * One session: its title on one line, and under it what it is doing and for
 * how long. A session that started others, or handed tasks to a team, has
 * them under it on the same card.
 */
export function ConversationRow({ summary, project, now, onPress, first, last, actions, activity, nesting, onFold, team }: {
  summary: ConversationSummary; project?: string; now: number; onPress: () => void; first: boolean; last: boolean
  actions?: RowActions; activity?: { start: number; label?: string }
  /** Its place among the sessions that started each other. */
  nesting?: Nesting; onFold?: () => void
  team?: TeamActions
}) {
  const palette = usePalette()
  const tasks = nesting?.tasks?.map(taskOf)
  const counted = tasks && teamLine(tasks)
  const live = tasks?.filter(delegationLive) ?? []
  // A folded row speaks for the most urgent session it hides.
  const spoken = standing(nesting?.speaks ?? summary)
  // Between its own turns a lead is still at work while its team is.
  const teamWorks = spoken.tone !== 'working' && spoken.tone !== 'attention' && live.length > 0
  const tone = counted?.needsYou ? 'attention' : teamWorks ? 'working' : spoken.tone
  const label = counted?.needsYou ? 'Needs you' : teamWorks ? 'Team working' : spoken.label
  const unread = summary.unread || !!nesting?.speaks?.unread
  const running = tone === 'working'
  const colour = tone === 'attention' ? palette.warning : running ? palette.accent : tone === 'failed' ? palette.danger : palette.muted
  const title = summary.title || 'New conversation'
  const when = ago(summary.updatedAt, now)
  const detail = (tone === 'working' && activity?.label) || (tone === 'quiet' && summary.lastOutcome !== 'stopped' ? '' : label)
  const started = live.flatMap(task => task.createdAt ?? [])
  const since = activity?.start ?? (teamWorks && started.length ? Math.min(...started) : undefined)
  const depth = nesting?.depth ?? 0
  const holds = !!nesting && (nesting.children > 0 || !!tasks)
  const hidden = nesting?.folded ? nesting.children ? `${nesting.children} ${nesting.children === 1 ? 'session' : 'sessions'}` : counted?.text ?? '' : ''
  const pinned = actions?.placement === 'pinned'
  const open = !!actions?.revealed
  const slide = useRef(new Animated.Value(0)).current
  const latest = useRef(actions)
  latest.current = actions
  const pan = useMemo(() => {
    const move = (show: boolean) => Animated.spring(slide, {
      toValue: show ? -width : 0, speed: 30, bounciness: 2, useNativeDriver: true,
    }).start()
    const finish = (show: boolean) => {
      if (show !== !!latest.current?.revealed) {
        tick()
        latest.current?.reveal(show)
      } else move(show)
    }
    return { move, handlers: PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => (g.dx < -10 || (!!latest.current?.revealed && g.dx > 10)) && Math.abs(g.dx) > Math.abs(g.dy) * 2,
      onPanResponderGrant: () => slide.stopAnimation(),
      onPanResponderMove: (_, g) => slide.setValue(Math.min(0, Math.max(-width, (latest.current?.revealed ? -width : 0) + g.dx))),
      onPanResponderRelease: (_, g) => finish(latest.current?.revealed ? g.dx < 36 : g.dx < -45 || g.vx < -0.5),
      onPanResponderTerminate: () => move(!!latest.current?.revealed),
    }).panHandlers }
  }, [slide])
  useEffect(() => { pan.move(open) }, [open, pan])
  const lines = nesting?.lines ?? []
  // The last row of a family leaves a little room under it.
  const closes = !!nesting && !lines.some(Boolean) && (!nesting.children || nesting.folded) && (depth > 0 || !!tasks && !nesting.folded)
  return (
    <View style={[styles.shell, { backgroundColor: palette.raised }, first && styles.first, last && styles.last]}>
      <View {...(actions ? pan.handlers : {})}>
        {actions && <View style={styles.tools} pointerEvents={open ? 'auto' : 'none'} accessibilityElementsHidden={!open}
          importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
          <Pressable accessibilityRole="button" onPress={actions.pin} style={[styles.tool, { backgroundColor: palette.accentSoft }]}>
            <Icon name={pinned ? 'unpin' : 'pin'} color={palette.accent} />
            <Text style={{ fontSize: 12, color: palette.accent }}>{pinned ? 'Unpin' : 'Pin'}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={actions.archive} style={[styles.tool, { backgroundColor: palette.accent }]}>
            <Icon name="archive" color={palette.onAccent} />
            <Text style={{ fontSize: 12, color: palette.onAccent }}>Archive</Text>
          </Pressable>
        </View>}
        <Animated.View style={[styles.slide, { backgroundColor: palette.raised, transform: [{ translateX: slide }] }]}>
          <Pressable accessibilityRole="button"
            accessibilityLabel={[title, unread ? 'Unread' : '', depth ? 'Started by another session' : '', pinned ? 'Pinned' : '', summary.team?.name ?? agentName(summary.client), project, detail, when, hidden].filter(Boolean).join(', ')}
            accessibilityActions={actions ? [{ name: 'actions', label: 'Conversation actions' }] : undefined}
            onAccessibilityAction={actions?.menu} onLongPress={actions?.menu} delayLongPress={390}
            onPress={() => open ? actions?.reveal(false) : onPress()}
            style={({ pressed }) => [styles.row, { paddingLeft: startOf(depth), gap: depth ? 8 : 10, minHeight: depth ? 58 : 68, paddingRight: holds && onFold ? 0 : 12, backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
            {summary.team ? <TeamMark clients={summary.team.clients} size={depth ? 20 : 24} /> : <AgentMark client={summary.client} size={depth ? 20 : 24} />}
            <View style={styles.copy}>
              <Text numberOfLines={1} style={[depth ? styles.nestedTitle : styles.title, { color: palette.ink }, unread && { fontWeight: '700' }]}>{title}</Text>
              <View style={styles.status}>
                {!!project && <Text numberOfLines={1} style={[styles.sub, { color: palette.muted }]}>{project}</Text>}
                {running && <Wave color={palette.accent} />}
                {!!detail && <Text numberOfLines={1} style={[styles.sub, { color: colour }]}>{detail}</Text>}
                {running && since !== undefined ? <Clock start={since} color={palette.muted} />
                  : tone !== 'attention' && <Text numberOfLines={1} style={[styles.when, { color: palette.muted }]}>{when}</Text>}
                {!!hidden && <Text numberOfLines={1} style={[styles.sub, { color: palette.muted }]}>{hidden}</Text>}
              </View>
            </View>
            {pinned && <Icon name="pin" color={palette.muted} size={13} />}
            {unread && <View style={[styles.dot, { backgroundColor: palette.accent }]} />}
          </Pressable>
          {holds && onFold && <Pressable accessibilityRole="button" accessibilityState={{ expanded: !nesting.folded }} hitSlop={{ top: 6, bottom: 6, right: 8 }}
            accessibilityLabel={`${nesting.folded ? 'Show' : 'Hide'} what this session started`}
            onPress={() => { tick(); onFold() }} style={({ pressed }) => [styles.fold, { opacity: pressed ? 0.5 : 1 }]}>
            <Icon name={nesting.folded ? 'next' : 'down'} color={palette.muted} size={14} />
          </Pressable>}
          <Tree lines={lines} />
          {/* From under its icon to the first thing it holds. */}
          {holds && !nesting.folded && depth < DEEPEST && <View pointerEvents="none" style={[styles.line, { backgroundColor: palette.faint, left: lineAt(depth + 1), top: '50%', marginTop: depth ? 13 : 16, bottom: 0 }]} />}
          {!depth && !first && <View pointerEvents="none" style={[styles.rule, { backgroundColor: palette.line }]} />}
        </Animated.View>
      </View>
      {tasks && counted && team && !nesting!.folded && <TeamRows tasks={tasks} sessions={nesting!.tasks!} line={counted} lines={lines} follows={nesting!.children > 0} now={now} team={team} />}
      {closes && <View style={styles.close} />}
    </View>
  )
}

/** The line that counts a team's tasks, and the tasks once it is unfolded. */
function TeamRows({ tasks, sessions, line, lines, follows, now, team }: {
  tasks: ReturnType<typeof taskOf>[]; sessions: Session[]; line: ReturnType<typeof teamLine>
  /** The lines of the levels above, and whether sessions the lead started come after its team. */
  lines: boolean[]; follows: boolean
  now: number; team: TeamActions
}) {
  const palette = usePalette()
  const depth = lines.length + 1
  const [limit, setLimit] = useState(TASK_PAGE)
  useEffect(() => { if (!team.open) setLimit(TASK_PAGE) }, [team.open])
  const { shown, more } = delegationPage(tasks, limit)
  const sessionOf = new Map(tasks.map((task, index) => [task.id, sessions[index]]))
  return <>
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: team.open }} accessibilityLabel={line.text} onPress={() => { tick(); team.toggle() }}
        style={({ pressed }) => [styles.team, { paddingLeft: startOf(depth), backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
        <AgentMark client={tasks[0].client ?? sessions[0].client} size={19} />
        <Text numberOfLines={1} style={[styles.count, { color: line.needsYou ? palette.warning : palette.muted }]}>{line.text}</Text>
        <Icon name={team.open ? 'down' : 'next'} color={palette.muted} size={12} />
      </Pressable>
      <Tree lines={[...lines, follows]} />
    </View>
    {team.open && shown.map((task, index) => {
      const mark = delegationMark(task)
      const over = !delegationLive(task)
      return <View key={task.id}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${task.title}, ${task.role}, ${delegationSentence(task, now)}`} onPress={() => team.onTask(sessionOf.get(task.id)!)}
          style={({ pressed }) => [styles.task, { paddingLeft: lineAt(depth + 1) + ELBOW + 12, backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
          <Text numberOfLines={1} style={[styles.taskTitle, { color: over ? palette.muted : palette.ink }]}>{task.title}</Text>
          {mark === 'working' && <View style={[styles.live, { backgroundColor: palette.accent }]} />}
          <Text style={{ fontSize: 13, color: mark === 'needs-you' || mark === 'out-of-usage' ? palette.warning : mark === 'failed' ? palette.danger : palette.muted }}>{delegationWords(task, now, true)}</Text>
        </Pressable>
        <Tree lines={[...lines, follows, index < shown.length - 1 || more > 0]} />
      </View>
    })}
    {team.open && more > 0 && <View>
      <Pressable accessibilityRole="button" onPress={() => { tick(); setLimit(limit + TASK_PAGE) }}
        style={({ pressed }) => [styles.task, { paddingLeft: lineAt(depth + 1) + ELBOW + 12, backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
        <Text style={[styles.taskTitle, { color: palette.accent }]}>{moreTasksLabel(more)}</Text>
      </Pressable>
      <Tree lines={[...lines, follows, false]} />
    </View>}
  </>
}

const styles = StyleSheet.create({
  shell: { marginHorizontal: 8, overflow: 'hidden' },
  tools: { position: 'absolute', right: 0, top: 0, bottom: 0, width, flexDirection: 'row' },
  tool: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  slide: { flexDirection: 'row', alignItems: 'center' },
  row: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', paddingVertical: 8 },
  fold: { width: 40, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  first: { borderTopLeftRadius: 20, borderTopRightRadius: 20 },
  last: { borderBottomLeftRadius: 20, borderBottomRightRadius: 20, marginBottom: 13 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  title: { fontSize: 16.5, letterSpacing: -0.3, fontWeight: '600' },
  nestedTitle: { fontSize: 15.5, letterSpacing: -0.3, fontWeight: '600' },
  sub: { flexShrink: 1, fontSize: 13.5 },
  when: { flexShrink: 0, fontSize: 13.5 },
  bar: { height: 11, width: 2, borderRadius: 1 },
  wave: { flexDirection: 'row', alignItems: 'center', gap: 2, width: 11 },
  line: { position: 'absolute', width: 1.5, opacity: 0.42 },
  rule: { position: 'absolute', left: 44, right: 12, top: 0, height: StyleSheet.hairlineWidth },
  close: { height: 6 },
  team: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 46, paddingRight: 14 },
  count: { flex: 1, fontSize: 15, fontWeight: '500', letterSpacing: -0.15 },
  task: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingRight: 12 },
  taskTitle: { flex: 1, fontSize: 14.5, letterSpacing: -0.15 },
  live: { width: 7, height: 7, borderRadius: 4 },
})
