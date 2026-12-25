import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type ScrollViewInstance } from 'react-native'
import type { AgentRouteView } from '@shared/remote/routes.ts'
import type { TeamEdit } from '@shared/remote/teams.ts'
import { choiceFor, type TurnChoice } from '@shared/remote/turnChoice.ts'
import { useConnection } from '../remote/connection'
import { tick } from './feedback'
import { TeamMark } from './Artwork'
import { ClientStrip } from './ClientStrip'
import { Icon } from './Icon'
import { NoPickerMatches, Sheet, SheetOption, SheetSearch } from './Picker'
import { useTeamMaker } from './TeamMaker'
import { type, usePalette } from './theme'

/** Browsing never changes a draft or starts a chat. Only the bottom action commits the choice. */
export function AgentPicker({ agents, choice, continues, waits, onApply, onClose }: {
  agents: AgentRouteView[]
  choice: TurnChoice
  /** In an open conversation, whether an agent can go on with it; any other starts a new one. */
  continues?: (agent: AgentRouteView) => boolean
  /** Whether an agent cannot take the conversation yet, while its team works. */
  waits?: (agent: AgentRouteView) => boolean
  onApply: (next: TurnChoice) => void
  onClose: () => void
}) {
  const palette = usePalette()
  const list = useRef<ScrollViewInstance>(null)
  // On open and when returning from search, keep the selection in view.
  const reveal = (y: number) => {
    if (y > 112) list.current?.scrollTo({ y: y - 56, animated: false })
  }
  const { preferences, refreshPreferences, paired, client: remote } = useConnection()
  // A team can be created or edited on desktop while this chat stays open.
  useEffect(() => { refreshPreferences() }, [refreshPreferences])
  const { height, width, fontScale } = useWindowDimensions()
  const [client, setClient] = useState(choice.client)
  const [drafts, setDrafts] = useState<Record<string, TurnChoice>>({ [choice.client]: choice })
  const [query, setQuery] = useState<string>()
  // The Teams view with no team chosen yet: none saved, or one just made that has not arrived.
  const [teamsOpen, setTeamsOpen] = useState(false)
  const [making, setMaking] = useState(false)
  // The team made here, until the computer's list brings it; one beyond this phone's limit never comes.
  const [made, setMade] = useState<{ id: string; startable: boolean }>()
  const maker = useTeamMaker({ agents, onMade: (id, startable) => {
    setMaking(false); setTeamsOpen(true); setClient(`team:${id}`); setMade({ id, startable })
  } })
  const [opening, setOpening] = useState('')
  const [editError, setEditError] = useState('')
  const startNew = () => { maker.start(); setMaking(true) }
  const edit = async (id: string) => {
    if (!remote || opening) return
    tick()
    setOpening(id)
    setEditError('')
    try {
      maker.start(await remote.request<TeamEdit>('team.get', { teamId: id.slice('team:'.length) }))
      setMaking(true)
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure)
      setEditError(message.startsWith('Unknown operation') ? 'Update Ambio on your computer to edit teams from this phone.' : message)
    } finally {
      setOpening('')
    }
  }
  const waitingForMade = !!made && !agents.some(item => item.client === `team:${made.id}`)
  const canMake = !!paired?.grants.converse
  const teams = agents.filter(item => item.team)
  const clients = agents.filter(item => !item.team)
  const agent = agents.find(item => item.client === client) ?? agents.find(item => item.client === choice.client) ?? clients[0]
  if (!agent) return null
  const team = agent.team
  const showTeams = !!team || teamsOpen
  const draft = drafts[agent.client] ?? choiceFor(agent, preferences)
  const selected = agent.models.find(item => item.id === draft.model)
  const levels = selected?.thinkingLevels ?? []
  const startsNew = !!continues && !continues(agent)
  const waiting = !startsNew && !!waits?.(agent)
  const searching = query !== undefined
  const compact = height < 480 || fontScale > 1.55
  const filter = query?.trim().toLowerCase() ?? ''
  const models = [{ id: '', label: 'Agent default' }, ...agent.models].filter(item =>
    item.label.toLowerCase().includes(filter) || item.id.toLowerCase().includes(filter))
  const update = (patch: Partial<TurnChoice>) => setDrafts({ ...drafts, [agent.client]: { ...draft, ...patch } })
  const choose = (id: string) => {
    const isTeam = !!agents.find(item => item.client === id)?.team
    if (id !== agent.client || showTeams !== isTeam) tick()
    setQuery(undefined)
    setClient(id)
    setTeamsOpen(isTeam)
  }
  const openTeams = () => {
    if (showTeams) return
    if (teams.length) choose(teams.find(item => item.client === choice.client)?.client ?? teams[0].client)
    else { tick(); setTeamsOpen(true) }
  }
  const selectModel = (id: string) => {
    if (id !== (draft.model ?? '')) {
      tick()
      const thinking = id ? choiceFor(agent, preferences, { model: id }).thinking : undefined
      update({ model: id || undefined, thinking })
    }
    setQuery(undefined)
  }
  const apply = () => {
    onClose()
    onApply(draft)
  }
  const effortWidth = Math.min(512, width - 48) / Math.max(1, levels.length)
  const scrollEffort = levels.some(level => (level.label.length * 8 + 20) * fontScale > effortWidth)
  const effort = levels.map((level, n) => {
    const active = level.id === draft.thinking
    const color = active ? palette.accent : palette.ink
    return (
      <Pressable key={level.id} accessibilityRole="radio" accessibilityLabel={level.label} accessibilityState={{ selected: active }}
        onPress={() => { if (!active) { tick(); update({ thinking: level.id }) } }}
        style={({ pressed }) => [styles.level, scrollEffort ? { paddingHorizontal: 14 } : { flex: 1 },
          { backgroundColor: active ? palette.raised : pressed ? palette.accentSoft : 'transparent' }]}>
        {levels.length === 3 && effortWidth >= 96 * fontScale && <View style={styles.bars}>
          {[0, 1, 2].map(bar => <View key={bar} style={{ width: 3, height: 5 + bar * 4, borderRadius: 1,
            backgroundColor: color, opacity: bar <= n ? 1 : 0.22 }} />)}
        </View>}
        <Text style={{ color, fontSize: 14, fontWeight: active ? '700' : '500' }}>{level.label}</Text>
      </Pressable>
    )
  })
  const controls = searching ? (
    <View style={styles.find}>
      <View style={styles.grow}><SheetSearch autoFocus label="Search models" value={query} onChange={setQuery} /></View>
      <Pressable accessibilityRole="button" style={styles.cancel} onPress={() => setQuery(undefined)}>
        <Text style={[type.body, { color: palette.accent }]}>Cancel</Text>
      </Pressable>
    </View>
  ) : (
    <>
      <View style={styles.strip}>
        {(teams.length > 0 || canMake) && <>
          <Pressable accessibilityRole="button" accessibilityLabel="Teams" accessibilityState={{ selected: showTeams }}
            onPress={openTeams}
            style={({ pressed }) => [styles.teams, { borderColor: showTeams ? palette.accent : 'transparent',
              backgroundColor: showTeams || pressed ? palette.accentSoft : 'transparent' }]}>
            <Icon name="team" size={23} color={showTeams ? palette.accent : palette.ink} />
          </Pressable>
          <View style={[styles.divider, { backgroundColor: palette.line }]} />
        </>}
        <ClientStrip clients={clients} selected={showTeams ? undefined : agent.client} choose={choose} />
      </View>
      <View style={styles.heading}>
        <Text numberOfLines={1} style={[styles.group, { color: palette.ink }]}>{showTeams ? 'Teams' : agent.label.replace(/ CLI$/, '')}</Text>
        {!showTeams && agent.models.length > 4 && (
          <Pressable accessibilityRole="button" accessibilityLabel="Search models" onPress={() => setQuery('')} style={styles.search}>
            <Icon name="search" color={palette.accent} size={19} />
          </Pressable>
        )}
      </View>
    </>
  )

  const effortPicker = !!levels.length && (
    <View style={styles.effort}>
      <Text style={[styles.caption, { color: palette.ink }]}>Reasoning effort</Text>
      <View style={[styles.levels, { backgroundColor: palette.surface }]}>
        {scrollEffort ? <ScrollView horizontal keyboardShouldPersistTaps="handled">{effort}</ScrollView> : effort}
      </View>
    </View>
  )
  const footer = !searching && (!showTeams || team) && (
    <View style={[styles.footer, { borderColor: palette.line }]}>
      {!compact && effortPicker}
      {waiting && <Text style={[type.small, { color: palette.muted }]}>Its team is still working. Choose one agent when its tasks have finished, or stop them.</Text>}
      <Pressable accessibilityRole="button" onPress={apply} disabled={waiting} accessibilityState={{ disabled: waiting }}
        accessibilityLabel={startsNew ? `Start a new chat with ${agent.label} in this project` : team ? `Use ${agent.label}` : 'Done'}
        style={({ pressed }) => [styles.apply, { backgroundColor: palette.accent, opacity: waiting ? 0.4 : pressed ? 0.8 : 1 }]}>
        <Text numberOfLines={1} style={[type.heading, { color: palette.onAccent }]}>
          {startsNew ? 'Start new chat' : team ? 'Use this team' : 'Done'}
        </Text>
      </Pressable>
    </View>
  )
  if (making) {
    return (
      <Sheet open title={maker.editing ? 'Edit team' : 'New team'} fixedHeight={616} footer={maker.footer} onClose={onClose} listKey="team-form"
        controls={
          <Pressable accessibilityRole="button" onPress={() => setMaking(false)} style={styles.back}>
            <Icon name="back" color={palette.accent} size={16} />
            <Text style={[type.body, { color: palette.accent }]}>Teams</Text>
          </Pressable>
        }>
        {maker.body}
      </Sheet>
    )
  }
  const newTeam = canMake && (
    <Pressable accessibilityRole="button" onPress={startNew}
      style={({ pressed }) => [styles.newTeam, { borderColor: palette.line, backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
      <View style={[styles.plus, { backgroundColor: palette.accentSoft }]}><Icon name="plus" color={palette.accent} size={18} /></View>
      <Text style={[type.heading, { color: palette.accent }]}>New team</Text>
    </Pressable>
  )
  return (
    <Sheet open title={showTeams ? 'Choose a team' : 'Choose a model'} fixedHeight={616} controls={controls} footer={footer || undefined}
      onClose={onClose} listRef={list} listKey={showTeams ? 'teams' : searching ? 'search' : agent.client}>
      {compact && !searching && !showTeams && effortPicker}
      {showTeams && !!editError && <Text accessibilityRole="alert" style={[type.small, styles.empty, { color: palette.danger }]}>{editError}</Text>}
      {showTeams && waitingForMade && <Text style={[type.small, styles.empty, { color: palette.muted }]}>
        {made.startable ? 'Your team is saved. It appears here in a moment.'
          : 'Your team is saved on the computer. One of its agents can do more than this phone allows, so it can’t start from here. Raise this phone’s limit on the computer, in Settings, Devices, to start it from your phone.'}
      </Text>}
      {showTeams && !teams.length && !waitingForMade && <Text style={[type.body, styles.empty, { color: palette.muted }]}>
        A team has a lead that splits the work and hands each part to the agent you choose for it.
      </Text>}
      {showTeams ? teams.map((item, index) => (
        <SheetOption key={item.client} last={index === teams.length - 1} label={item.label} selected={item.client === agent.client} onSelectedLayout={reveal}
          mark={<TeamMark clients={item.team?.clients} size={42} />}
          detail={[`Led by ${item.team!.lead}`, item.team!.roles.length ? `Roles: ${item.team!.roles.join(', ')}` : ''].filter(Boolean).join('\n')}
          trailing={canMake && <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${item.label}`} disabled={!!opening} onPress={() => { void edit(item.client) }}
            style={({ pressed }) => [styles.edit, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
            {opening === item.client ? <ActivityIndicator color={palette.accent} /> : <Icon name="rename" color={palette.accent} size={19} />}
          </Pressable>}
          onPress={() => choose(item.client)} />
      )).concat(newTeam ? [<View key="new">{newTeam}</View>] : []) : models.map(option => (
        <SheetOption key={option.id} label={option.label} detail={!agent.models.length ? 'Uses the model configured on your computer.' : undefined} selected={(draft.model ?? '') === option.id}
          onSelectedLayout={searching ? undefined : reveal} onPress={() => selectModel(option.id)} />
      ))}
      {!showTeams && !models.length && <NoPickerMatches />}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  strip: { flexDirection: 'row', alignItems: 'center', marginLeft: 16, marginRight: 10, height: 54 },
  teams: { width: 46, height: 46, borderRadius: 14, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  divider: { height: 24, width: 1, marginLeft: 9, marginRight: 6 },
  heading: { flexDirection: 'row', alignItems: 'center', height: 48, paddingLeft: 20, paddingRight: 10 },
  group: { flex: 1, fontSize: 19, letterSpacing: -0.45, fontWeight: '600' },
  search: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  find: { flexDirection: 'row' },
  grow: { flex: 1 },
  cancel: { minHeight: 44, paddingRight: 20, paddingBottom: 12, justifyContent: 'center' },
  footer: { gap: 12, paddingTop: 13, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 20 },
  effort: { gap: 12 },
  caption: { fontWeight: '600', fontSize: 16 },
  levels: { flexDirection: 'row', borderRadius: 16, padding: 4 },
  level: { flexDirection: 'row', borderRadius: 12, minHeight: 44, justifyContent: 'center', alignItems: 'center', gap: 6 },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 2 },
  back: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 20, alignSelf: 'flex-start' },
  newTeam: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, borderRadius: 18, borderWidth: 1, borderStyle: 'dashed', paddingHorizontal: 14, marginTop: 4 },
  edit: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  plus: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  empty: { marginHorizontal: 8, marginBottom: 12 },
  apply: { minHeight: 50, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
})
