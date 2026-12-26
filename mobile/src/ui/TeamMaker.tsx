/**
 * Makes or changes an agent team from the phone, inside the agent picker's sheet (iOS
 * shows one sheet at a time). It asks only what a team needs: a name, who
 * leads, and who does each role, starting from the desktop's suggestions
 * (Executor on, Reviewer and Researcher off, three tasks at once in the lead's
 * checkout). Backups and instructions are edited on the computer, which keeps
 * them when a team is changed here.
 */
import { useState, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native'
import { AMBIO_CHAT_CLIENT, DEFAULT_ROLES, namedByAmbio, suggestedTeamName, TEAM_LIMITS, type TeamMember } from '@shared/agentTeams.ts'
import type { AgentRouteView } from '@shared/remote/routes.ts'
import type { TeamDraft, TeamEdit } from '@shared/remote/teams.ts'
import { useConnection } from '../remote/connection'
import { AgentMark, agentName } from './Artwork'
import { tap, tick } from './feedback'
import { ClientStrip } from './ClientStrip'
import { Icon } from './Icon'
import { type, usePalette } from './theme'

interface Role { id: string; name: string; on: boolean; member: TeamMember }

/** The roles a new team starts from, the first one on. */
const suggested = (client: string): Role[] => DEFAULT_ROLES.map((role, index) => ({ id: role.id, name: role.name, on: index === 0, member: { client } }))

/** The form's parts for the picker's sheet: what goes in the list, and the footer. */
export function useTeamMaker({ agents, onMade }: { agents: AgentRouteView[]; onMade: (teamId: string, startable: boolean) => void }) {
  const palette = usePalette()
  const { client, refreshPreferences } = useConnection()
  // Ambio chat members need a saved connection, which is chosen on the computer.
  const members = agents.filter(item => !item.team && item.client !== AMBIO_CHAT_CLIENT)
  const first = members[0]?.client ?? ''
  const [name, setName] = useState('')
  const [renamed, setRenamed] = useState(false)
  const [lead, setLead] = useState<TeamMember>({ client: first })
  const [roles, setRoles] = useState<Role[]>(() => suggested(first))
  const [tasks, setTasks] = useState(3)
  const [worktree, setWorktree] = useState(false)
  const [choosing, setChoosing] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<TeamEdit>()

  /** Opens the form on a saved team, or on a new one, where an unfinished new one is still there. */
  const start = (team?: TeamEdit) => {
    setChoosing(undefined)
    setError('')
    if (!team && !editing) return
    const suggestions = suggested(first)
    const others = suggestions.filter(role => !team?.roles.some(item => item.id === role.id || item.name.toLowerCase() === role.name.toLowerCase()))
    setEditing(team)
    setName(team?.name ?? '')
    setRenamed(false)
    setLead(team?.lead ?? { client: first })
    setRoles(team ? [...team.roles.map(role => ({ ...role, on: true })), ...others.map(role => ({ ...role, on: false }))] : suggestions)
    setTasks(team?.maxChildren ?? 3)
    setWorktree(team?.isolation === 'worktree')
  }

  const modelsOf = (id: string) => members.find(item => item.client === id)?.models ?? []
  const label = ({ client: id, model }: TeamMember) => [
    members.find(item => item.client === id)?.label.replace(/ CLI$/, '') ?? agentName(id),
    model && (modelsOf(id).find(item => item.id === model)?.label ?? model),
  ].filter(Boolean).join(', ')
  // Named as the computer's editor names one, so it recognizes a name Ambio suggested, there or here.
  const nameFrom = (from: TeamMember, role?: { id: string; name: string; member: TeamMember }) => suggestedTeamName(from, role, ({ client: id, model }) =>
    modelsOf(id).find(item => item.id === model)?.label ?? agents.find(item => item.client === id)?.label ?? agentName(id))
  const suggestion = nameFrom(lead, roles.find(role => role.on))
  // A name Ambio gave goes on following the lineup; one the person typed is theirs.
  const follows = !renamed && !!editing && (editing.autoName ?? (editing.name === nameFrom(editing.lead, editing.roles[0])
    || namedByAmbio(editing, agents.flatMap(item => [item.label, ...item.models.map(model => model.label)]))))
  const shownName = follows ? suggestion : name
  const ready = !!lead.client && roles.some(role => role.on)
  const save = async () => {
    if (!client || !ready || saving) return
    tap()
    setSaving(true)
    setError('')
    const chosen = shownName.trim() || suggestion
    const team: TeamDraft = {
      ...(editing ? { id: editing.id, updatedAt: editing.updatedAt } : {}), name: chosen, autoName: follows || chosen === suggestion, lead,
      roles: roles.filter(role => role.on).map(role => ({ id: role.id, name: role.name, member: role.member })),
      maxChildren: tasks, isolation: worktree ? 'worktree' : 'shared',
    }
    try {
      const made = await client.request<{ id: string; startable?: boolean }>('team.save', { team })
      refreshPreferences()
      setEditing(undefined)
      setName('')
      onMade(made.id, made.startable !== false)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSaving(false)
    }
  }

  /** A row of choices that scrolls sideways; the first is the agent's own default. */
  const chips = (title: string, items: { id: string; label: string }[], chosen: string | undefined, choose: (id?: string) => void) => (
    <View style={styles.choice}>
      <Text style={[type.small, { color: palette.muted }]}>{title}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.bleed} contentContainerStyle={styles.chips}>
        {[{ id: '', label: 'Default' }, ...items].map(item => {
          const on = item.id === (chosen ?? '')
          return (
            <Pressable key={item.id} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${title}: ${item.label}`}
              onPress={() => { if (!on) { tick(); choose(item.id || undefined) } }}
              style={({ pressed }) => [styles.option, { backgroundColor: on || pressed ? palette.accentSoft : palette.raised, borderColor: on ? palette.accent : 'transparent' }]}>
              <Text style={[type.small, { color: on ? palette.accent : palette.ink, fontWeight: on ? '700' : '500' }]}>{item.label}</Text>
            </Pressable>
          )
        })}
      </ScrollView>
    </View>
  )

  /** Who does a part: the agent's mark, name and model; tapping it opens the choices under the row. */
  const who = (key: string, title: string, chosen: TeamMember, choose: (next: TeamMember) => void, extra?: ReactNode, dim?: boolean) => {
    const models = modelsOf(chosen.client)
    const known = !chosen.model || models.some(item => item.id === chosen.model)
    const levels = models.find(item => item.id === chosen.model)?.thinkingLevels ?? []
    return <View key={key} style={[styles.part, { backgroundColor: palette.surface }]}>
      <View style={styles.partRow}>
        <View style={[styles.partText, dim && { opacity: 0.45 }]}>
          <Text style={[styles.partTitle, { color: palette.ink }]}>{title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={`${title}: ${label(chosen)}. Change`} disabled={dim}
            onPress={() => setChoosing(choosing === key ? undefined : key)}
            style={({ pressed }) => [styles.chip, { opacity: pressed ? 0.6 : 1 }]}>
            <AgentMark client={chosen.client} size={20} />
            <Text numberOfLines={1} style={[type.small, { color: palette.accent, fontWeight: '600', flexShrink: 1 }]}>{label(chosen)}</Text>
            <Icon name="down" color={palette.accent} size={12} />
          </Pressable>
        </View>
        {extra}
      </View>
      {choosing === key && !dim && (
        <View style={styles.strip}>
          <ClientStrip clients={members} selected={chosen.client} choose={id => { if (id !== chosen.client) { tick(); choose({ client: id }) } }} />
        </View>
      )}
      {choosing === key && !dim && !!models.length && chips('Model', known ? models : [...models, { id: chosen.model!, label: chosen.model! }], chosen.model,
        model => choose({ client: chosen.client, ...(model ? { model } : {}) }))}
      {choosing === key && !dim && !!levels.length && chips('Reasoning effort', levels, chosen.thinking,
        thinking => choose({ client: chosen.client, model: chosen.model, ...(thinking ? { thinking } : {}) }))}
    </View>
  }

  const body = !members.length ? (
    <Text style={[type.body, styles.none, { color: palette.muted }]}>No agents on this computer can join a team.</Text>
  ) : (
    <View style={styles.form}>
      <TextInput value={shownName} onChangeText={next => { setRenamed(true); setName(next) }} placeholder={suggestion} placeholderTextColor={palette.faint}
        maxLength={TEAM_LIMITS.name} autoFocus={!editing} returnKeyType="done" accessibilityLabel="Team name"
        style={[type.body, styles.name, { color: palette.ink, backgroundColor: palette.surface, borderColor: shownName.trim() ? palette.accent : palette.line }]} />

      <Text style={[styles.caption, { color: palette.ink }]}>Who works on it</Text>
      <View style={styles.group}>
        {who('lead', 'Lead', lead, setLead)}
        {roles.map(role => who(role.id, role.name, role.member,
          next => setRoles(current => current.map(item => (item.id === role.id ? { ...item, member: next } : item))),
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
      <Text style={[type.small, { color: palette.muted }]}>{editing ? 'Backups and instructions stay as they are. Change them on your computer, in Agent teams.' : 'Add backups and instructions for the lead on your computer, in Agent teams.'}</Text>
    </View>
  )

  const footer = (
    <View style={[styles.footer, { borderColor: palette.line }]}>
      {!!error && <Text accessibilityRole="alert" style={[type.small, { color: palette.danger }]}>{error}</Text>}
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: !ready || saving }} disabled={!ready || saving} onPress={() => { void save() }}
        style={({ pressed }) => [styles.apply, { backgroundColor: palette.accent, opacity: !ready || saving ? 0.4 : pressed ? 0.8 : 1 }]}>
        <Text style={[type.heading, { color: palette.onAccent }]}>{editing ? saving ? 'Saving…' : 'Save' : saving ? 'Creating…' : 'Create team'}</Text>
      </Pressable>
    </View>
  )
  return { body, footer, start, editing: !!editing }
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
  choice: { gap: 7, marginTop: 10 },
  bleed: { marginHorizontal: -16 },
  chips: { gap: 7, paddingHorizontal: 16 },
  option: { minHeight: 36, justifyContent: 'center', borderRadius: 12, borderWidth: 1.5, paddingHorizontal: 12 },
  stepper: { flexDirection: 'row', alignItems: 'center', borderRadius: 14 },
  step: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  stepText: { fontSize: 22, fontWeight: '500' },
  count: { minWidth: 22, textAlign: 'center', fontSize: 17, fontWeight: '600' },
  none: { margin: 24, textAlign: 'center' },
  footer: { gap: 10, paddingTop: 13, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 20 },
  apply: { minHeight: 50, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
})
