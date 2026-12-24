/**
 * Content that may be wider than the screen, such as a table or code.
 *
 * iOS will not scroll a view sideways while anything around it holds the
 * touch, and the button around a message takes every touch as it lands. So
 * the content takes its own touches, inside the scroll view, and hands a long
 * press on to the message.
 */
import { createContext, useContext, useRef, type ReactNode } from 'react'
import { Pressable, ScrollView, View, type StyleProp, type ViewStyle } from 'react-native'

/** How long a message is held before its menu opens. */
export const HOLD_MS = 390

/** What the message around wide content shares with it. */
export interface MessageTouch {
  /** Whether the current touch began on content that scrolls sideways, so a swipe is not a reply. */
  sideways: boolean
  /** Opens the message's menu, given where on the page it was held. */
  hold: (pageY: number) => void
}

export const SideTouch = createContext<{ readonly current: MessageTouch } | undefined>(undefined)

export function SideScroll({ children, contentStyle, indicator = false }: { children: ReactNode; contentStyle?: StyleProp<ViewStyle>; indicator?: boolean }) {
  const message = useContext(SideTouch)
  const width = useRef(0)
  const content = useRef(0)
  return (
    // Only notes the touch; the message clears it first, as capture runs from the outside in.
    <View onStartShouldSetResponderCapture={() => {
      if (message) message.current.sideways = content.current > width.current + 1
      return false
    }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={indicator} keyboardShouldPersistTaps="handled"
        onLayout={event => { width.current = event.nativeEvent.layout.width }} onContentSizeChange={next => { content.current = next }}>
        <Pressable accessible={false} delayLongPress={HOLD_MS} onLongPress={message && (event => message.current.hold(event.nativeEvent.pageY))}
          style={({ pressed }) => [contentStyle, !!message && pressed && { opacity: 0.85 }]}>
          {children}
        </Pressable>
      </ScrollView>
    </View>
  )
}
