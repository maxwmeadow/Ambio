import { CodeBlock } from './CodeBlock'
import { Fragment, memo, useMemo, useState, type ReactNode } from 'react'
import { ActivityIndicator, Alert, Image, Linking, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type TextStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Image as ImageNode, Nodes, Parents, Root, RootContent, PhrasingContent, Table } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import { fileLinkTarget, messageMediaSource, normalizeAgentText, remarkCodeReferences, safeMessageUrl, unshownImageText } from '@shared/agentMessageFormat.ts'
import { copyText } from './feedback'
import { useReplyImage } from '../remote/replyImages'
import { Icon } from './Icon'
import { SideScroll } from './SideScroll'
import { MarkedRuns, MatchPlace } from './Marks'
import { markPieces, type MarkedRun, type Marks } from '@shared/remote/turnMatches.ts'
import { columnWidths } from '@shared/remote/tableWidths.ts'
import { isVideoPath } from '@shared/attachments.ts'
import { codeReferenceFromAmbioHref, describeLines, type CodeReference } from '@shared/codeReference.ts'
import { mono, usePalette, type Palette } from './theme'

/**
 * An agent's message as Markdown, read with the desktop's rules
 * (src/shared/agentMessageFormat.ts, which AgentMessageContent uses): the
 * same repairs to what agents get wrong, the same paths shortened to the
 * project, the same links allowed. Raw HTML is shown as text, never run.
 * With `files`, the project files the computer found in the text
 * (`files.resolve`) become links the desktop's way; those the conversation
 * changed open their change. Images show as on the desktop: web ones load
 * directly, and with `images` a file on the computer is read from it
 * (`image.read`). A video shows as a card: it plays on the computer and no
 * video data comes to the phone.
 */
export const Markdown = memo(function Markdown({ text, rootPath, size = 'body', files, images, marks, selectable = true }: { marks?: Marks; selectable?: boolean; text: string; rootPath?: string; size?: 'body' | 'work' | 'small'; files?: FileLinks; images?: ReplyImages }) {
  const palette = usePalette()
  const paths = files?.paths
  const tree = useMemo(() => parse(text, rootPath, paths), [text, rootPath, paths])
  const found = useMemo(() => marks && markTree(tree, marks.query), [tree, marks?.query])
  const base: TextStyle = size === 'body' ? { fontSize: 17, lineHeight: 24 } : size === 'work' ? { fontSize: 15.5, lineHeight: 22 } : { fontSize: 14, lineHeight: 20 }
  const context: Context = { palette, selectable, base: { ...base, color: palette.ink }, rootPath, files, images, ...(found ? { marks: found, at: marks?.at, start: startOf(found, marks?.at) } : {}) }
  return <View style={styles.root}>{tree.children.map((node, index) => block(node, `${index}`, context))}</View>
})

/** Files a reply names: the indexed paths the computer found in it, and which of them open (the conversation changed them). */
export interface FileLinks { paths: ReadonlySet<string>; opens: (relPath: string) => boolean; open: (reference: CodeReference) => void }

/** Which turn a reply belongs to, so the computer can check the images it names. */
export interface ReplyImages { conversationId: string; turnId: string }

interface Context { selectable: boolean; palette: Palette; base: TextStyle; rootPath?: string; files?: FileLinks; images?: ReplyImages; marks?: Map<Nodes, MarkedRun[]>; at?: number; /** The text the current match starts in. */ start?: Nodes }

function parse(text: string, rootPath?: string, paths?: ReadonlySet<string>): Root {
  try {
    const tree = fromMarkdown(normalizeAgentText(text, rootPath), { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })
    // The desktop's rule, given only the paths this reply names; a failure leaves the text as written.
    if (paths?.size) try { remarkCodeReferences(paths, rootPath)()(tree as never) } catch { /* unlinked */ }
    return tree
  } catch {
    // A parser failure must never hide what the agent said.
    return { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: text }] }] }
  }
}

const textOf = (node: Nodes): string => 'value' in node ? node.value : 'children' in node ? (node as Parents).children.map(child => textOf(child as Nodes)).join('') : ''

const BLOCKS = new Set(['paragraph', 'heading', 'code', 'html', 'tableCell'])

/** The text a message shows, in the pieces it is drawn in, a line break after each block. */
function piecesOf(node: Nodes, pieces: { node?: Nodes; text: string }[] = []) {
  if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code' || node.type === 'html') pieces.push({ node, text: node.value })
  else if (node.type === 'break') pieces.push({ text: '\n' })
  else if ('children' in node) for (const child of node.children) piecesOf(child, pieces)
  if (BLOCKS.has(node.type)) pieces.push({ text: '\n' })
  return pieces
}

function markTree(tree: Root, query: string): Map<Nodes, MarkedRun[]> {
  const pieces = piecesOf(tree)
  const runs = markPieces(pieces.map(piece => piece.text), query)
  return new Map(pieces.flatMap(({ node }, index) => node && runs[index].some(run => run.nth !== undefined) ? [[node, runs[index]] as const] : []))
}

const startOf = (marks: Map<Nodes, MarkedRun[]>, at?: number) => at === undefined ? undefined : [...marks].find(([, runs]) => runs.some(run => run.nth === at))?.[0]

/** An answer as it reads, without its markup, for search. */
export const readableMarkdown = (text: string, rootPath?: string) => piecesOf(parse(text, rootPath)).map(piece => piece.text).join('')

/** A piece of text with its matches lit. */
const lit = (node: Nodes & { value: string }, { marks, at }: Context): ReactNode => {
  const runs = marks?.get(node)
  return runs ? <MarkedRuns runs={runs} at={at} /> : node.value
}

/** A block, which the transcript scrolls to when the current match starts in it. */
function block(node: RootContent, key: string, context: Context): ReactNode {
  const { marks, at, start } = context
  const drawn = draw(node, key, context)
  if (!marks || !(BLOCKS.has(node.type) || node.type === 'table')) return drawn
  const holds = !!start && piecesOf(node).some(piece => piece.node === start)
  return <MatchPlace key={key} at={holds ? at : undefined}>{drawn}</MatchPlace>
}

function draw(node: RootContent, key: string, context: Context): ReactNode {
  const { palette, base } = context
  switch (node.type) {
    case 'paragraph': {
      if (!node.children.some(child => child.type === 'image')) return <Text key={key} selectable={context.selectable} style={base}>{inline(node.children, key, context)}</Text>
      // An image is a block of its own, as wide as the reply; the words around it stay text.
      const parts: ReactNode[] = []
      let run: PhrasingContent[] = []
      const flush = () => {
        if (run.some(child => child.type !== 'text' || child.value.trim())) parts.push(<Text key={`${key}.${parts.length}`} selectable={context.selectable} style={base}>{inline(run, `${key}.${parts.length}`, context)}</Text>)
        run = []
      }
      for (const child of node.children) {
        if (child.type === 'image') { flush(); parts.push(<ReplyImage key={`${key}.${parts.length}`} node={child} context={context} />) } else run.push(child)
      }
      flush()
      return <View key={key} style={styles.root}>{parts}</View>
    }
    case 'heading':
      // Every level reads as one heading size, as on the desktop.
      return <Text key={key} selectable={context.selectable} accessibilityRole="header" style={[base, styles.heading]}>{inline(node.children, key, context)}</Text>
    case 'blockquote':
      return <View key={key} style={[styles.quote, { borderColor: palette.line }]}>{node.children.map((child, i) => block(child, `${key}.${i}`, { ...context, base: { ...base, color: palette.muted } }))}</View>
    case 'list':
      return (
        <View key={key} style={styles.list}>
          {node.children.map((item, i) => {
            const marker = item.checked === true ? '☑' : item.checked === false ? '☐' : node.ordered ? `${(node.start ?? 1) + i}.` : '•'
            return (
              <View key={i} style={styles.item}>
                <Text style={[base, styles.marker, { color: palette.muted }]}>{marker}</Text>
                <View style={styles.itemBody}>{item.children.map((child, j) => block(child, `${key}.${i}.${j}`, context))}</View>
              </View>
            )
          })}
        </View>
      )
    case 'code':
      return <CodeBlock key={key} language={node.lang} code={node.value} marked={context.marks?.has(node) ? lit(node, context) : undefined} />
    case 'table':
      return <TableView key={key} table={node} context={context} />
    case 'thematicBreak':
      return <View key={key} style={[styles.rule, { backgroundColor: palette.line }]} />
    case 'html':
      return <Text key={key} selectable={context.selectable} style={base}>{lit(node, context)}</Text>
    case 'definition':
    case 'footnoteDefinition':
      return null
    default:
      return 'children' in node || 'value' in node ? <Text key={key} selectable={context.selectable} style={base}>{textOf(node)}</Text> : null
  }
}

function inline(nodes: PhrasingContent[], key: string, context: Context): ReactNode[] {
  const { palette } = context
  return nodes.map((node, index) => {
    const id = `${key}.${index}`
    switch (node.type) {
      case 'text': return context.marks?.has(node) ? <Fragment key={id}>{lit(node, context)}</Fragment> : node.value
      case 'strong': return <Text key={id} style={styles.strong}>{inline(node.children, id, context)}</Text>
      case 'emphasis': return <Text key={id} style={styles.emphasis}>{inline(node.children, id, context)}</Text>
      case 'delete': return <Text key={id} style={styles.delete}>{inline(node.children, id, context)}</Text>
      case 'inlineCode': return <Text key={id} style={[styles.inlineCode, { backgroundColor: palette.code }]}>{lit(node, context)}</Text>
      case 'break': return '\n'
      case 'link': return <LinkText key={id} url={node.url} words={textOf(node).trim()} context={context}>{inline(node.children, id, context)}</LinkText>
      case 'image': return node.alt ? `[${node.alt}]` : ''
      case 'html': return node.value
      default: return textOf(node as Nodes)
    }
  })
}

/**
 * A link: the web and mail open outside the app; a project file reads as its
 * path, or as the agent's words with where it is on a tap; an Ambio link to the map reads as its name. Anything the shared rule
 * refuses is plain text.
 */
function LinkText({ url, words, context, children }: { url: string; words: string; context: Context; children: ReactNode }) {
  const { palette, rootPath, files } = context
  // A symbol: which definition it means needs the map, which is on the computer.
  if (url.startsWith('ambio://symbol/')) return <Text style={[styles.inlineCode, { backgroundColor: palette.code }]}>{children}</Text>
  const safe = safeMessageUrl(url)
  const code = safe ? codeReferenceFromAmbioHref(safe) : null
  if (code && files?.opens(code.relPath)) {
    return (
      <Text accessibilityRole="link" accessibilityHint={`Opens the change to ${code.relPath}${code.line ? `, ${describeLines(code)}` : ''}`}
        style={[styles.inlineCode, { backgroundColor: palette.code, color: palette.accent, textDecorationLine: 'underline' }]} onPress={() => files.open(code)}>
        {children}
      </Text>
    )
  }
  if (code) return <Text style={[styles.inlineCode, { backgroundColor: palette.code }]}>{children}</Text>
  // A system or sheet the reply names reads as its name; the map is on the computer.
  if (safe && /^ambio:/i.test(safe)) return <Text style={styles.strong}>{children}</Text>
  const file = fileLinkTarget(safe || undefined, rootPath)
  if (file) {
    const name = file.absolute.split('/').pop() ?? file.absolute
    const bare = !words || [name, file.relPath, file.absolute].some(own => own?.toLowerCase() === words.replace(/\\/g, '/').toLowerCase())
    const where = () => Alert.alert(name, `This ${isVideoPath(file.absolute) ? 'video' : 'file'} is on your computer. Open it from this conversation there.\n\n${file.absolute}`,
      [{ text: 'Copy path', onPress: () => { void copyText(file.absolute) } }, { text: 'OK', style: 'cancel' }])
    return bare ? <Text accessibilityRole="link" onPress={where} style={[styles.inlineCode, { backgroundColor: palette.code }]}>{file.relPath ?? name}{file.lines ? `:${file.lines}` : ''}</Text>
      : <Text accessibilityRole="link" accessibilityHint="Says where the file is on your computer" onPress={where} style={{ color: palette.accent, textDecorationLine: 'underline' }}>{children}</Text>
  }
  if (!safe || !/^(https?:|mailto:)/i.test(safe)) return <Text>{children}</Text>
  return (
    <Text accessibilityRole="link" style={{ color: palette.accent, textDecorationLine: 'underline' }} onPress={() => { void Linking.openURL(safe) }}>
      {children}
    </Text>
  )
}

const IMAGE_MAX_HEIGHT = 360

/** An image a reply shows: framed, as wide as the reply, its height capped; a tap shows it full size. */
function ReplyImage({ node, context }: { node: ImageNode; context: Context }) {
  const { palette, base, rootPath, images } = context
  const caption = node.alt ?? ''
  const source = messageMediaSource(node.url, rootPath)
  const asText = <Text selectable style={base}>{caption ? `[${caption}]` : ''}</Text>
  if (!source) return <Text style={[styles.missing, { borderColor: palette.line, color: palette.muted }]}>{unshownImageText(caption, node.url)}</Text>
  // Videos are never sent to the phone: a quiet card says where they play.
  if (source.media === 'video') return <VideoCard name={caption || (source.kind === 'file' ? source.path : source.url.split(/[?#]/)[0]).split(/[\\/]/).pop() || 'Video'} palette={palette} />
  if (source.kind === 'web') return <FramedImage uri={source.url} caption={caption} palette={palette} />
  const name = source.path.split('/').pop() ?? source.path
  // React Native draws no SVG; the computer shows it.
  if (/\.svg$/i.test(name)) return <Text style={[styles.missing, { borderColor: palette.line, color: palette.muted }]}>{caption || name} is an SVG, which shows on your computer.</Text>
  if (!images) return asText
  return <LocalReplyImage path={source.path} src={node.url} caption={caption} images={images} palette={palette} />
}

function VideoCard({ name, palette }: { name: string; palette: Palette }) {
  return (
    <View accessible accessibilityLabel={`${name}. Plays on your computer.`} style={[styles.videoCard, { borderColor: palette.line }]}>
      <Text numberOfLines={2} style={[styles.videoName, { color: palette.ink }]}>{name}</Text>
      <Text style={[styles.videoNote, { color: palette.muted }]}>Plays on your computer.</Text>
    </View>
  )
}

function LocalReplyImage({ path, src, caption, images, palette }: { path: string; src: string; caption: string; images: ReplyImages; palette: Palette }) {
  const loaded = useReplyImage(path, src, images.conversationId, images.turnId)
  if (loaded?.state === 'missing' || loaded?.state === 'failed') {
    return <Text style={[styles.missing, { borderColor: palette.line, color: palette.muted }]}>{loaded.message}</Text>
  }
  if (!loaded) {
    return (
      <View accessibilityLabel={`Loading ${caption || path.split('/').pop()}`} style={[styles.frame, styles.placeholder, { borderColor: palette.line, backgroundColor: palette.code }]}>
        <ActivityIndicator color={palette.muted} />
      </View>
    )
  }
  return <FramedImage uri={loaded.uri} caption={caption || loaded.name} palette={palette} />
}

function FramedImage({ uri, caption, palette }: { uri: string; caption: string; palette: Palette }) {
  const [width, setWidth] = useState(0)
  const [ratio, setRatio] = useState<number>()
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  if (failed) return <Text style={[styles.missing, { borderColor: palette.line, color: palette.muted }]}>{caption ? `${caption} could not be shown.` : 'This image could not be shown.'}</Text>
  const height = ratio && width ? Math.min(width / ratio, IMAGE_MAX_HEIGHT) : 140
  return (
    <>
      <Pressable accessibilityRole="imagebutton" accessibilityLabel={caption ? `${caption}. Show it full size` : 'Show the image full size'}
        onLayout={event => setWidth(event.nativeEvent.layout.width)} onPress={() => setOpen(true)}
        style={[styles.frame, { borderColor: palette.line, backgroundColor: palette.code }]}>
        <Image source={{ uri }} resizeMode="contain" style={{ width: '100%', height }} accessibilityIgnoresInvertColors
          onLoad={event => { const { width: w, height: h } = event.nativeEvent.source; if (w && h) setRatio(w / h) }} onError={() => setFailed(true)} />
      </Pressable>
      {open && <ImageViewer uri={uri} caption={caption} onClose={() => setOpen(false)} />}
    </>
  )
}

/** An image full size, over everything; pinch to zoom, tap Close to go back. */
function ImageViewer({ uri, caption, onClose }: { uri: string; caption: string; onClose: () => void }) {
  const insets = useSafeAreaInsets()
  return (
    <Modal visible transparent={false} animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <View style={styles.viewer}>
        <ScrollView style={StyleSheet.absoluteFill} contentContainerStyle={styles.viewerContent} maximumZoomScale={5} minimumZoomScale={1} centerContent
          showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
          <Image source={{ uri }} resizeMode="contain" style={styles.viewerImage} accessibilityLabel={caption} />
        </ScrollView>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={[styles.viewerClose, { top: insets.top + 8 }]}>
          <Icon name="close" color="#ffffff" size={18} />
        </Pressable>
        {!!caption && <Text numberOfLines={2} style={[styles.viewerCaption, { bottom: insets.bottom + 12 }]}>{caption}</Text>}
      </View>
    </Modal>
  )
}

function TableView({ table, context }: { table: Table; context: Context }) {
  const { palette, base } = context
  const { fontScale } = useWindowDimensions()
  // Every row uses the same widths, so columns line up.
  const widths = useMemo(() => columnWidths(table.children.map(row => row.children.map(textOf)), (base.fontSize ?? 17) * 0.56 * fontScale, 18), [table, base.fontSize, fontScale])
  return (
    <SideScroll indicator>
      <View style={[styles.table, { borderColor: palette.line }]}>
        {table.children.map((row, r) => (
          <View key={r} style={[styles.row, r === table.children.length - 1 && styles.lastRow, { borderColor: palette.line, backgroundColor: r === 0 ? palette.code : undefined }]}>
            {row.children.map((cell, c) => (
              <Text key={c} selectable={context.selectable} style={[base, styles.cell, r === 0 && styles.strong, { width: widths[c], textAlign: table.align?.[c] ?? 'left' }]}>
                {inline(cell.children, `t.${r}.${c}`, context)}
              </Text>
            ))}
          </View>
        ))}
      </View>
    </SideScroll>
  )
}

const styles = StyleSheet.create({
  root: { gap: 10 },
  heading: { fontSize: 17, fontWeight: '700', marginTop: 4 },
  quote: { borderLeftWidth: 3, paddingLeft: 10, gap: 8 },
  list: { gap: 4 },
  item: { flexDirection: 'row', gap: 6 },
  marker: { minWidth: 18, textAlign: 'right' },
  itemBody: { flex: 1, gap: 6 },
  inlineCode: { fontFamily: mono, fontSize: 14 },
  strong: { fontWeight: '700' },
  emphasis: { fontStyle: 'italic' },
  delete: { textDecorationLine: 'line-through' },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  table: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, overflow: 'hidden' },
  row: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  lastRow: { borderBottomWidth: 0 },
  cell: { paddingHorizontal: 8, paddingVertical: 6 },
  frame: { width: '100%', borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, overflow: 'hidden' },
  videoCard: { width: '100%', borderWidth: 1, borderStyle: 'dashed', borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8, gap: 2 },
  videoName: { fontSize: 14, fontWeight: '600' },
  videoNote: { fontSize: 13 },
  placeholder: { height: 140, alignItems: 'center', justifyContent: 'center' },
  missing: { alignSelf: 'flex-start', borderWidth: 1, borderStyle: 'dashed', borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6, fontSize: 13 },
  viewer: { flex: 1, backgroundColor: '#000000' },
  viewerContent: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  viewerImage: { width: '100%', height: '100%' },
  viewerClose: { position: 'absolute', right: 16, width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.18)' },
  viewerCaption: { position: 'absolute', left: 20, right: 20, color: '#ffffff', fontSize: 14, textAlign: 'center' },
})
