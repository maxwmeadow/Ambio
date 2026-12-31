import { useCallback, useRef, useState } from 'react'
import { useReducedMotion } from 'react-native-reanimated'
import { Platform } from 'react-native'
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ScrollViewInstance, ViewInstance } from 'react-native'
import { messageKey, nearEnd, type Message } from '@shared/remote/messages.ts'

/** How far below the header the conversation fades in; what is opened or jumped to rests clear of it. */
export const FADE = 28

/** Older turns are added when the top is within this many screens. */
const AHEAD = 1.5

/** Only the reader can detach from the tail. Content growth, keyboard and
 * layout events must never be mistaken for an intentional upward scroll. */
export function useTranscript() {
  const scroll = useRef<ScrollViewInstance>(null)
  /** Marks the top of the content. */
  const origin = useRef<ViewInstance>(null)
  const reduced = useReducedMotion()
  const dimensions = useRef({ content: 0, viewport: 0 })
  const lastY = useRef(0)
  const following = useRef(true)
  const dragging = useRef(false)
  const [away, setAway] = useState(false)
  const [target, setTarget] = useState<string>()
  const positions = useRef(new Map<string, number>())
  /** Called while the top is near, or the content is too short to scroll there: older turns are wanted. */
  const nearTop = useRef<() => void>(undefined)
  const follow = (value: boolean) => {
    following.current = value
    setAway(!value)
  }
  const latest = (animated = true) => {
    dragging.current = false
    follow(true)
    setTarget(undefined)
    scroll.current?.scrollToEnd({ animated: animated && !reduced })
  }
  const resize = () => {
    if (following.current && !dragging.current) scroll.current?.scrollToEnd({ animated: false })
    const { content, viewport } = dimensions.current
    if (content && viewport && content < viewport * AHEAD) nearTop.current?.()
  }
  const read = ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const bottom = nearEnd(e.contentSize.height, e.layoutMeasurement.height, e.contentOffset.y)
    // A mouse wheel on web has no begin/end drag events.
    if (dragging.current || (Platform.OS === 'web' && (e.contentOffset.y < lastY.current || bottom))) follow(bottom)
    lastY.current = e.contentOffset.y
    if (!following.current && e.contentOffset.y < e.layoutMeasurement.height * AHEAD) nearTop.current?.()
  }
  const jump = (message: Message) => {
    const id = messageKey(message)
    const top = positions.current.get('prompt:' + message.id)
    const y = top === undefined ? undefined : top + (message.side === 'answer' ? positions.current.get(id) ?? 0 : 0)
    if (y === undefined) return
    dragging.current = false
    const { content, viewport } = dimensions.current
    const offset = Math.max(0, y - FADE)
    // Short conversations and matches in the final viewport cannot scroll
    // any further. Don't put a jump button on top of the highlighted answer.
    follow(content > 0 && viewport > 0 && nearEnd(content, viewport, offset))
    setTarget(id)
    scroll.current?.scrollTo({ y: offset, animated: !reduced })
  }
  /** Brings a view inside the transcript into sight, near the top so what follows it can be read. */
  const reveal = useCallback((view: ViewInstance) => {
    dragging.current = false
    follow(false)
    setTarget(undefined)
    // Measured against the content itself, so it does not matter where the transcript is scrolled to.
    if (origin.current) view.measureLayout(origin.current, (_x, y) => {
      scroll.current?.scrollTo({ y: Math.max(0, y - dimensions.current.viewport * 0.3), animated: !reduced })
    })
  }, [reduced])
  const record = useCallback((id: string, y: number) => { positions.current.set(id, y) }, [])
  return {
    away, latest, jump, reveal, origin, target, record, nearTop,
    props: {
      ref: scroll, scrollEventThrottle: 32,
      // What is being read stays where it is when older turns are added above it. The first child is the header.
      maintainVisibleContentPosition: { minIndexForVisible: 1 },
      onScrollBeginDrag: () => { dragging.current = true; setTarget(undefined) },
      onMomentumScrollBegin: () => { dragging.current = true },
      onScrollEndDrag: (event: NativeSyntheticEvent<NativeScrollEvent>) => { read(event); dragging.current = false },
      onMomentumScrollEnd: (event: NativeSyntheticEvent<NativeScrollEvent>) => { read(event); dragging.current = false },
      onScroll: read,
      onLayout: (event: LayoutChangeEvent) => { dimensions.current.viewport = event.nativeEvent.layout.height; resize() },
      onContentSizeChange: (_width: number, height: number) => { dimensions.current.content = height; resize() },
    },
  }
}
