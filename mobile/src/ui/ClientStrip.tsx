import { useEffect, useRef, useState } from 'react'
import { ScrollView, StyleSheet, View, type ScrollViewInstance } from 'react-native'
import * as SecureStore from 'expo-secure-store'
import type { AgentRouteView } from '@shared/remote/routes.ts'
import { tick, tap } from './feedback'
import { AgentMark } from './Artwork'
import { clientOrder, dragSlot, edgeStep, moveClient, SLOT } from './clientOrder'
import { usePalette } from './theme'

const KEY = 'ambio.client-order'
let cached: string[] | undefined
let saving = Promise.resolve()

function remember(order: string[]) {
  cached = order
  saving = saving.then(() => SecureStore.setItemAsync(KEY, JSON.stringify(order), {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  })).catch(() => { /* keep this session's order if the keychain is unavailable */ })
}

interface Gesture {
  id: string
  start: number
  startY: number
  center: number
  x: number
  to: number
  lifted: boolean
  timer?: ReturnType<typeof setTimeout>
}

/** A quick swipe belongs to the scroll view. Holding a mark lifts it out of
 * the scrolling content so the strip can scroll beneath a stationary finger. */
export function ClientStrip({ clients, selected, choose }: {
  clients: AgentRouteView[]
  selected?: string
  choose: (id: string) => void
}) {
  const palette = usePalette()
  const scroll = useRef<ScrollViewInstance>(null)
  const offset = useRef(0)
  const press = useRef<Gesture | undefined>(undefined)
  const [width, setWidth] = useState(0)
  const [loaded, setLoaded] = useState(!!cached)
  const [saved, setSaved] = useState(cached ?? [])
  const [drag, setDrag] = useState<{ id: string; x: number; to: number }>()
  const order = clientOrder(saved, clients.map(item => item.client))
  const visible = order.filter(id => clients.some(item => item.client === id))
  const max = Math.max(0, visible.length * SLOT - width)
  const selectedSlot = selected ? visible.indexOf(selected) : -1
  const reveal = (slot: number) => {
    if (slot < 0 || !width) return
    const x = Math.min(slot * SLOT, Math.max(offset.current, (slot + 1) * SLOT - width))
    offset.current = Math.min(max, Math.max(0, x))
    scroll.current?.scrollTo({ x: offset.current, animated: false })
  }

  useEffect(() => {
    if (!cached) {
      void SecureStore.getItemAsync(KEY).then(raw => {
        const ids: unknown = raw && JSON.parse(raw)
        if (!cached && Array.isArray(ids)) {
          cached = ids.filter(id => typeof id === 'string')
          setSaved(cached)
          setLoaded(true)
        }
      }).catch(() => {})
    }
    return () => clearTimeout(press.current?.timer)
  }, [])

  // Reveal the selection on open, including after the saved order loads.
  // Reordering another client must leave the viewport where it was dropped.
  useEffect(() => { reveal(selectedSlot) }, [width, selected, loaded])

  const move = (id: string, to: number, fromDrag = false) => {
    const next = moveClient(order, visible, id, to)
    if (next === order) return
    if (!fromDrag) tick()
    remember(next)
    setSaved(next)
  }
  const start = (id: string, slot: number, pageX: number, pageY: number) => {
    const center = (slot + 0.5) * SLOT - offset.current
    const gesture: Gesture = { id, start: pageX, startY: pageY, center, x: center, to: slot, lifted: false }
    press.current = gesture
    if (visible.length < 2) return
    gesture.timer = setTimeout(() => {
      tap()
      gesture.lifted = true
      setDrag({ id, x: center, to: slot })
    }, 400)
  }
  const end = (cancel: boolean) => {
    const gesture = press.current
    if (!gesture) return
    clearTimeout(gesture.timer)
    press.current = undefined
    setDrag(undefined)
    if (cancel) return
    if (gesture.lifted) move(gesture.id, gesture.to, true)
    else choose(gesture.id)
  }
  // The same transition drives the visible gap and the tactile detent,
  // including when edge scrolling moves clients past a stationary finger.
  const position = (gesture: Gesture) => {
    const to = dragSlot(gesture.x, offset.current, visible.length, gesture.to)
    if (to !== gesture.to) tick()
    gesture.to = to
    setDrag({ id: gesture.id, x: gesture.x, to })
  }
  const dragging = drag?.id
  useEffect(() => {
    if (!dragging) return
    let frame: number
    const scrollEdge = () => {
      const gesture = press.current
      if (!gesture?.lifted) return
      const x = gesture.x
      const next = Math.max(0, Math.min(max, offset.current + edgeStep(x, width)))
      if (next !== offset.current) {
        offset.current = next
        scroll.current?.scrollTo({ x: next, animated: false })
        position(gesture)
      }
      frame = requestAnimationFrame(scrollEdge)
    }
    frame = requestAnimationFrame(scrollEdge)
    return () => cancelAnimationFrame(frame)
  }, [dragging, width, max, visible.length])

  const from = dragging ? visible.indexOf(dragging) : -1
  return (
    <View style={styles.strip} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <ScrollView horizontal ref={scroll} scrollEnabled={!drag} canCancelContentTouches={!drag} bounces={false} showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always" scrollEventThrottle={16}
        onScroll={event => { if (!press.current?.lifted) offset.current = event.nativeEvent.contentOffset.x }}>
        {visible.map((id, index) => {
          const active = id === selected
          const shift = !drag ? 0 : index > from && index <= drag.to ? -SLOT : index < from && index >= drag.to ? SLOT : 0
          return (
            <View key={id} accessible accessibilityRole="button" accessibilityState={{ selected: active }}
              accessibilityLabel={clients.find(item => item.client === id)?.label}
              accessibilityHint="Hold and drag to reorder clients."
              accessibilityActions={[{ name: 'activate' }, { name: 'first', label: 'Move to first' },
                { name: 'left', label: 'Move left' }, { name: 'right', label: 'Move right' }]}
              onAccessibilityAction={({ nativeEvent: { actionName } }) => {
                if (actionName === 'activate') { choose(id); return }
                const to = actionName === 'first' ? 0 : actionName === 'left' ? index - 1 : index + 1
                if (visible[to]) { move(id, to); reveal(to) }
              }}
              onStartShouldSetResponder={() => !press.current}
              onResponderGrant={event => start(id, index, event.nativeEvent.pageX, event.nativeEvent.pageY)}
              onResponderTerminationRequest={() => !press.current?.lifted}
              onResponderTerminate={() => end(true)}
              onResponderRelease={() => end(false)}
              onResponderMove={event => {
                const gesture = press.current
                if (!gesture) return
                const delta = event.nativeEvent.pageX - gesture.start
                if (!gesture.lifted) {
                  if (Math.hypot(delta, event.nativeEvent.pageY - gesture.startY) > 8) end(true)
                  return
                }
                gesture.x = Math.max(0, Math.min(width, gesture.center + delta))
                position(gesture)
              }}
              style={[styles.slot, { opacity: dragging === id ? 0 : 1, transform: [{ translateX: shift }] }]}>
              <View pointerEvents="none" style={[styles.mark, active && { backgroundColor: palette.accentSoft, borderColor: palette.accent }]}>
                <AgentMark client={id} size={24} />
              </View>
            </View>
          )
        })}
      </ScrollView>
      {drag && <View pointerEvents="none" style={[styles.lifted, { left: drag.x - 26, backgroundColor: palette.raised, borderColor: palette.accent }]}>
        <AgentMark client={drag.id} size={30} />
      </View>}
    </View>
  )
}

const styles = StyleSheet.create({
  strip: { flex: 1, height: 54 },
  slot: { width: SLOT, height: 54, alignItems: 'center', justifyContent: 'center' },
  mark: { width: 46, height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: 'transparent' },
  lifted: { position: 'absolute', top: -8, width: 52, height: 52, borderWidth: 1.5, borderRadius: 16, alignItems: 'center',
    justifyContent: 'center', shadowColor: '#10221e', shadowOpacity: 0.22, shadowRadius: 7, shadowOffset: { width: 0, height: 4 }, elevation: 6 },
})
