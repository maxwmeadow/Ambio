import { useEffect, useMemo, useRef } from 'react'
import { Animated, Easing, PanResponder, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { useReducedMotion } from 'react-native-reanimated'
import type { ConversationSummary } from '@shared/remote/changes.ts'
import type { Nesting, Placement } from '@shared/remote/liveInbox.ts'
import { ago, standing } from '@shared/remote/inbox.ts'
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

const width = 146
export function ConversationRow({ summary, project, now, onPress, first, last, actions, activity, nesting, onFold }: {
  summary: ConversationSummary; project?: string; now: number; onPress: () => void; first: boolean; last: boolean
  actions?: RowActions; activity?: { start: number; label?: string }
  /** Its place among the sessions that started each other. */
  nesting?: Nesting; onFold?: () => void
}) {
  const palette = usePalette()
  // A folded row speaks for the most urgent session it hides.
  const { tone, label } = standing(nesting?.speaks ?? summary)
  const unread = summary.unread || !!nesting?.speaks?.unread
  const { width: screenWidth, fontScale } = useWindowDimensions()
  const running = tone === 'working'
  const colour = tone === 'attention' ? palette.warning : running ? palette.accent : tone === 'failed' ? palette.danger : palette.muted
  const title = summary.title || 'New conversation'
  const when = ago(summary.updatedAt, now).replace(/ min ago$/, 'm').replace(/ h ago$/, 'h')
  const detail = activity?.label ?? (tone === 'quiet' && summary.lastOutcome !== 'stopped' ? '' : label)
  const stacked = !!project && !!detail && (screenWidth / fontScale < 360 || project.length > 16)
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
  return (
    <View style={[styles.shell, first && styles.first, last && styles.last]} {...(actions ? pan.handlers : {})}>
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
      <Animated.View style={{ transform: [{ translateX: slide }] }}>
        <Pressable accessibilityRole="button"
          accessibilityLabel={[title, unread ? 'Unread' : '', nesting?.depth ? 'Started by another session' : '', pinned ? 'Pinned' : '', summary.team?.name ?? agentName(summary.client), project, detail, when].filter(Boolean).join(', ')}
          accessibilityActions={actions ? [{ name: 'actions', label: 'Conversation actions' }] : undefined}
          onAccessibilityAction={actions?.menu} onLongPress={actions?.menu} delayLongPress={390}
          onPress={() => open ? actions?.reveal(false) : onPress()}
          style={({ pressed }) => [styles.row, !!nesting?.depth && { paddingLeft: 17 + Math.min(nesting.depth, 3) * 22 }, { backgroundColor: pressed ? palette.accentSoft : palette.raised }]}>
          {unread && <View style={[styles.dot, { backgroundColor: palette.accent }]} />}
          {summary.team ? <TeamMark clients={summary.team.clients} size={24} /> : <AgentMark client={summary.client} size={24} />}
          <View style={[styles.content, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line }]}>
            <View style={styles.copy}>
              <Text numberOfLines={2} style={[styles.title, { color: palette.ink }, unread && { fontWeight: '700' }]}>{title}</Text>
              {stacked && <Text numberOfLines={1} style={[styles.sub, { color: palette.muted }]}>{project}</Text>}
              {(!!project || !!detail) && <View style={styles.line}>
                {!!project && !stacked && <Text numberOfLines={1} style={[styles.sub, !!detail && { flexShrink: 0, maxWidth: '43%' }, { color: palette.muted }]}>{project}</Text>}
                {running && <Wave color={palette.accent} />}
                {!!detail && <Text numberOfLines={1} style={[styles.sub, { color: colour }]}>{detail}</Text>}
              </View>}
            </View>
            {/* Beside both lines, level with the arrow. */}
            {pinned && <Icon name="pin" color={palette.muted} size={13} />}
            {activity ? <Clock start={activity.start} color={palette.muted} />
              : <Text style={[styles.when, { color: palette.muted }]}>{when}</Text>}
          </View>
          {nesting?.children && onFold ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: !nesting.folded }} hitSlop={{ top: 12, bottom: 12, right: 12 }}
            accessibilityLabel={`${nesting.folded ? 'Show' : 'Hide'} the ${nesting.children === 1 ? 'session' : `${nesting.children} sessions`} it started`}
            onPress={() => { tick(); onFold() }} style={[styles.fold, { backgroundColor: palette.accentSoft }]}>
            <Text style={{ color: palette.accent, fontSize: 13, fontWeight: '600' }}>{nesting.children}</Text>
            <Icon name={nesting.folded ? 'next' : 'down'} color={palette.accent} size={11} />
          </Pressable> : <Icon name="next" color={palette.faint} size={12} />}
        </Pressable>
      </Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  shell: { marginHorizontal: 16, overflow: 'hidden' },
  tools: { position: 'absolute', right: 0, top: 0, bottom: 0, width, flexDirection: 'row' },
  tool: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  row: { paddingLeft: 17, paddingRight: 12, flexDirection: 'row', alignItems: 'center', gap: 11 },
  fold: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minWidth: 40, height: 32, borderRadius: 16, paddingHorizontal: 9 },
  dot: { position: 'absolute', left: 5, width: 7, height: 7, borderRadius: 4 },
  content: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 68, paddingVertical: 11 },
  copy: { flex: 1, gap: 4 },
  first: { borderTopLeftRadius: 20, borderTopRightRadius: 20 },
  last: { borderBottomLeftRadius: 20, borderBottomRightRadius: 20, marginBottom: 13 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  title: { fontSize: 16, letterSpacing: -0.3, fontWeight: '600' },
  sub: { flexShrink: 1, fontSize: 13.5 },
  when: { fontSize: 13 },
  bar: { height: 12, width: 2, borderRadius: 1 },
  wave: { flexDirection: 'row', alignItems: 'center', gap: 2, width: 11 },
})
