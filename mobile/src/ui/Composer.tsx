import { useEffect, useRef, useState } from 'react'
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, type TextInputInstance, View } from 'react-native'
import { matchCommands, placeCommand, typedCommand, type AgentCommandView } from '@shared/agentCommands.ts'
import { AGENT_ACCESS, CHAT_DELIVERY, agentAccessDescriptions } from '@shared/agentDelivery.ts'
import type { AgentRouteView } from '@shared/remote/routes.ts'
import { fixedAccess, recommendedAccess, type TurnChoice } from '@shared/remote/turnChoice.ts'
import type { DraftAttachments, PickSource } from '../remote/attachments'
import { AttachmentStrip } from './AttachmentStrip'
import { tick } from './feedback'
import { AgentPicker } from './AgentPicker'
import { AgentMark, TeamMark, agentName } from './Artwork'
import { Icon, type IconName } from './Icon'
import { Sheet, SheetOption } from './Picker'
import { CameraSheet } from './CameraSheet'
import { type, usePalette } from './theme'
import { DictationWaveform } from './DictationWaveform'
import { useDictation } from './useDictation'

type Open = 'model' | 'access' | 'more' | undefined

function Round({ icon, label, filled, soft, active, disabled, onPress }: {
  icon: IconName; label: string; filled?: boolean; soft?: boolean; active?: boolean; disabled?: boolean; onPress: () => void
}) {
  const palette = usePalette()
  const ink = disabled ? palette.muted : filled ? palette.onAccent : active ? palette.accent : palette.ink
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.round, {
        backgroundColor: filled ? (disabled ? palette.line : palette.accent) : active || pressed ? palette.accentSoft : soft ? palette.surface : 'transparent',
      }]}>
      <Icon name={icon} color={ink} size={20} />
    </Pressable>
  )
}

/** One of the message's options: a label, a line on what it does, and a switch. */
function SettingSwitch({ icon, label, detail, value, onChange }: { icon: IconName; label: string; detail: string; value: boolean; onChange: (value: boolean) => void }) {
  const palette = usePalette()
  return (
    <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityHint={detail} accessibilityState={{ checked: value }}
      onPress={() => onChange(!value)} style={({ pressed }) => [styles.setting, { backgroundColor: pressed ? palette.accentSoft : palette.surface }]}>
      <Icon name={icon} color={palette.accent} size={19} />
      <View style={styles.settingText}>
        <Text style={[styles.settingLabel, { color: palette.ink }]}>{label}</Text>
        <Text style={[type.small, { color: palette.muted }]}>{detail}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: palette.accent, false: palette.line }}
        thumbColor={Platform.OS === 'android' ? (value ? palette.onAccent : palette.raised) : undefined} ios_backgroundColor={palette.line} />
    </Pressable>
  )
}

/**
 * The message on top, and one row under it: the plus (photos, files, access,
 * plan and worktree), the agent and model, dictation and send.
 * The screen remembers each choice on the computer, so the desktop starts
 * from it too.
 */
export function Composer({
  inputRef, agents, choice, onChange, onAgent, continues, waits, text, onText, onSend, working, onStop, onSteer, onQueue, busy, disabled, placeholder, isNew, accessNote, attachments, commands, beside
}: {
  inputRef?: React.Ref<TextInputInstance>
  agents: AgentRouteView[]
  choice: TurnChoice | undefined
  onChange: (change: Partial<TurnChoice>) => void
  /** Apply the selected client, model and effort together. */
  onAgent: (next: TurnChoice) => void
  /** In an open conversation, whether an agent can go on with it; choosing any other starts a new conversation. */
  continues?: (agent: AgentRouteView) => boolean
  waits?: (agent: AgentRouteView) => boolean
  text: string
  onText: (text: string) => void
  onSend: (choice: TurnChoice) => void
  working?: boolean
  onStop?: () => void
  /** While the agent works: the message into the turn under way, where the agent takes one. */
  onSteer?: () => void
  /** While the agent works: the message for when the turn ends. */
  onQueue?: (choice: TurnChoice) => void
  busy: boolean
  disabled?: boolean
  placeholder: string
  isNew: boolean
  accessNote?: string
  /** The photos and files going with the message. */
  attachments?: DraftAttachments
  /** The agent's own commands and skills, as the computer listed them. */
  commands?: AgentCommandView[]
  /** Controls right after the agent, such as Background tasks. */
  beside?: React.ReactNode
}) {
  const palette = usePalette()
  const [open, setOpen] = useState<Open>()
  const [sendAfterAccess, setSendAfterAccess] = useState(false)
  const [camera, setCamera] = useState(false)
  // iOS shows a system picker only once the sheet has gone.
  const pickAfterSheet = useRef<PickSource>(undefined)
  const agent = agents.find(item => item.client === choice?.client)
  const model = agent?.models.find(item => item.id === choice?.model)
  const effort = model?.thinkingLevels?.find(level => level.id === choice?.thinking)
  const access = AGENT_ACCESS.find(level => level.id === choice?.access)
  const attached = attachments?.items ?? []
  const dictation = useDictation(text, onText)
  // Problems are an alert you dismiss, not a line of coloured text that stays.
  useEffect(() => { if (dictation.problem) Alert.alert('Dictation', dictation.problem, [{ text: 'OK', onPress: dictation.dismiss }]) }, [dictation.problem])
  const shownNotice = useRef('')
  useEffect(() => {
    const notice = attachments?.notice ?? ''
    if (notice && notice !== shownNotice.current) Alert.alert('Attachment', notice)
    shownNotice.current = notice
  }, [attachments?.notice])
  // Access is one of the message's options; picking it closes that sheet first (iOS shows one sheet at a time).
  const accessAfterSheet = useRef(false)
  // Uploads finish before the message goes; a failed one is retried or removed first.
  const canSend = !busy && !disabled && !!text.trim() && !!choice && !!agent && !attachments?.uploading && !attachments?.failed && !dictation.listening

  const send = () => {
    if (!canSend || !choice || !agent) return
    // No level chosen for this agent yet: ask, then send with the answer.
    if (!choice.access && agent.access.length) { setSendAfterAccess(true); setOpen('access'); return }
    onSend(choice)
  }
  const chooseAccess = (level: NonNullable<TurnChoice['access']>) => {
    // Choosing access can also submit the message. Let that send own the tap.
    if (!sendAfterAccess && choice?.access !== level) tick()
    onChange({ access: level })
    setOpen(undefined)
    if (sendAfterAccess && choice) { setSendAfterAccess(false); onSend({ ...choice, access: level }) }
  }

  // A command being typed where the caret is: the agent's commands that match it.
  const [caret, setCaret] = useState({ at: text.length, typing: false })
  const edited = useRef(false)
  const typed = typedCommand(text, Math.min(caret.at, text.length), caret.typing)
  const suggestions = typed && commands?.length
    ? matchCommands(typed.name, commands.filter(item => item.token.startsWith(typed.prefix)).map(item => ({ ...item, name: item.token.slice(1) }))).slice(0, 8)
    : []

  const descriptions = agent ? agentAccessDescriptions(agent.client) : undefined
  const recommended = agent ? recommendedAccess(agent) : undefined
  const fixed = agent && !agent.team ? fixedAccess(agent) : undefined
  // While the agent works, a written message goes into the turn (agents that take one; not with attachments) or waits for its end.
  const steers = !!onSteer && !!agent?.canSteer && !attached.length
  const later = <Round icon="later" label="Queue for when the agent finishes" filled={!steers} disabled={!canSend || !onQueue} onPress={() => { if (choice) onQueue?.(choice) }} />
  const action = !working
    ? <Round icon="send" label="Send" filled disabled={!canSend} onPress={send} />
    : !text.trim() && !attached.length
      ? <Round icon="stop" label="Stop the agent" filled disabled={!onStop || busy} onPress={() => onStop?.()} />
      : steers
        ? <Round icon="send" label="Send now, while the agent works" filled disabled={!canSend} onPress={() => onSteer?.()} />
        : later
  const micButton = dictation.available && !working && !dictation.listening
    ? <Round icon="mic" label="Dictate" soft disabled={disabled} onPress={dictation.toggle} />
    : null
  // Ambio chat runs on the computer's own connection: no attachments from the phone, and no worktree of its own.
  const chat = agent?.client === CHAT_DELIVERY
  // A team runs each member as the person set it on the computer: no model to choose here, and its own worktrees.
  const team = !!agent?.team
  const canAttach = !!attachments && !chat
  const accessLabel = fixed?.label ?? access?.label
  const chosen = !!choice?.plan || (isNew && choice?.where === 'worktree')
  const plusButton = <Round icon="plus" soft active={chosen}
    label={`Add photos or files, and choices for this message${accessLabel ? `, ${accessLabel}` : ''}${choice?.plan ? ', Plan first is on' : ''}`}
    onPress={() => setOpen('more')} />

  return (
    <View style={[styles.box, { backgroundColor: palette.raised, borderColor: palette.line }]}>
      {suggestions.length > 0 && (
        <ScrollView style={styles.suggestions} keyboardShouldPersistTaps="always" accessibilityLabel="Agent commands">
          {suggestions.map(item => (
            <Pressable key={item.token} accessibilityRole="button" accessibilityLabel={`${item.token}, ${item.description}`}
              onPress={() => { const next = placeCommand(text, typed!, item.token); onText(next); setCaret({ at: next.length, typing: false }) }}
              style={({ pressed }) => [styles.suggestion, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
              <Text numberOfLines={1} style={[styles.suggestionName, { color: palette.ink }]}>{item.token}{!!item.inputHint && <Text style={{ color: palette.muted, fontWeight: '400' }}>{` ${item.inputHint}`}</Text>}</Text>
              {!!item.description && <Text numberOfLines={2} style={[styles.suggestionDetail, { color: palette.muted }]}>{item.description}</Text>}
            </Pressable>
          ))}
        </ScrollView>
      )}
      {attached.length > 0 && <AttachmentStrip items={attached} onRemove={id => attachments!.remove(id)} onRetry={id => attachments!.retry(id)} />}
      <View style={styles.row}>
        <TextInput ref={inputRef} multiline placeholder={placeholder} placeholderTextColor={palette.faint} value={text} onChangeText={next => { edited.current = true; setCaret(current => ({ ...current, typing: true })); onText(next) }}
          accessibilityLabel={placeholder} editable={!busy && !dictation.listening}
          onSelectionChange={event => { const { start, end } = event.nativeEvent.selection; dictation.select(start, end); if (start === end) setCaret({ at: start, typing: edited.current }); edited.current = false }}
          style={[styles.input, { color: palette.ink }]} />
      </View>
      {dictation.listening ? (
        <View style={styles.toolbar}>
          <DictationWaveform />
          <Round icon="check" label="Done dictating" filled onPress={dictation.stop} />
        </View>
      ) : (
        <View style={styles.toolbar}>
          {plusButton}
          {!!agent && (
            <Pressable accessibilityRole="button"
              accessibilityLabel={`Agent and model: ${agent.label}${model ? `, ${model.label}` : ''}${effort ? `, ${effort.label} effort` : ''}`}
              style={({ pressed }) => [styles.model, { backgroundColor: pressed ? palette.accentSoft : palette.surface }]}
              onPress={() => setOpen('model')}>
              {team ? <TeamMark clients={agent.team?.clients} size={22} /> : <AgentMark client={agent.client} size={16} />}
              <Text numberOfLines={1} style={[styles.pillText, { color: palette.ink }]}>
                {model?.label ?? (team ? agent.label : agentName(agent.client))}
                {!!effort && <Text style={{ color: palette.muted, fontWeight: '500' }}>{` ${effort.label}`}</Text>}
              </Text>
            </Pressable>
          )}
          {beside}
          <View style={styles.spacer} />
          {micButton}
          {working && steers && !!text.trim() && later}
          {action}
        </View>
      )}

      {open === 'model' && choice && (
        <AgentPicker agents={agents} choice={choice} continues={continues} waits={waits} onApply={onAgent} onClose={() => setOpen(undefined)} />
      )}

      <Sheet title={agent ? `What may ${agent.label} do without asking?` : 'Access'} note={fixed?.detail ?? accessNote} open={open === 'access'} onClose={() => { setOpen(undefined); setSendAfterAccess(false) }}>
        {(agent?.access ?? []).map(level => (
          <SheetOption key={level.id} label={level.label} badge={level.id === recommended ? 'Recommended' : undefined}
            detail={descriptions?.[level.id] ?? AGENT_ACCESS.find(item => item.id === level.id)?.hint} selected={choice?.access === level.id}
            onPress={() => chooseAccess(level.id)} />
        ))}
      </Sheet>


      <Sheet title="Add to this message" open={open === 'more'} onClose={() => setOpen(undefined)}
        onDismiss={() => {
          const source = pickAfterSheet.current
          pickAfterSheet.current = undefined
          if (source === 'camera') setCamera(true)
          else if (source) void attachments?.pick(source)
          if (accessAfterSheet.current) { accessAfterSheet.current = false; setOpen('access') }
        }}>
        {canAttach && <View style={styles.tiles}>
          {([['camera', 'camera', 'Camera'], ['library', 'photo', 'Photos'], ['files', 'document', 'Files']] as const).map(([source, icon, label]) => (
            <Pressable key={source} accessibilityRole="button" accessibilityLabel={source === 'camera' ? 'Take a photo' : `Add from ${label}`}
              onPress={() => {
                setOpen(undefined)
                if (Platform.OS === 'ios') pickAfterSheet.current = source
                else if (source === 'camera') setCamera(true)
                else void attachments?.pick(source)
              }}
              style={({ pressed }) => [styles.tile, { backgroundColor: pressed ? palette.accentSoft : palette.surface }]}>
              <View style={[styles.tileIcon, { backgroundColor: palette.accent }]}><Icon name={icon} color={palette.onAccent} size={20} /></View>
              <Text style={[styles.tileLabel, { color: palette.ink }]}>{label}</Text>
            </Pressable>
          ))}
        </View>}
        <Text style={[type.small, styles.group, { color: palette.muted }]}>How the agent works</Text>
        <View style={[styles.settings, { backgroundColor: palette.line }]}>
          {(!!agent?.access.length || !!fixed) && <Pressable accessibilityRole="button" accessibilityLabel={`Access, ${accessLabel ?? 'not chosen'}`}
            onPress={() => { if (Platform.OS === 'ios') { accessAfterSheet.current = true; setOpen(undefined) } else setOpen('access') }}
            style={({ pressed }) => [styles.setting, { backgroundColor: pressed ? palette.accentSoft : palette.surface }]}>
            <Icon name="shield" color={palette.accent} size={19} />
            <Text style={[styles.settingLabel, { color: palette.ink }]}>Access</Text>
            <Text numberOfLines={1} style={[styles.settingValue, { color: palette.muted }]}>{accessLabel ?? 'Ask when sending'}</Text>
            <Icon name="next" color={palette.faint} size={14} />
          </Pressable>}
          <SettingSwitch icon="plan" label="Plan first" detail="Nothing changes until you approve the plan." value={!!choice?.plan}
            onChange={value => onChange({ plan: value })} />
          {isNew && !chat && !team && <SettingSwitch icon="folders" label="Own worktree" detail="Works in a copy, apart from your checkout." value={choice?.where === 'worktree'}
            onChange={value => onChange({ where: value ? 'worktree' : 'here' })} />}
        </View>
      </Sheet>
      {canAttach && <CameraSheet open={camera} onClose={() => setCamera(false)} onPhoto={uri => attachments?.addPhoto(uri)} />}
    </View>
  )
}

const styles = StyleSheet.create({
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 28, paddingHorizontal: 6, paddingTop: 11, paddingBottom: 8,
    shadowColor: '#092823', shadowRadius: 11, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.07 },
  row: { flexDirection: 'row', alignItems: 'center' },
  input: { flex: 1, minHeight: 44, maxHeight: 140, fontSize: 17, paddingHorizontal: 10, paddingTop: 8, paddingBottom: 8 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingTop: 4 },
  spacer: { flexGrow: 1 },
  model: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 44, borderRadius: 22, paddingHorizontal: 10, flexShrink: 1 },
  pillText: { fontSize: 14, fontWeight: '600', flexShrink: 1, letterSpacing: -0.2 },
  suggestions: { maxHeight: 240 },
  suggestion: { paddingHorizontal: 8, paddingVertical: 8, borderRadius: 12, gap: 2 },
  suggestionName: { fontSize: 15, fontWeight: '600', fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) },
  suggestionDetail: { fontSize: 13 },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  tiles: { flexDirection: 'row', gap: 10, paddingTop: 2 },
  tile: { flex: 1, height: 96, borderRadius: 22, alignItems: 'center', justifyContent: 'center', gap: 9 },
  tileIcon: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  tileLabel: { fontSize: 15, fontWeight: '600', letterSpacing: -0.2 },
  group: { marginTop: 22, marginBottom: 8, marginLeft: 4 },
  settings: { borderRadius: 22, overflow: 'hidden', marginBottom: 4, gap: StyleSheet.hairlineWidth },
  setting: { flexDirection: 'row', alignItems: 'center', gap: 13, paddingHorizontal: 16, minHeight: 58, paddingVertical: 11 },
  settingText: { flex: 1, gap: 2 },
  settingLabel: { fontSize: 16, fontWeight: '600', letterSpacing: -0.2, flexShrink: 0 },
  settingValue: { flex: 1, textAlign: 'right', fontSize: 15 },
})
