import { useEffect, useState } from 'react'
import { router } from 'expo-router'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { branchLabel, clashCount, clashGroups, clashName, clashPlace, clashReferences, clashRequest, clashTask, type ClashSide, type MapClash } from '@shared/mapClash.ts'
import type { Session } from '@shared/remote/liveInbox.ts'
import { useConnection, useRead, useRequest } from '../remote/connection'
import { addToDraft } from '../remote/useDraft'
import { Button } from './Button'
import { tap, tick } from './feedback'
import { Icon } from './Icon'
import { Sheet, SheetOption } from './Picker'
import { type, usePalette } from './theme'

const keyOf = (clash: MapClash) => `${clash.into}\n${clash.from}\n${clash.subject}\n${clash.id}`

/** The clashes a merge left on a project's map. A computer on an older Ambio has none to say. */
export function useMapClashes(workspaceId: string, key: string, enabled = true) {
  const { data, reload } = useRead<{ clashes: MapClash[] }>('map.clashes', { workspaceId }, `${workspaceId}:${key}`, enabled && !!workspaceId)
  return { clashes: data?.clashes ?? [], reload }
}

/** "4 files to place", above the sessions, while a merge waits to be settled on the map. */
export function MapClashes({ workspaceId, project, sessions, refresh, enabled }: {
  workspaceId: string
  /** Its name, when several projects are listed together. */
  project?: string
  sessions: readonly Session[]
  /** Changes when the map may have. */
  refresh: string
  enabled: boolean
}) {
  const { paired, status } = useConnection()
  const { clashes, reload } = useMapClashes(workspaceId, refresh, enabled)
  const [open, setOpen] = useState(false)
  const palette = usePalette()
  if (!clashes.length && !open) return null
  return <>
    <Pressable accessibilityRole="button" onPress={() => { tap(); setOpen(true) }}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? palette.accentSoft : palette.raised }]}>
      <Icon name="branch" color={palette.warning} size={20} />
      <View style={{ flex: 1 }}>
        <Text style={[type.heading, { color: palette.ink }]}>{clashTask(clashes)}</Text>
        {!!project && <Text numberOfLines={1} style={[type.small, { color: palette.muted }]}>{project}</Text>}
      </View>
      <Icon name="next" color={palette.faint} size={14} />
    </Pressable>
    {open && <ClashSheet workspaceId={workspaceId} clashes={clashes} sessions={sessions} canSettle={!!paired?.grants.converse && status.kind === 'online'}
      onClose={() => setOpen(false)} onSettled={reload} />}
  </>
}

function ClashSheet({ workspaceId, clashes, sessions, canSettle, onClose, onSettled }: {
  workspaceId: string; clashes: readonly MapClash[]; sessions: readonly Session[]; canSettle: boolean; onClose: () => void; onSettled: () => void
}) {
  const { paired } = useConnection()
  const { run, busy, error } = useRequest()
  const palette = usePalette()
  const [step, setStep] = useState<'start' | 'agents' | 'self'>('start')
  const [picked, setPicked] = useState<Record<string, ClashSide>>({})
  // An agent settled the last one while this was open.
  const none = !clashes.length
  useEffect(() => { if (none) onClose() }, [none, onClose])
  const groups = clashGroups(clashes)
  const chosen = clashes.filter(clash => picked[keyOf(clash)])

  const give = (conversationId?: string) => {
    if (!paired) return
    tap()
    addToDraft(paired.host.id, workspaceId, conversationId, { text: clashRequest(clashes), clashes: clashReferences(clashes) })
    onClose()
    const params = { host: paired.host.id, workspaceId }
    if (conversationId) router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { ...params, conversationId } })
    else router.push({ pathname: '/new', params })
  }
  // The picks go together, each branch's map and side as one edit.
  const settle = async () => {
    tap()
    let sent = true
    for (const group of groups) for (const side of ['ours', 'theirs'] as const) {
      const wanted = group.clashes.filter(clash => picked[keyOf(clash)] === side)
      if (!wanted.length || !sent) continue
      sent = !!await run('map.settle', { workspaceId, into: group.into, choices: wanted.map(({ keys, revision }) => ({ keys, revision, choice: side })) })
    }
    onSettled()
    if (sent) onClose()
  }

  if (step === 'agents') return <Sheet open title="Give to an agent" onClose={onClose}>
    {sessions.slice(0, 12).map(item => <SheetOption key={item.id} client={item.client} label={item.title || 'Conversation'}
      detail={item.status === 'idle' ? undefined : 'Working'} onPress={() => give(item.id)} />)}
    <SheetOption icon="new" label="New conversation" last onPress={() => give()} />
  </Sheet>
  if (step === 'self') return <Sheet open title={clashTask(clashes).replace(/^./, letter => letter.toUpperCase())} onClose={onClose}
    note={error || undefined}
    footer={<View style={styles.footer}><Button label={chosen.length < clashes.length ? `Place ${chosen.length} of ${clashes.length}` : 'Done'} disabled={busy || !chosen.length || !canSettle} onPress={() => { void settle() }} /></View>}>
    {groups.flatMap(group => group.clashes.map(clash => <View key={keyOf(clash)} style={styles.clash}>
      <Text numberOfLines={1} ellipsizeMode="middle" style={[type.heading, { color: palette.ink }]}>{clashName(clash)}</Text>
      <View accessibilityRole="radiogroup" style={styles.sides}>
        {([['ours', group.into], ['theirs', group.from]] as const).map(([side, branch]) => {
          const on = picked[keyOf(clash)] === side
          return <Pressable key={side} accessibilityRole="radio" accessibilityState={{ selected: on }}
            accessibilityLabel={`${clashPlace(clash, side)}, as on ${branchLabel(branch)}`}
            onPress={() => { tick(); setPicked(current => ({ ...current, [keyOf(clash)]: side })) }}
            style={[styles.side, { backgroundColor: on ? palette.accent : palette.surface }]}>
            <Text numberOfLines={1} ellipsizeMode="middle" style={[type.small, { color: on ? palette.onAccent : palette.muted }]}>{branchLabel(branch)}</Text>
            <Text style={{ color: on ? palette.onAccent : palette.ink, fontSize: 15, fontWeight: '600' }}>{clashPlace(clash, side)}</Text>
          </Pressable>
        })}
      </View>
    </View>))}
  </Sheet>
  return <Sheet open bare title={clashTask(clashes)} onClose={onClose}>
    {groups.map(group => <Text key={`${group.into}\n${group.from}`} style={[type.body, styles.words, { color: palette.ink }]}>
      {branchLabel(group.into)} and {branchLabel(group.from)} put <Text style={{ fontWeight: '700' }}>{clashCount(group.clashes)}</Text> {group.clashes.every(clash => clash.subject === 'file') ? group.clashes.length === 1 ? 'in a different system each' : 'in different systems' : 'differently on the map'}.
    </Text>)}
    <View style={styles.choices}>
      <Button label="Give to an agent" disabled={!paired?.grants.converse} onPress={() => { tap(); setStep('agents') }} />
      <Button label="Choose myself" kind="secondary" disabled={!canSettle} onPress={() => { tap(); setStep('self') }} />
    </View>
  </Sheet>
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 54, marginHorizontal: -8, marginBottom: 14, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 20 },
  words: { textAlign: 'center', marginBottom: 14 },
  choices: { gap: 10, paddingBottom: 6 },
  clash: { gap: 8, paddingVertical: 11 },
  sides: { flexDirection: 'row', gap: 8 },
  side: { flex: 1, gap: 2, minHeight: 58, justifyContent: 'center', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 9 },
  footer: { paddingHorizontal: 20, paddingTop: 10 },
})
