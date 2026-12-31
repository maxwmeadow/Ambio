import { memo, useCallback, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { ActivityIndicator, Alert, FlatList, Image, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { File } from 'expo-file-system'
import { formatBytes, type SentAttachment } from '@shared/remote/attachments.ts'
import { useConnection } from '../remote/connection'
import { cachedFile, fetchFile, type Address } from '../remote/sentAttachments'
import { Icon } from './Icon'
import { useImageMenu } from './ImageMenu'
import { ZoomImage } from './ZoomImage'
import { HOLD_MS } from './SideScroll'
import { mono, usePalette } from './theme'

interface Props {
  conversationId: string
  turnId: string
  items: SentAttachment[]
}

type Item = Address & { item: SentAttachment }

// Camera originals picked through Files can arrive as ordinary files.
const isPhoto = (item: SentAttachment) => item.kind === 'image' || /\.(heic|heif|avif|tiff?)$/i.test(item.label)

function useAttachment({ conversationId, turnId, position, item }: Item) {
  const { client, status } = useConnection()
  const online = status.kind === 'online'
  const [attempt, retry] = useState(0)
  const [file, setFile] = useState(() => client && conversationId ? cachedFile(client, { conversationId, turnId, position }, item.label) : undefined)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const address = { conversationId, turnId, position }
    const cached = client && conversationId ? cachedFile(client, address, item.label) : undefined
    setFile(cached)
    setFailed(false)
    if (cached || !client || !online || !conversationId) return
    let current = true
    void fetchFile(client, address, item.label).then(
      result => { if (current) setFile(result) },
      () => { if (current) setFailed(true) },
    )
    return () => { current = false }
  }, [client, conversationId, turnId, position, item.label, online, attempt])
  return { file, online: online && !!conversationId, failed, retry: () => retry(n => n + 1) }
}

/** A sent photo: a tap shows it large, holding it offers to copy, reuse or share it. */
function PhotoTile({ address, label, open, style, children }: { address: Item; label: string; open: () => void; style: ComponentProps<typeof Pressable>['style']; children?: ReactNode }) {
  const { file } = useAttachment(address)
  const { menu, ...hold } = useImageMenu(file?.uri, address.item.label)
  return <>
    <Pressable {...hold} delayLongPress={HOLD_MS} accessibilityRole="imagebutton" accessibilityLabel={label} onPress={open} style={style}>
      <Thumbnail {...address} />
      {children}
    </Pressable>
    {menu}
  </>
}

function Thumbnail(props: Item) {
  const { file, online, failed } = useAttachment(props)
  const palette = usePalette()
  const [broken, setBroken] = useState(false)
  if (file && !broken) return <Image source={{ uri: file.uri }} resizeMode="cover" style={StyleSheet.absoluteFill} onError={() => setBroken(true)} />
  if (online && !failed && !broken) return <ActivityIndicator color={palette.accent} />
  return <>
    <Icon name="photo" color={palette.accent} size={23} />
    <Text style={{ fontSize: 12, color: palette.muted }} numberOfLines={1}>{props.item.label}</Text>
  </>
}

async function share(file: File) {
  try {
    const sharing = await import('expo-sharing')
    if (!await sharing.isAvailableAsync()) throw new Error()
    await sharing.shareAsync(file.uri)
  } catch {
    Alert.alert('Couldn’t open this file', 'Try again with the latest version of Ambio.')
  }
}

function Document({ file, label }: { file: File; label: string }) {
  const [text, setText] = useState<string>()
  useEffect(() => {
    if (file.size > 256 * 1024 || !/\.(txt|md|csv|json|log|ya?ml|tsx?|jsx?|css|html|swift|py|go|rs|sh|sql|xml)$/i.test(label)) return
    let active = true
    void file.text().then(value => { if (active) setText(value) }, () => {})
    return () => { active = false }
  }, [file, label])
  if (text) return <ScrollView contentContainerStyle={{ padding: 22 }}>
    <Text selectable style={{ color: '#ecf2ee', fontFamily: mono, fontSize: 14, lineHeight: 21 }}>{text}</Text>
  </ScrollView>
  return <View style={styles.center}>
    <Icon name="document" color="#9de3cd" size={50} />
    <Text style={styles.filename}>{label}</Text>
    <Text style={styles.count}>{formatBytes(file.size)}</Text>
    <Pressable accessibilityRole="button" style={styles.open} onPress={() => void share(file)}>
      <Text style={styles.openText}>Open or save</Text>
    </Pressable>
  </View>
}

function Page(props: Item & { width: number; height: number; ready: (position: number, file: File) => void }) {
  const { file, online, failed, retry } = useAttachment(props)
  const [broken, setBroken] = useState(false)
  const { item, width, height, position, ready } = props
  useEffect(() => {
    if (file) ready(position, file)
  }, [file, position, ready])
  return <View style={{ width, height }}>
    {file ? isPhoto(item) && !broken
      ? <ZoomImage uri={file.uri} label={item.label} width={width} height={height} onError={() => setBroken(true)} />
      : <Document file={file} label={item.label} />
      : <View style={styles.center}>
          {!online ? <Text style={styles.filename}>Reconnect to your computer to open this attachment.</Text>
            : failed ? <>
                <Text style={styles.filename}>Couldn’t load this attachment from your computer.</Text>
                <Pressable style={styles.open} accessibilityRole="button" onPress={retry}><Text style={styles.openText}>Try again</Text></Pressable>
              </> : <ActivityIndicator color="#9de3cd" size="large" />}
        </View>}
  </View>
}

function Gallery({ conversationId, turnId, items, start, close }: Props & { start: number; close: () => void }) {
  const [{ width, height }, measure] = useState({ width: 0, height: 0 })
  const insets = useSafeAreaInsets()
  const [index, select] = useState(start)
  const item = items[index]!
  const [files, setFiles] = useState<Record<number, File>>({})
  const ready = useCallback((position: number, file: File) => {
    setFiles(current => current[position] === file ? current : { ...current, [position]: file })
  }, [])
  const file = files[index]
  return <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={close}>
    <View style={[styles.viewer, { paddingTop: insets.top + 6, paddingBottom: insets.bottom + 8 }]} onAccessibilityEscape={close}>
      <View style={styles.bar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close viewer" onPress={close} style={styles.control}>
          <Icon name="close" color="white" size={18} />
        </Pressable>
        <Text accessibilityLiveRegion="polite" style={styles.count}>{index + 1} of {items.length}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Share or save attachment" disabled={!file} style={[styles.control, !file && { opacity: 0.36 }]}
          onPress={() => { if (file) void share(file) }}>
          <Icon name="share" color="white" size={19} />
        </Pressable>
      </View>
      <View style={{ flex: 1 }} onLayout={({ nativeEvent: { layout } }) => measure({ width: layout.width, height: layout.height })}>
        {width > 0 && height > 0 && <FlatList key={width} data={items} horizontal pagingEnabled showsHorizontalScrollIndicator={false} initialScrollIndex={index}
          getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })} initialNumToRender={1} windowSize={3}
          keyExtractor={(_, i) => String(i)} scrollEventThrottle={32}
          onScroll={event => {
            const page = Math.round(event.nativeEvent.contentOffset.x / width)
            select(Math.max(0, Math.min(items.length - 1, page)))
          }}
          renderItem={({ item, index: position }) => <Page {...{ item, position, width, height, conversationId, turnId, ready }} />} />}
      </View>
      <Text numberOfLines={2} style={styles.filename}>{item.label}</Text>
    </View>
  </Modal>
}

/** Keep swiping between attachments in the viewer, away from swipe-to-reply. */
type LocalAttachments = { local: true; items: (SentAttachment & { uri: string })[] }

export const MessageAttachments = memo(function MessageAttachments(props: (Props & { local?: false }) | LocalAttachments) {
  const { items } = props
  const { width } = useWindowDimensions()
  const palette = usePalette()
  const [start, open] = useState<number>()
  const photos = items.map((item, position) => ({ item, position })).filter(row => isPhoto(row.item))
  const size = Math.min(252, Math.floor((width - 40) * 0.87) - 30)
  const half = (size - 4) / 2
  return <View style={{ width: size, maxWidth: '100%', gap: 5, marginTop: 3 }}>
    {photos.length > 0 && <View style={styles.grid}>
      {photos.slice(0, 4).map(({ item, position }, i) => {
        const full = photos.length === 1 || (photos.length === 3 && i === 0)
        const style = [styles.tile, { width: full ? size : half, height: photos.length === 1 ? size * 0.8 : half, backgroundColor: palette.surface }]
        const more = i === 3 && photos.length > 4 && <View style={styles.extra}><Text style={styles.more}>+{photos.length - 4}</Text></View>
        if (props.local) return <View key={position} style={style}><Image source={{ uri: props.items[position].uri }} resizeMode="cover" style={StyleSheet.absoluteFill} />{more}</View>
        return <PhotoTile key={position} address={{ conversationId: props.conversationId, turnId: props.turnId, position, item }} label={`View ${item.label}, ${position + 1} of ${items.length}`}
          open={() => open(position)} style={style}>{more}</PhotoTile>
      })}
    </View>}
    {items.map((item, position) => !isPhoto(item) && (
      <Pressable key={position} disabled={props.local || item.kind === 'clash'} accessibilityRole={item.kind === 'clash' ? 'text' : 'button'} accessibilityLabel={item.kind === 'clash' ? item.label : `Open ${item.label}`} onPress={() => open(position)}
        style={[styles.file, { backgroundColor: palette.onAccent + '16' }]}>
        <Icon name={item.kind === 'clash' ? 'branch' : 'document'} color={palette.onAccent} />
        <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: palette.onAccent, flex: 1, fontSize: 15 }}>{item.label}</Text>
        {item.kind !== 'clash' && <Icon name="next" size={12} color={palette.onAccent} />}
      </Pressable>
    ))}
    {!props.local && start !== undefined && <Gallery {...props} start={start} close={() => open(undefined)} />}
  </View>
})

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, borderRadius: 14, overflow: 'hidden' },
  tile: { alignItems: 'center', justifyContent: 'center', gap: 6, overflow: 'hidden', borderRadius: 4 },
  extra: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', backgroundColor: '#08100e85' },
  more: { fontSize: 25, color: 'white', fontWeight: '600' },
  file: { flexDirection: 'row', gap: 9, alignItems: 'center', minHeight: 46, borderRadius: 12, paddingHorizontal: 12 },
  viewer: { flex: 1, backgroundColor: '#08100e', gap: 12 },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
  control: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#1b2522', alignItems: 'center', justifyContent: 'center' },
  filename: { color: 'white', textAlign: 'center', fontSize: 15, paddingHorizontal: 20 },
  count: { color: '#b7c7c0', fontSize: 14, fontVariant: ['tabular-nums'] },
  center: { flex: 1, padding: 24, alignItems: 'center', justifyContent: 'center', gap: 12 },
  open: { borderRadius: 24, backgroundColor: '#9de3cd', paddingHorizontal: 18, paddingVertical: 13, marginTop: 8 },
  openText: { color: '#12241e', fontSize: 16, fontWeight: '600' },
})
