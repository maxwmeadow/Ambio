import { useRef } from 'react'
import { Image, Pressable, ScrollView, type GestureResponderEvent, type ScrollViewInstance } from 'react-native'

const DOUBLE_TAP_MS = 280
const CLOSER = 2.5

/** An image whole in the space it is given: pinch to zoom, drag to move, and a double tap goes closer there and back. */
export function ZoomImage({ uri, label, width, height, onError }: { uri: string; label: string; width: number; height: number; onError?: () => void }) {
  const scroll = useRef<ScrollViewInstance>(null)
  const scale = useRef(1)
  const tapped = useRef(0)
  const tap = (event: GestureResponderEvent) => {
    const { timestamp, locationX, locationY } = event.nativeEvent
    if (timestamp - tapped.current > DOUBLE_TAP_MS) { tapped.current = timestamp; return }
    tapped.current = 0
    const across = scale.current > 1.05 ? width : width / CLOSER, down = scale.current > 1.05 ? height : height / CLOSER
    scroll.current?.scrollResponderZoomTo({ x: Math.max(0, locationX - across / 2), y: Math.max(0, locationY - down / 2), width: across, height: down, animated: true })
  }
  return <ScrollView ref={scroll} style={{ width, height }} contentContainerStyle={{ width, height }} maximumZoomScale={6} minimumZoomScale={1} centerContent
    onScroll={event => { scale.current = event.nativeEvent.zoomScale ?? 1 }} scrollEventThrottle={32}
    alwaysBounceVertical={false} alwaysBounceHorizontal={false} showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false}>
    <Pressable accessible={false} onPress={tap}>
      <Image source={{ uri }} resizeMode="contain" style={{ width, height }} accessible accessibilityLabel={label} onError={onError} />
    </Pressable>
  </ScrollView>
}
