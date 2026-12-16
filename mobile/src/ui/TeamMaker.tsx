/**
 * Makes an agent team from the phone, inside the agent picker's sheet (iOS
 * shows one sheet at a time). It asks only what a team needs: a name, who
 * leads, and who does each role, starting from the desktop's suggestions
 * (Executor on, Reviewer and Researcher off, three tasks at once in the lead's
 * checkout). Backups and instructions are edited on the computer.
 */
import { useState, type ReactNode } from 'react'
import { Platform, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native'
import { AMBIO_CHAT_CLIENT, DEFAULT_ROLES, TEAM_LIMITS } from '@shared/agentTeams.ts'
import type { AgentRouteView } from '@shared/remote/routes.ts'
import type { TeamDraft } from '@shared/remote/teams.ts'
import { useConnection } from '../remote/connection'
import { AgentMark } from './Artwork'
import { tap, tick } from './feedback'
import { ClientStrip } from './ClientStrip'
import { Icon } from './Icon'
import { type, usePalette } from './theme'

interface Role { id: string; name: string; on: boolean; client: string }

/** The form's parts for the picker's sheet: what goes in the list, and the footer. */
export function useTeamMaker({ agents, onMade }: { agents: AgentRouteView[]; onMade: (teamId: string, startable: boolean) => void }) {
  const palette = usePalette()
  const { client, refreshPreferences } = useConnection()
  // Ambio chat members need a saved connection, which is chosen on the computer.
  const members = agents.filter(item => !item.team && item.client !== AMBIO_CHAT_CLIENT)
  const first = members[0]?.client ?? ''
  const [name, setName] = useState('')
  const [lead, setLead] = useState(first)
  const [roles, setRoles] = useState<Role[]>(() => DEFAULT_ROLES.map((role, index) => ({ id: role.id, name: role.name, on: index === 0, client: first })))
  const [tasks, setTasks] = useState(3)
  const [worktree, setWorktree] = useState(false)
  const [choosing, setChoosing] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const label = (id: string) => members.find(item => item.client === id)?.label.replace(/ CLI$/, '') ?? id
  const ready = !!name.trim() && !!lead && roles.some(role => role.on)
  const save = async () => {
    if (!client || !ready || saving) return
    tap()
    setSaving(true)
    setError('')
    const team: TeamDraft = {
      name: name.trim(), lead: { client: lead },
      roles: roles.filter(role => role.on).map(role => ({ name: role.name, member: { client: role.client } })),
      maxChildren: tasks, isolation: worktree ? 'worktree' : 'shared',
    }
    try {
      const made = await client.request<{ id: string; startable?: boolean }>('team.save', { team })
      refreshPreferences()
      onMade(made.id, made.startable !== false)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSaving(false)
    }
  }

  /** Who does a part: the agent's mark and name; tapping it opens the agents under the row. */
  const who = (key: string, title: string, chosen: string, choose: (id: string) => void, extra?: ReactNode, dim?: boolean) => (
    <View key={key} style={[styles.part, { backgroundColor: palette.surface }]}>
      <View style={styles.partRow}>
        <View style={[styles.partText, dim && { opacity: 0.45 }]}>
          <Text style={[styles.partTitle, { color: palette.ink }]}>{title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={`${title}: ${label(chosen)}. Change`} disabled={dim}
            onPress={() => setChoosing(choosing === key ? undefined : key)}
            style={({ pressed }) => [styles.chip, { opacity: pressed ? 0.6 : 1 }]}>
            <AgentMark client={chosen} size={20} />
            <Text numberOfLines={1} style={[type.small, { color: palette.accent, fontWeight: '600', flexShrink: 1 }]}>{label(chosen)}</Text>
            <Icon name="down" color={palette.accent} size={12} />
          </Pressable>
        </View>
        {extra}
      </View>
      {choosing === key && !dim && (
        <View style={styles.strip}>
          <ClientStrip clients={members} selected={chosen} choose={id => { if (id !== chosen) tick(); choose(id); setChoosing(undefined) }} />
        </View>
      )}
    </View>
  )

  const body = !members.length ? (
    <Text style={[type.body, styles.none, { color: palette.muted }]}>No agents on this computer can join a team.</Text>
  ) : (
    <View style={styles.form}>
      <TextInput value={name} onChangeText={setName} placeholder="Team name" placeholderTextColor={palette.faint}
        maxLength={TEAM_LIMITS.name} autoFocus returnKeyType="done" accessibilityLabel="Team name"
        style={[type.body, styles.name, { color: palette.ink, backgroundColor: palette.surface, borderColor: name.trim() ? palette.accent : palette.line }]} />

      <Text style={[styles.caption, { color: palette.ink }]}>Who works on it</Text>
      <View style={styles.group}>
        {who('lead', 'Lead', lead, setLead)}
        {roles.map(role => who(role.id, role.name, role.client,
          id => setRoles(current => current.map(item => (item.id === role.id ? { ...item, client: id } : item))),
          <Switch value={role.on} accessibilityLabel={role.name}
            onValueChange={on => setRoles(current => current.map(item => (item.id === role.id ? { ...item, on } : item)))}
            trackColor={{ true: palette.accent, false: palette.line }} ios_backgroundColor={palette.line}
            thumbColor={Platform.OS === 'android' ? (role.on ? palette.onAccent : palette.raised) : undefined} />,
          !role.on))}
      </View>

      <Text style={[styles.caption, { color: palette.ink }]}>How it works</Text>
      <View style={styles.group}>
        <View style={[styles.part, styles.partRow, { backgroundColor: palette.surface }]}>
          <View style={styles.partText}>
            <Text style={[styles.partTitle, { color: palette.ink }]}>Tasks at once</Text>
            <Text style={[type.small, { color: palette.muted }]}>How many the lead may run together</Text>
          </View>
          <View style={[styles.stepper, { backgroundColor: palette.raised }]}>
            <Pressable accessibilityRole="button" accessibilityLabel="Fewer tasks at once" disabled={tasks <= TEAM_LIMITS.minChildren}
              onPress={() => { tick(); setTasks(tasks - 1) }} style={({ pressed }) => [styles.step, { opacity: tasks <= TEAM_LIMITS.minChildren ? 0.3 : pressed ? 0.6 : 1 }]}>
              <Text style={[styles.stepText, { color: palette.accent }]}>−</Text>
            </Pressable>
            <Text accessibilityLabel={`${tasks} tasks at once`} style={[styles.count, { color: palette.ink }]}>{tasks}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="More tasks at once" disabled={tasks >= TEAM_LIMITS.maxChildren}
              onPress={() => { tick(); setTasks(tasks + 1) }} style={({ pressed }) => [styles.step, { opacity: tasks >= TEAM_LIMITS.maxChildren ? 0.3 : pressed ? 0.6 : 1 }]}>
              <Text style={[styles.stepText, { color: palette.accent }]}>+</Text>
            </Pressable>
          </View>
        </View>
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: worktree }} onPress={() => setWorktree(!worktree)}
          style={[styles.part, styles.partRow, { backgroundColor: palette.surface }]}>
          <View style={styles.partText}>
            <Text style={[styles.partTitle, { color: palette.ink }]}>Each task in its own worktree</Text>
            <Text style={[type.small, { color: palette.muted }]}>Off: tasks work in the lead’s checkout</Text>
          </View>
          <Switch value={worktree} onValueChange={setWorktree} trackColor={{ true: palette.accent, false: palette.line }} ios_backgroundColor={palette.line}
            thumbColor={Platform.OS === 'android' ? (worktree ? palette.onAccent : palette.raised) : undefined} />
        </Pressable>
      </View>
      <Text style={[type.small, { color: palette.muted }]}>Add backups and instructions for the lead on your computer, in Agent teams.</Text>
    </View>
  )

  const footer = (
    <View style={[styles.footer, { borderColor: palette.line }]}>
      {!!error && <Text accessibilityRole="alert" style={[type.small, { color: palette.danger }]}>{error}</Text>}
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: !ready || saving }} disabled={!ready || saving} onPress={() => { void save() }}
        style={({ pressed }) => [styles.apply, { backgroundColor: palette.accent, opacity: !ready || saving ? 0.4 : pressed ? 0.8 : 1 }]}>
        <Text style={[type.heading, { color: palette.onAccent }]}>{saving ? 'Creating…' : 'Create team'}</Text>
      </Pressable>
    </View>
  )
  return { body, footer }
}

const styles = StyleSheet.create({
  form: { gap: 12, paddingHorizontal: 4, paddingBottom: 12 },
  name: { minHeight: 50, borderRadius: 16, borderWidth: 1.5, paddingHorizontal: 16 },
  caption: { fontWeight: '600', fontSize: 16, marginTop: 6 },
  group: { borderRadius: 18, overflow: 'hidden', gap: StyleSheet.hairlineWidth },
  part: { paddingHorizontal: 16, paddingVertical: 12 },
  partRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  partText: { flex: 1, gap: 3 },
  partTitle: { fontSize: 16, fontWeight: '600' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 30 },
  strip: { marginTop: 8, marginHorizontal: -12, height: 54, flexDirection: 'row', alignItems: 'center' },
  stepper: { flexDirection: 'row', alignItems: 'center', borderRadius: 14 },
  step: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  stepText: { fontSize: 22, fontWeight: '500' },
  count: { minWidth: 22, textAlign: 'center', fontSize: 17, fontWeight: '600' },
  none: { margin: 24, textAlign: 'center' },
  footer: { gap: 10, paddingTop: 13, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 20 },
  apply: { minHeight: 50, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
})
