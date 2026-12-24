/**
 * Adds a project on one of the paired computers, inside the project picker's
 * sheet (iOS shows one sheet at a time): a new empty folder, or one that is
 * there already. The computer lists its folders one level at a time.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import type { AddedProject, FolderPage } from '@shared/remote/projects.ts'
import { useComputers } from '../remote/connection'
import { Button } from './Button'
import { tap, tick } from './feedback'
import { Icon } from './Icon'
import { SheetRow, SheetSearch } from './Picker'
import { type, usePalette } from './theme'

type Mode = 'new' | 'open'
const problem = (failure: unknown) => {
  const message = failure instanceof Error ? failure.message : String(failure)
  return message.startsWith('Unknown operation') ? 'Update Ambio on this computer to add projects from your phone.' : message
}

/** The parts of the picker's sheet while a project is added; `active` is false until it is opened. */
export function useAddProject({ host, onAdded }: { host?: string; onAdded: (hostId: string, project: AddedProject) => void }) {
  const palette = usePalette()
  const { computers } = useComputers()
  const usable = computers.filter(item => item.paired.grants.converse)
  const [active, setActive] = useState(false)
  const [mode, setMode] = useState<Mode>('new')
  const [chosen, setChosen] = useState(host)
  const [choosingPlace, setChoosingPlace] = useState(false)
  const [name, setName] = useState('')
  const [page, setPage] = useState<FolderPage>()
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const asked = useRef(0)

  const reachable = usable.filter(item => item.state.status.kind === 'online')
  const computer = usable.find(item => item.paired.host.id === chosen) ?? reachable[0] ?? usable[0]
  const hostId = computer?.paired.host.id
  const client = computer?.client
  const online = computer?.state.status.kind === 'online'
  const browsing = mode === 'open' || choosingPlace

  const show = async (path?: string) => {
    if (!client) return
    const turn = ++asked.current
    setLoading(true)
    setError('')
    try {
      const next = await client.request<FolderPage>('folders.list', path === undefined ? {} : { path })
      if (turn !== asked.current) return
      setPage(next)
      setQuery('')
    } catch (failure) {
      if (turn === asked.current) setError(problem(failure))
    } finally {
      if (turn === asked.current) setLoading(false)
    }
  }
  // Another computer has other folders.
  useEffect(() => {
    setPage(undefined)
    if (active && online) void show()
    return () => { asked.current++ }
  }, [active, hostId, client, online])

  const add = async (op: 'project.create' | 'project.open', args: object) => {
    if (!client || !hostId || saving) return
    tap()
    setSaving(true)
    setError('')
    try {
      const project = await client.request<AddedProject>(op, args)
      setActive(false)
      onAdded(hostId, project)
    } catch (failure) {
      setError(problem(failure))
    } finally {
      setSaving(false)
    }
  }
  const ready = !!online && !!page && !loading && !saving
  const create = () => { if (ready && name.trim()) void add('project.create', { parent: page!.path, name: name.trim() }) }

  const open = () => { setActive(true); setMode('new'); setChoosingPlace(false); setName(''); setQuery(''); setError('') }
  const back = () => { setError(''); if (choosingPlace) setChoosingPlace(false); else setActive(false) }

  const filter = query.trim().toLocaleLowerCase()
  const folders = page?.folders.filter(item => item.name.toLocaleLowerCase().includes(filter)) ?? []
  const controls = (
    <View style={styles.controls}>
      <Pressable accessibilityRole="button" onPress={back} style={styles.back}>
        <Icon name="back" color={palette.accent} size={16} />
        <Text style={[type.body, { color: palette.accent }]}>{choosingPlace ? 'New project' : 'Projects'}</Text>
      </Pressable>
      {!choosingPlace && usable.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.computers} contentContainerStyle={styles.computerRow}>
          {usable.map(({ paired, state }) => {
            const on = paired.host.id === hostId
            const away = state.status.kind !== 'online'
            return (
              <Pressable key={paired.host.id} accessibilityRole="radio" accessibilityState={{ selected: on, disabled: away }} disabled={away}
                accessibilityLabel={away ? `${paired.host.name}, not connected` : paired.host.name}
                onPress={() => { if (!on) { tick(); setError(''); setChosen(paired.host.id) } }}
                style={[styles.computer, { backgroundColor: on ? palette.accentSoft : palette.surface, borderColor: on ? palette.accent : 'transparent', opacity: away ? 0.45 : 1 }]}>
                <Icon name="computer" size={16} color={on ? palette.accent : palette.muted} />
                <Text style={[type.small, { color: on ? palette.accent : palette.ink, fontWeight: '600' }]}>{paired.host.name}</Text>
              </Pressable>
            )
          })}
        </ScrollView>
      )}
      {!choosingPlace && (
        <View style={[styles.modes, { backgroundColor: palette.surface }]}>
          {([['new', 'New project'], ['open', 'Open folder']] as const).map(([id, label]) => (
            <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: mode === id }}
              onPress={() => { if (mode !== id) { tick(); setError(''); setMode(id) } }}
              style={[styles.mode, mode === id && { backgroundColor: palette.accentSoft }]}>
              <Text style={{ color: mode === id ? palette.accent : palette.muted, fontSize: 14, fontWeight: mode === id ? '700' : '500' }}>{label}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {browsing && !!page && (
        <View style={styles.place}>
          {page.parent !== undefined && (
            <Pressable accessibilityRole="button" accessibilityLabel="Folder above" disabled={loading} onPress={() => { tick(); void show(page.parent) }}
              style={[styles.above, { backgroundColor: palette.surface }]}>
              <Icon name="up" color={palette.accent} size={16} />
            </Pressable>
          )}
          <View style={styles.text}>
            <Text numberOfLines={1} style={[type.heading, { color: palette.ink }]}>{page.name}</Text>
            {!!page.path && page.path !== page.name && <Text numberOfLines={1} ellipsizeMode="head" style={[type.small, { color: palette.muted }]}>{page.path}</Text>}
          </View>
          {loading && <ActivityIndicator color={palette.accent} />}
        </View>
      )}
      {browsing && (page?.folders.length ?? 0) > 8 && <SheetSearch label="Find a folder here" value={query} onChange={setQuery} />}
    </View>
  )

  const waiting = !online ? <Text style={[type.body, styles.note, { color: palette.muted }]}>{computer ? `${computer.paired.host.name} isn’t connected.` : 'Pair a computer first.'}</Text>
    : !page && !error ? <ActivityIndicator style={styles.note} color={palette.accent} /> : undefined
  let body: ReactNode
  if (browsing) {
    body = waiting ?? <>
      {folders.map((item, index) => (
        <SheetRow key={item.path} line={index < folders.length - 1} accessibilityRole="button" accessibilityLabel={`${item.name}${item.project ? ', already a project' : ''}`}
          disabled={loading} onPress={() => { tick(); void show(item.path) }} style={styles.row}>
          <Icon name="folder" color={palette.accent} size={18} />
          <Text numberOfLines={1} style={[type.body, styles.text, { color: palette.ink }]}>{item.name}</Text>
          {item.project && <Text style={[type.small, { color: palette.muted }]}>In Ambio</Text>}
          <Icon name="next" color={palette.faint} size={13} />
        </SheetRow>
      ))}
      {!!page && !folders.length && <Text style={[type.body, styles.note, { color: palette.muted }]}>{filter ? 'No matches' : 'No folders inside'}</Text>}
      {page?.more && !filter && <Text style={[type.small, styles.note, { color: palette.muted }]}>Only the first {page.folders.length} folders are shown.</Text>}
    </>
  } else {
    body = waiting ?? (
      <View style={styles.form}>
        <TextInput value={name} onChangeText={setName} placeholder="Project name" placeholderTextColor={palette.faint} accessibilityLabel="Project name"
          autoFocus autoCorrect={false} maxLength={80} returnKeyType="done" onSubmitEditing={create}
          style={[type.body, styles.name, { color: palette.ink, backgroundColor: palette.surface, borderColor: name.trim() ? palette.accent : palette.line }]} />
        {!!page && (
          <Pressable accessibilityRole="button" accessibilityLabel={`Location: ${page.path || 'none'}. Change`} onPress={() => { tick(); setChoosingPlace(true) }}
            style={({ pressed }) => [styles.location, { backgroundColor: pressed ? palette.accentSoft : palette.surface }]}>
            <Icon name="folder" color={palette.accent} size={18} />
            <View style={styles.text}>
              <Text style={[type.small, { color: palette.muted }]}>Location</Text>
              <Text numberOfLines={1} ellipsizeMode="head" style={[type.body, { color: palette.ink }]}>{page.path || 'Choose a folder'}</Text>
            </View>
            <Icon name="next" color={palette.faint} size={13} />
          </Pressable>
        )}
      </View>
    )
  }

  const footer = (
    <View style={[styles.footer, { borderColor: palette.line }]}>
      {!!error && <Text accessibilityRole="alert" style={[type.small, { color: palette.danger }]}>{error}</Text>}
      {choosingPlace ? <Button label={page?.path ? `Use ${page.name}` : 'Choose a drive'} disabled={!ready || !page?.path} onPress={() => { tick(); setChoosingPlace(false) }} />
        : mode === 'open' ? <Button label={saving ? 'Opening…' : page && !page.tooBroad ? `Open ${page.name}` : 'Choose a folder'} disabled={!ready || !!page?.tooBroad}
          onPress={() => { void add('project.open', { path: page!.path }) }} />
        : <Button label={saving ? 'Creating…' : 'Create project'} disabled={!ready || !page?.path || !name.trim()} onPress={create} />}
    </View>
  )
  return {
    active, open, canAdd: usable.length > 0, controls, body, footer,
    title: choosingPlace ? 'Choose a location' : 'Add project', listKey: browsing ? `folder:${page?.path ?? ''}` : 'new-project',
  }
}

const styles = StyleSheet.create({
  controls: { gap: 8, paddingBottom: 8 },
  back: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40, paddingHorizontal: 20, alignSelf: 'flex-start' },
  computers: { flexGrow: 0 },
  computerRow: { gap: 8, paddingHorizontal: 20 },
  computer: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 40, borderRadius: 20, borderWidth: 1.5, paddingHorizontal: 14 },
  modes: { flexDirection: 'row', borderRadius: 16, padding: 4, marginHorizontal: 20 },
  mode: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 40, borderRadius: 12 },
  place: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, minHeight: 48 },
  above: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46 },
  form: { gap: 12, paddingTop: 4, paddingBottom: 12 },
  name: { minHeight: 52, borderRadius: 16, borderWidth: 1.5, paddingHorizontal: 16 },
  location: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 9 },
  note: { marginVertical: 22, textAlign: 'center' },
  footer: { gap: 10, paddingTop: 13, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 20 },
})
