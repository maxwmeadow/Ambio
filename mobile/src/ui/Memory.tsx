import { useCallback, useRef, useState, type ReactNode } from 'react'
import { router, useFocusEffect } from 'expo-router'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { changedWords, instructionParts, savedNoteLabel, type MemoryView, type SavedNote, type TurnSavedNotes } from '@shared/memory.ts'
import { within } from '@shared/remote/routes.ts'
import { useConnection, useRead } from '../remote/connection'
import { AgentMark } from './Artwork'
import { Button } from './Button'
import { Icon } from './Icon'
import { mono, type, usePalette } from './theme'

/** Whether this phone may change memory: the computer checks the same. */
export function useMayEdit(): boolean {
  const { paired } = useConnection()
  return !!paired?.grants.converse && within('edits', paired.grants.ceiling)
}

/** What the clients remember and read, asked again whenever the screen is come back to. */
export function useMemory(workspaceId: string, conversationId?: string) {
  const read = useRead<MemoryView>('memory.list', { workspaceId, ...(conversationId ? { conversationId } : {}) }, `${workspaceId}:${conversationId ?? ''}`)
  useReloadOnReturn(read.reload)
  return read
}

export function useReloadOnReturn(reload: () => void) {
  const first = useRef(true)
  useFocusEffect(useCallback(() => {
    if (first.current) { first.current = false; return }
    reload()
  }, [reload]))
}

/** Edits not saved yet, kept when a screen is left and until the app closes. */
export const memoryDrafts = new Map<string, unknown>()
export function useDraft<T>(key: string): [T | undefined, (draft: T | undefined) => void] {
  const [draft, setDraft] = useState(() => memoryDrafts.get(key) as T | undefined)
  return [draft, next => {
    if (next === undefined) memoryDrafts.delete(key)
    else memoryDrafts.set(key, next)
    setDraft(next)
  }]
}

/** A part of the list that folds away, as in the desktop's panel. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  const palette = usePalette()
  const [open, setOpen] = useState(true)
  return (
    <View style={styles.section}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={styles.head}>
        <View style={{ transform: [{ rotate: open ? '90deg' : '0deg' }] }}><Icon name="next" color={palette.muted} size={15} /></View>
        <Text style={[type.heading, { color: palette.ink }]}>{title}</Text>
      </Pressable>
      {open && children}
    </View>
  )
}

/** A row with a client's mark before it, or the marks of the clients that read a file after it. */
export function MemoryRow({ label, code, detail, value, client, readers, readerNames, last, onPress }: {
  label: string
  code?: boolean
  detail?: string
  value?: string
  client?: string
  readers?: string[]
  readerNames?: string
  last?: boolean
  onPress: () => void
}) {
  const palette = usePalette()
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel={[label, detail, value, readerNames && `Read by ${readerNames}`].filter(Boolean).join(', ')} onPress={onPress}
        style={({ pressed }) => [styles.row, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
        {client && <AgentMark client={client} size={22} />}
        <View style={styles.text}>
          <Text style={[type.body, { color: palette.ink }, code && { fontFamily: mono, fontSize: 14.5 }]}>{label}</Text>
          {!!detail && <Text style={[type.small, { color: palette.muted }]}>{detail}</Text>}
        </View>
        {!!readers?.length && <View style={styles.readers}>{readers.map(reader => <AgentMark key={reader} client={reader} size={17} />)}</View>}
        {!!value && <Text style={[type.small, { color: palette.muted }]}>{value}</Text>}
        <Icon name="next" color={palette.faint} size={14} />
      </Pressable>
      {!last && <View style={[styles.rule, { backgroundColor: palette.line, marginLeft: client ? 48 : 16 }]} />}
    </View>
  )
}

export function Field({ label, value, onChange, multiline, code, maxLength, autoFocus }: {
  label: string; value: string; onChange: (value: string) => void
  multiline?: boolean; code?: boolean; maxLength?: number; autoFocus?: boolean
}) {
  const palette = usePalette()
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: palette.muted }]}>{label}</Text>
      <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} multiline={multiline} maxLength={maxLength} autoFocus={autoFocus} scrollEnabled={!multiline}
        style={[styles.input, multiline && styles.multiline, { color: palette.ink, backgroundColor: palette.surface }, code && styles.code]} />
    </View>
  )
}

/** The version saved while this one was being edited, with what changed in it marked. */
export function Theirs({ base, theirs, title, onUse }: { base: string; theirs: string | null; title?: string; onUse: () => void }) {
  const palette = usePalette()
  return (
    <View accessibilityRole="alert" style={[styles.theirs, { backgroundColor: palette.raised, borderColor: palette.line }]}>
      <Text style={[type.small, { color: palette.muted, fontWeight: '600' }]}>{theirs === null ? 'Deleted while you were editing' : 'Changed while you were editing'}</Text>
      {theirs !== null && <>
        {!!title && <Text style={[type.heading, { color: palette.ink }]}>{title}</Text>}
        <Text selectable style={[type.body, { color: palette.ink }]}>{changedWords(base, theirs).map((part, index) =>
          <Text key={index} style={part.changed ? { backgroundColor: palette.accentSoft } : undefined}>{part.text}</Text>)}</Text>
        <Button kind="secondary" label="Use this version" onPress={onUse} />
      </>}
    </View>
  )
}

/** An instruction file to edit: the parts Ambio wrote are shown and cannot be typed in. */
export function FileParts({ text, onChange }: { text: string; onChange?: (text: string) => void }) {
  const palette = usePalette()
  const parts = instructionParts(text)
  return (
    <View style={styles.parts}>
      {parts.map((part, index) => {
        if (part.ambio) return <Text key={index} selectable style={[styles.code, styles.locked, { color: palette.muted, borderColor: palette.line }]}>{part.text}</Text>
        if (!onChange) return part.text.trim() ? <Text key={index} selectable style={[styles.code, { color: palette.ink }]}>{part.text.trim()}</Text> : null
        // Two of Ambio's parts one after the other need no box between them.
        if (index > 0 && index < parts.length - 1 && !part.text.trim()) return null
        return <TextInput key={index} accessibilityLabel={parts.length > 1 ? `Your text, part ${index / 2 + 1}` : 'File text'} multiline scrollEnabled={false} autoCapitalize="none" autoCorrect={false}
          value={part.text} onChangeText={value => onChange(parts.map((other, i) => i === index ? value : other.text).join(''))}
          style={[styles.input, styles.multiline, styles.code, { color: palette.ink, backgroundColor: palette.surface, minHeight: 52 }]} />
      })}
    </View>
  )
}

/** The notes a conversation's turns saved, by turn. */
export function useSavedNotes(workspaceId: string | undefined, conversationId: string | undefined, ended: number) {
  const { data, reload } = useRead<TurnSavedNotes[]>('memory.saved', { workspaceId, conversationId }, `${workspaceId}:${conversationId}:${ended}`, !!workspaceId && !!conversationId && ended > 0)
  return { saved: data, reload }
}

export interface SavedNoteActions {
  busy: boolean
  open: (turn: TurnSavedNotes, note: SavedNote) => void
  /** Absent when this phone may not change memory. */
  undo?: (turn: TurnSavedNotes, note: SavedNote) => void
}

/** Under a reply: each note its turn saved to the client's memory, a tap from the note itself. */
export function SavedNotes({ turn, actions: { busy, open, undo } }: { turn: TurnSavedNotes; actions: SavedNoteActions }) {
  const palette = usePalette()
  return <>
    {turn.notes.map(note => {
      const gone = note.change === 'removed' ? !note.undone : note.change === 'added' && note.undone
      return (
        <View key={note.id} style={[styles.saved, { borderColor: palette.line }]}>
          <View style={styles.savedHead}>
            <Text style={[type.small, { flex: 1, color: note.undone ? palette.muted : palette.ink, fontWeight: '600' }]}>{savedNoteLabel(note, turn.client)}</Text>
            {undo && !note.undone && <Pressable accessibilityRole="button" accessibilityLabel={`Undo ${note.title}`} disabled={busy} hitSlop={12} onPress={() => undo(turn, note)}
              style={({ pressed }) => ({ opacity: busy || pressed ? 0.5 : 1 })}><Text style={[type.small, { color: palette.accent, fontWeight: '600' }]}>Undo</Text></Pressable>}
          </View>
          {gone ? <Text style={[type.small, { color: palette.muted }]}>{note.title}</Text>
            : <Pressable accessibilityRole="link" hitSlop={8} onPress={() => open(turn, note)}>
              <Text style={[type.small, { color: palette.muted, textDecorationLine: 'underline' }]}>{note.title}</Text>
            </Pressable>}
        </View>
      )
    })}
  </>
}

/** A screen's message where its content would be. */
export function MemoryMessage({ text }: { text: string }) {
  const palette = usePalette()
  return <Text style={[type.body, styles.message, { color: palette.muted }]}>{text}</Text>
}

export const leave = () => { if (router.canGoBack()) router.back(); else router.replace('/') }

const styles = StyleSheet.create({
  section: { gap: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4, minHeight: 44 },
  row: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 11 },
  text: { flex: 1, gap: 2 },
  readers: { flexDirection: 'row', gap: 6 },
  rule: { height: StyleSheet.hairlineWidth },
  field: { gap: 7 },
  label: { fontSize: 13, fontWeight: '600', paddingHorizontal: 16 },
  input: { minHeight: 52, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 13, fontSize: 17 },
  multiline: { minHeight: 170, lineHeight: 24, textAlignVertical: 'top' },
  code: { fontFamily: mono, fontSize: 14, lineHeight: 21 },
  parts: { gap: 10 },
  locked: { borderLeftWidth: 2, paddingLeft: 12, marginLeft: 4 },
  theirs: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 16, gap: 10 },
  saved: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, gap: 3 },
  savedHead: { flexDirection: 'row', gap: 18 },
  message: { textAlign: 'center', padding: 24 },
})
