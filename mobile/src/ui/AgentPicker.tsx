import { useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type ScrollViewInstance } from 'react-native'
import type { AgentRouteView } from '@shared/remote/routes.ts'
import { choiceFor, type TurnChoice } from '@shared/remote/turnChoice.ts'
import { useConnection } from '../remote/connection'
import { TeamMark } from './Artwork'
import { ClientStrip } from './ClientStrip'
import { Icon } from './Icon'
import { NoPickerMatches, Sheet, SheetOption, SheetSearch } from './Picker'
import { type, usePalette } from './theme'

/** Browsing never changes a draft or starts a chat. Only the bottom action commits the choice. */
export function AgentPicker({ agents, choice, lockedClient, onApply, onClose }: {
  agents: AgentRouteView[]
  choice: TurnChoice
  lockedClient?: string
  onApply: (next: TurnChoice) => void
  onClose: () => void
}) {
  const palette = usePalette()
  const list = useRef<ScrollViewInstance>(null)
  // On open and when returning from search, keep the selection in view.
  const reveal = (y: number) => {
    if (y > 112) list.current?.scrollTo({ y: y - 56, animated: false })
  }
  const { preferences, refreshPreferences } = useConnection()
  // A team can be created or edited on desktop while this chat stays open.
  useEffect(() => { refreshPreferences() }, [refreshPreferences])
  const { height, width, fontScale } = useWindowDimensions()
  const [client, setClient] = useState(choice.client)
  const [drafts, setDrafts] = useState<Record<string, TurnChoice>>({ [choice.client]: choice })
  const [query, setQuery] = useState<string>()
  const teams = agents.filter(item => item.team)
  const clients = agents.filter(item => !item.team)
  const agent = agents.find(item => item.client === client) ?? agents.find(item => item.client === choice.client)
  if (!agent) return null
  const team = agent.team
  const draft = drafts[agent.client] ?? choiceFor(agent, preferences)
  const selected = agent.models.find(item => item.id === draft.model)
  const levels = selected?.thinkingLevels ?? []
  const startsNew = !!lockedClient && agent.client !== lockedClient
  const searching = query !== undefined
  const compact = height < 480 || fontScale > 1.55
  const filter = query?.trim().toLowerCase() ?? ''
  const models = [{ id: '', label: 'Agent default' }, ...agent.models].filter(item =>
    item.label.toLowerCase().includes(filter) || item.id.toLowerCase().includes(filter))
  const update = (patch: Partial<TurnChoice>) => setDrafts({ ...drafts, [agent.client]: { ...draft, ...patch } })
  const choose = (id: string) => { setQuery(undefined); setClient(id) }
  const selectModel = (id: string) => {
    if (id !== draft.model) {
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
        onPress={() => update({ thinking: level.id })}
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
        {teams.length > 0 && <>
          <Pressable accessibilityRole="button" accessibilityLabel="Teams" accessibilityState={{ selected: !!team }}
            onPress={() => choose(teams.find(item => item.client === choice.client)?.client ?? teams[0].client)}
            style={({ pressed }) => [styles.teams, { borderColor: team ? palette.accent : 'transparent',
              backgroundColor: team || pressed ? palette.accentSoft : 'transparent' }]}>
            <Icon name="team" size={23} color={team ? palette.accent : palette.ink} />
          </Pressable>
          <View style={[styles.divider, { backgroundColor: palette.line }]} />
        </>}
        <ClientStrip clients={clients} selected={team ? undefined : agent.client} choose={choose} />
      </View>
      <View style={styles.heading}>
        <Text numberOfLines={1} style={[styles.group, { color: palette.ink }]}>{team ? 'Teams' : agent.label.replace(/ CLI$/, '')}</Text>
        {!team && agent.models.length > 4 && (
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
  const footer = !searching && (
    <View style={[styles.footer, { borderColor: palette.line }]}>
      {!compact && effortPicker}
      {!!team && !compact && <Text style={[type.small, { color: palette.muted }]}>Each member uses the settings from your computer.</Text>}
      <Pressable accessibilityRole="button" onPress={apply}
        accessibilityLabel={startsNew ? `Start a new chat with ${agent.label} in this project` : team ? `Use ${agent.label}` : 'Done'}
        style={({ pressed }) => [styles.apply, { backgroundColor: palette.accent, opacity: pressed ? 0.8 : 1 }]}>
        <Text numberOfLines={1} style={[type.heading, { color: palette.onAccent }]}>
          {startsNew ? 'Start new chat' : team ? 'Use this team' : 'Done'}
        </Text>
      </Pressable>
    </View>
  )
  return (
    <Sheet open title={team ? 'Choose a team' : 'Choose a model'} fixedHeight={616} controls={controls} footer={footer}
      onClose={onClose} listRef={list} listKey={team ? 'teams' : searching ? 'search' : agent.client}>
      {compact && !searching && effortPicker}
      {team ? teams.map(item => (
        <SheetOption key={item.client} label={item.label} selected={item.client === agent.client} onSelectedLayout={reveal}
          mark={<TeamMark clients={item.team?.clients} size={42} />}
          detail={[`Led by ${item.team!.lead}`, item.team!.roles.length ? `Roles: ${item.team!.roles.join(', ')}` : ''].filter(Boolean).join('\n')}
          onPress={() => choose(item.client)} />
      )) : models.map(option => (
        <SheetOption key={option.id} label={option.label} detail={!agent.models.length ? 'Uses the model configured on your computer.' : undefined} selected={(draft.model ?? '') === option.id}
          onSelectedLayout={searching ? undefined : reveal} onPress={() => selectModel(option.id)} />
      ))}
      {!team && !models.length && <NoPickerMatches />}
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
  apply: { minHeight: 50, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
})
