/**
 * Content that may be wider than the screen, such as a table or code. Inside
 * a message, a swipe on it scrolls it rather than replying to the message:
 * iOS stops a scroll view as soon as a parent takes the touch.
 */
import { createContext, useContext, useRef, type ReactNode } from 'react'
import { ScrollView, View, type StyleProp, type ViewStyle } from 'react-native'

/** Set by the message around it: whether the current touch began on content that scrolls sideways. */
export const SideTouch = createContext<{ current: boolean } | undefined>(undefined)

export function SideScroll({ children, contentStyle, indicator = false }: { children: ReactNode; contentStyle?: StyleProp<ViewStyle>; indicator?: boolean }) {
  const touch = useContext(SideTouch)
  const width = useRef(0)
  const content = useRef(0)
  return (
    // Only notes the touch; the message clears it first, as capture runs from the outside in.
    <View onStartShouldSetResponderCapture={() => {
      if (touch) touch.current = content.current > width.current + 1
      return false
    }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={indicator} contentContainerStyle={contentStyle}
        onLayout={event => { width.current = event.nativeEvent.layout.width }} onContentSizeChange={next => { content.current = next }}>
        {children}
      </ScrollView>
    </View>
  )
}
