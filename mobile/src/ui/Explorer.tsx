import { memo, useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { selectLines, type ExplorerItem, type ExplorerPage, type ExplorerView, type SourcePage, type SourceRef } from '@shared/remote/explorer.ts'
import { GIT_STATUS_LETTERS, GIT_STATUS_NAMES } from '@shared/checkoutChange.ts'
import { useConnection, useRead } from '../remote/connection'
import { mono } from './theme'
import { Icon, type IconName } from './Icon'
import { highlight } from './CodeBlock'
import { Handoff, type Destination } from './Handoff'
import { tap, tick } from './feedback'

// Match the desktop code pane, including when chat is in light mode.
const mint = '#9de3cd'
const ink = '#f0f2f2'
const muted = '#a9afb2'
const line = '#36393c'
const active = '#2d3937'

function Control({ name, label, press }: { name: IconName; label: string; press: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={press}
    style={({ pressed }) => [styles.control, { backgroundColor: pressed ? active : '#181b1c' }]}>
    <Icon name={name} color={mint} />
  </Pressable>
}

function Link({ label, press }: { label: string; press: () => void }) {
  return <Pressable accessibilityRole="button" onPress={press} style={styles.link}>
    <Text style={{ color: mint, fontSize: 15 }}>{label}</Text>
  </Pressable>
}

function LoadState({ error, reload }: { error: string; reload: () => void }) {
  return error ? <View><Text style={styles.notice}>{error}</Text><Link label="Try again" press={reload} /></View>
    : <ActivityIndicator style={{ margin: 16 }} color={mint} />
}

interface Browse {
  workspaceId: string
  view: ExplorerView
  query: string
  setBranch: (name?: string) => void
  choose: (source: SourceRef) => void
}

// Fetch only visible branches. Keep earlier pages mounted when loading more.
function Branch({ browse, parent = '', depth = 0, offset = 0 }: { browse: Browse; parent?: string; depth?: number; offset?: number }) {
  const { workspaceId, view, query } = browse
  const [more, setMore] = useState(false)
  const args = { workspaceId, view, parent, offset, query }
  const { data, error, reload } = useRead<ExplorerPage>(query ? 'explorer.search' : 'explorer.list', args, JSON.stringify(args))
  const setBranch = browse.setBranch
  useEffect(() => {
    if (!depth && !query && data) setBranch(data.branch)
  }, [depth, query, data, setBranch])
  if (!data) return <LoadState error={error} reload={reload} />
  return <>
    {data.items.map(item => <Row key={item.key} item={item} browse={browse} depth={depth} />)}
    {!data.items.length && <Text style={styles.notice}>{query ? data.next ? 'No match in this group' : 'No more matches' : depth ? 'Empty' : 'No indexed files yet'}</Text>}
    {data.next !== undefined && (more
      ? <Branch browse={browse} parent={parent} depth={depth} offset={data.next} />
      : <Link label={query ? 'Search more files' : 'Show more'} press={() => setMore(true)} />)}
  </>
}

function Row({ browse, item, depth }: { browse: Browse; item: ExplorerItem; depth: number }) {
  const [open, setOpen] = useState(false)
  const indent = Math.min(7, depth) * 20
  const folder = item.kind !== 'file'
  return <>
    <Pressable accessibilityRole="button" accessibilityState={folder ? { expanded: open } : undefined}
      onPress={() => {
        tick()
        if (item.kind === 'file') browse.choose(item.source)
        else setOpen(!open)
      }}
      style={({ pressed }) => [styles.row, { paddingLeft: 14 + indent, backgroundColor: pressed ? active : !depth && open ? '#282a2a' : 'transparent' }]}>
      {depth > 0 && <View style={[styles.guide, { left: indent - 1 }]} />}
      {folder ? <Icon name={open ? 'down' : 'next'} size={11} color={muted} /> : !browse.query && <View style={{ width: 11 }} />}
      <Icon name={item.kind === 'file' ? 'code' : item.kind} size={16} color={muted} />
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={folder ? styles.folder : styles.name}>{item.name}</Text>
        {item.kind === 'file' && (browse.query || browse.view === 'systems') && item.source.relPath !== item.name &&
          <Text numberOfLines={1} ellipsizeMode="head" style={styles.path}>{item.source.relPath}</Text>}
        {item.kind === 'file' && !!item.snippet && <Text style={styles.snippet} numberOfLines={2}>{item.source.lineStart}  {item.snippet}</Text>}
      </View>
      {item.kind === 'file' && item.status && <Text accessibilityLabel={GIT_STATUS_NAMES[item.status]}
        style={{ fontFamily: mono, fontSize: 12, color: item.status === 'modified' ? '#e8c487' : item.status === 'conflicted' ? '#ed937b' : mint }}>
        {GIT_STATUS_LETTERS[item.status]}
      </Text>}
    </Pressable>
    {open && <Branch browse={browse} parent={item.key} depth={depth + 1} />}
  </>
}

const SourceLine = memo(function SourceLine({ number, text, language, selected, clipped, choose }: {
  number: number; text: string; language: string; selected: boolean; clipped: boolean; choose: (number: number) => void
}) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={() => choose(number)}
    style={({ pressed }) => [styles.codeRow, { backgroundColor: selected || pressed ? active : 'transparent' }]}>
    <Text style={[styles.gutter, selected && { color: mint, fontWeight: '700' }]}>{number}</Text>
    <Text style={styles.code}>{highlight(text.replaceAll('\t', '    '), language)}{clipped && <Text style={{ color: muted }}>… [line shortened]</Text>}</Text>
  </Pressable>
})

function CodePage({ workspaceId, relPath, selection, start, choose, move, onLoad }: {
  workspaceId: string; relPath: string; selection: SourceRef; start: number; choose: (line: number) => void; move: (line: number) => void; onLoad: (loaded: boolean) => void
}) {
  const { data, error, reload } = useRead<SourcePage>('explorer.read', { workspaceId, relPath, start }, JSON.stringify([workspaceId, relPath, start]))
  useEffect(() => { onLoad(!!data) }, [data, onLoad])
  const ext = relPath.split('.').at(-1)?.toLowerCase() ?? ''
  const language = ({ py: 'python', rs: 'rust', cs: 'csharp', rb: 'ruby', kt: 'kotlin', sh: 'bash', h: 'c', html: 'xml' } as Record<string, string>)[ext] ?? ext
  if (!data) return <View style={styles.flex}><LoadState error={error} reload={reload} /></View>
  const next = data.start + data.lines.length
  return <ScrollView style={styles.flex} contentInsetAdjustmentBehavior="never">
    {!!data.previous && <Link label="Earlier lines" press={() => move(data.previous!)} />}
    {data.lines.map((text, i) => {
      const n = data.start + i
      return <SourceLine key={n} text={text} number={n} language={language} clipped={data.clipped.includes(n)} choose={choose}
        selected={!!selection.lineStart && n >= selection.lineStart && n <= (selection.lineEnd ?? selection.lineStart)} />
    })}
    {next <= data.total && <Link label={'Continue at line ' + next + ' of ' + data.total} press={() => move(next)} />}
  </ScrollView>
}

export function Explorer({ workspaceId, project, title, initial, destination, onClose, onAttach }: {
  workspaceId: string; project: string; title: string; initial?: SourceRef; destination?: Destination
  onClose: () => void; onAttach?: (file: SourceRef) => void
}) {
  const insets = useSafeAreaInsets()
  const { status } = useConnection()
  const [branch, setBranch] = useState<string>()
  const [view, setView] = useState<ExplorerView>('systems')
  const [search, setSearch] = useState(false)
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [file, setFile] = useState(initial)
  const [start, setStart] = useState(initial?.lineStart ?? 1)
  const [loaded, setLoaded] = useState(false)
  const [handoff, setHandoff] = useState(false)
  const online = status.kind === 'online'
  const choose = (source: SourceRef) => { setStart(source.lineStart ?? 1); setFile(source) }
  const select = useCallback((line: number) => {
    tick()
    setFile(previous => previous && selectLines(previous, line))
  }, [])
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 400)
    return () => clearTimeout(timer)
  }, [text])
  const closeSearch = () => { setSearch(false); setText(''); setQuery('') }
  const back = () => {
    if (file) { setLoaded(false); setFile(undefined) }
    else if (search) closeSearch()
    else onClose()
  }
  const range = file?.lineStart ? 'L' + file.lineStart + (file.lineEnd ? '–' + file.lineEnd : '') : undefined
  return <Modal visible animationType="slide" onRequestClose={back}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.screen, { paddingTop: insets.top, paddingBottom: Math.max(8, insets.bottom) }]}>
      <View style={styles.bar}>
        <Control name={file ? 'sidebar' : 'back'} label={file ? 'Show project files' : 'Back'} press={back} />
        <View style={styles.center}>
          <Text accessibilityRole="header" numberOfLines={1} ellipsizeMode="middle" style={styles.title}>{file?.relPath.split('/').at(-1) ?? 'Explorer'}</Text>
          <Text numberOfLines={1} style={styles.path}>{project}{file && branch ? ' / ' + branch : ''}</Text>
        </View>
        {file ? destination && loaded ? <Control name="computer" label="Continue on desktop" press={() => setHandoff(true)} />
          : <Control name="close" label="Close explorer" press={onClose} />
          : <Control name={search ? 'close' : 'search'} label={search ? 'Close search' : 'Search files and code'} press={search ? closeSearch : () => setSearch(true)} />}
      </View>
      {!online && <Text style={styles.notice}>Waiting for your computer…</Text>}
      <View style={[styles.flex, file && styles.hidden]}>
        {search ? <TextInput autoFocus autoCorrect={false} autoCapitalize="none" maxLength={120}
          style={styles.search} placeholderTextColor={muted} placeholder="Search paths and code" clearButtonMode="while-editing"
          value={text} onChangeText={setText} returnKeyType="search" onSubmitEditing={() => setQuery(text.trim())} />
          : <View style={styles.tabs}>{(['systems', 'files'] as const).map(mode =>
            <Pressable accessibilityRole="tab" accessibilityState={{ selected: mode === view }} key={mode}
              onPress={() => { if (mode !== view) tick(); setView(mode) }} style={[styles.tab, mode === view && styles.activeTab]}>
              <Text style={{ color: mode === view ? ink : muted, fontSize: 14, fontWeight: '600' }}>{mode === 'systems' ? 'Systems' : 'Files'}</Text>
            </Pressable>)}</View>}
        <ScrollView key={view + ':' + query} keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" style={styles.flex} contentInsetAdjustmentBehavior="never">
          {search && !query ? <Text style={styles.notice}>Find a file or a line of code in {project}</Text>
            : online && <Branch browse={{ workspaceId, view, query, choose, setBranch }} />}
        </ScrollView>
        <View style={styles.footer}>
          {branch ? <View style={[styles.action, { maxWidth: '47%' }]}><Icon name="branch" color={ink} size={15} />
            <Text style={[styles.name, { flexShrink: 1 }]} numberOfLines={1} ellipsizeMode="middle">{branch}</Text>
          </View> : <Text style={styles.path}>Read only</Text>}
          <Pressable onPress={onClose} style={styles.action} accessibilityRole="button">
            <Icon name="thread" size={15} color={mint} /><Text numberOfLines={1} style={styles.return}>{title}</Text>
          </Pressable>
        </View>
      </View>
      {file && <>
        <Text ellipsizeMode="head" numberOfLines={1} style={styles.breadcrumb}>{file.relPath}</Text>
        <CodePage onLoad={setLoaded} key={file.relPath + ':' + start} relPath={file.relPath} selection={file} workspaceId={workspaceId} start={start} choose={select} move={setStart} />
        <View style={styles.footer}>
          {range ? <Pressable accessibilityLabel="Clear line selection" accessibilityRole="button" style={styles.action} onPress={() => setFile({ relPath: file.relPath })}>
            <Icon name="close" size={13} color={mint} /><Text style={styles.return}>{range}</Text>
          </Pressable> : <Text style={[styles.path, styles.flex]}>Tap two lines to select a range</Text>}
          {onAttach && loaded ? <Pressable accessibilityRole="button" onPress={() => { tap(); onAttach(file) }} style={[styles.action, styles.attach]}>
            <Icon name="attach" size={16} color="#102522" />
            <Text style={{ fontWeight: '600', color: '#102522' }}>{!range ? 'Attach file' : file.lineEnd ? 'Attach lines' : 'Attach line'}</Text>
          </Pressable> : <Link label="Back to chat" press={onClose} />}
        </View>
        {handoff && destination && <Handoff destination={destination} file={file} onClose={() => setHandoff(false)} />}
      </>}
    </KeyboardAvoidingView>
  </Modal>
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#1f1f1f' },
  flex: { flex: 1 },
  hidden: { display: 'none' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8 },
  control: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center' },
  title: { fontSize: 17, fontWeight: '600', color: ink },
  path: { color: muted, fontSize: 13, marginTop: 3 },
  tabs: { flexDirection: 'row', backgroundColor: '#191a1c', borderBottomColor: line, borderBottomWidth: 1 },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 45, borderBottomWidth: 2, borderColor: 'transparent' },
  activeTab: { borderColor: mint, backgroundColor: '#343e3c' },
  search: { color: ink, backgroundColor: '#2b2d2e', borderRadius: 10, minHeight: 44, marginHorizontal: 14, fontSize: 16, paddingHorizontal: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingVertical: 8, paddingRight: 14 },
  guide: { position: 'absolute', top: 0, height: '50%', width: 12, borderBottomWidth: 1, borderLeftWidth: 1, borderColor: '#3d4a48' },
  folder: { color: ink, fontWeight: '600', fontSize: 15 },
  name: { color: ink, fontFamily: mono, fontSize: 13 },
  snippet: { color: mint, fontFamily: mono, fontSize: 12, marginTop: 5 },
  notice: { textAlign: 'center', color: muted, padding: 16 },
  link: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  breadcrumb: { fontFamily: mono, fontSize: 12, color: muted, borderBottomWidth: 1, borderColor: line, padding: 12 },
  codeRow: { flexDirection: 'row', minHeight: 24, paddingRight: 10 },
  gutter: { width: 48, color: muted, textAlign: 'right', paddingRight: 8, fontFamily: mono, fontSize: 11, lineHeight: 24, backgroundColor: '#11111130' },
  code: { fontFamily: mono, fontSize: 12, lineHeight: 24, paddingLeft: 8, color: '#d4d4d4', flex: 1 },
  footer: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 6, gap: 12, alignItems: 'center', borderColor: line, borderTopWidth: 1, backgroundColor: '#1b1b1e' },
  action: { minHeight: 44, alignItems: 'center', flexDirection: 'row', gap: 7, flexShrink: 1 },
  attach: { borderRadius: 22, paddingHorizontal: 13, backgroundColor: mint },
  return: { flexShrink: 1, color: mint, fontSize: 14 },
})
