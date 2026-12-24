import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import Motion, { SlideInLeft } from 'react-native-reanimated'
import { parseAgentTodos, todoProgress, type AgentTodo, type AgentTodoList } from '@shared/agentTodos.ts'
import { useRead } from '../remote/connection'
import { Icon } from './Icon'
import { Sheet } from './Picker'
import { tick } from './feedback'
import { type, usePalette } from './theme'

/**
 * The to-do list the conversation shows now, as the computer decides it. Asked
 * again every few seconds while the agent works, and when a turn starts or ends.
 */
export function useAgentTodos(workspaceId: string | undefined, conversationId: string | undefined, turns: number, ended: number, working: boolean): AgentTodoList | undefined {
  const [round, setRound] = useState(0)
  const enabled = !!workspaceId && !!conversationId
  const read = useRead<unknown>('todo.list', { workspaceId, conversationId }, `${workspaceId}:${conversationId}:${turns}:${ended}:${round}`, enabled)
  useEffect(() => {
    if (!enabled || !working) return
    const timer = setTimeout(() => setRound(value => value + 1), 3000)
    return () => clearTimeout(timer)
  }, [enabled, working, round])
  return enabled ? parseAgentTodos(read.data) : undefined
}

const RING = 15
const WIDTH = 2

/** A ring filled as far as the list has come: each half is a half circle turned into view. */
function Ring({ part, color }: { part: number; color: string }) {
  const half = (side: 'left' | 'right', degrees: number) => <View style={[styles.half, side === 'right' ? { right: 0 } : { left: 0 }]}>
    <View style={[styles.circle, side === 'right' ? { right: 0 } : { left: 0 }, {
      borderTopColor: side === 'right' ? color : 'transparent', borderRightColor: side === 'right' ? color : 'transparent',
      borderBottomColor: side === 'left' ? color : 'transparent', borderLeftColor: side === 'left' ? color : 'transparent',
      transform: [{ rotate: `${degrees - 135}deg` }],
    }]} />
  </View>
  return <View style={styles.ring}>
    <View style={[styles.circle, { borderColor: color, opacity: 0.22 }]} />
    {half('right', Math.min(part, 0.5) * 360)}
    {part > 0.5 && half('left', (part - 0.5) * 360)}
  </View>
}

const SAID = { done: 'Done', active: 'In progress', pending: 'To do', dropped: 'Dropped' } as const

/**
 * Beside the agent while it keeps a to-do list, as on the computer: how far it
 * has come, and a sheet with every step. With no list it is not there.
 */
export function AgentTodosButton({ list, working }: { list: AgentTodoList | undefined; working: boolean }) {
  const palette = usePalette()
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!list) setOpen(false) }, [list])
  if (!list) return null
  const { done, total, finished, current } = todoProgress(list)
  const color = finished ? palette.success : working ? palette.accent : palette.muted
  return <>
    <Motion.View entering={SlideInLeft.duration(190)}>
      <Pressable accessibilityRole="button" accessibilityLabel={`To-do, ${done} of ${total} done${current ? `: ${current.text}` : ''}`} onPress={() => { tick(); setOpen(true) }}
        style={({ pressed }) => [styles.button, { backgroundColor: pressed ? palette.accentSoft : palette.surface }]}>
        {finished ? <Icon name="check" color={color} size={14} /> : <Ring part={done / total} color={color} />}
        <Text style={[styles.count, { color }]}>{`${done}/${total}`}</Text>
      </Pressable>
    </Motion.View>
    <Sheet title="To-do" bare open={open} onClose={() => setOpen(false)}>
      {list.items.map((item, index) => <Step key={item.id} item={item} note={item === current ? list.note : undefined} last={index === list.items.length - 1} />)}
    </Sheet>
  </>
}

function Step({ item, note, last }: { item: AgentTodo; note?: string; last: boolean }) {
  const palette = usePalette()
  const active = item.state === 'active'
  return <View accessible accessibilityLabel={`${SAID[item.state]}: ${item.text}${note ? `. ${note}` : ''}`}
    style={[styles.step, { borderColor: palette.line, borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth }]}>
    <View style={styles.mark}>
      {item.state === 'done' ? <Icon name="check" color={palette.success} size={14} />
        : item.state === 'dropped' ? <View style={[styles.dash, { backgroundColor: palette.muted }]} />
          : <View style={[styles.open, { borderColor: active ? palette.accent : palette.faint, borderWidth: active ? 2 : 1.5 }]}>
            {active && <View style={[styles.dot, { backgroundColor: palette.accent }]} />}
          </View>}
    </View>
    <View style={styles.words}>
      <Text style={[type.body, { color: active || item.state === 'pending' ? palette.ink : palette.muted, fontWeight: active ? '600' : '400', textDecorationLine: item.state === 'dropped' ? 'line-through' : 'none' }]}>{item.text}</Text>
      {!!note && <Text style={[type.small, { color: palette.muted }]}>{note}</Text>}
    </View>
  </View>
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 44, borderRadius: 22, paddingHorizontal: 13 },
  count: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  ring: { width: RING, height: RING },
  half: { position: 'absolute', top: 0, width: RING / 2, height: RING, overflow: 'hidden' },
  circle: { position: 'absolute', top: 0, width: RING, height: RING, borderRadius: RING / 2, borderWidth: WIDTH },
  step: { flexDirection: 'row', gap: 12, paddingVertical: 11, minHeight: 44 },
  mark: { width: 18, height: 23, alignItems: 'center', justifyContent: 'center' },
  open: { width: 15, height: 15, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 6, height: 6, borderRadius: 3 },
  dash: { width: 9, height: 2, borderRadius: 1 },
  words: { flex: 1, gap: 2 },
})
