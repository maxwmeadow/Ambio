import { useRef, useState } from 'react'
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { matchCommands, type AgentCommandView } from '@shared/agentCommands.ts'
import { AGENT_ACCESS, CHAT_DELIVERY, agentAccessDescriptions } from '@shared/agentDelivery.ts'
import type { AgentRouteView } from '@shared/remote/routes.ts'
import { fixedAccess, recommendedAccess, type TurnChoice } from '@shared/remote/turnChoice.ts'
import type { DraftAttachments, PickSource } from '../remote/attachments'
import { AttachmentStrip } from './AttachmentStrip'
import { Icon, type IconName } from './Icon'
import { NoPickerMatches, Sheet, SheetOption, SheetSearch } from './Picker'
import { usePalette } from './theme'
import { useDictation } from './useDictation'

type Open = 'model' | 'access' | 'more' | 'attach' | undefined
type ModelTab = 'agent' | 'model' | 'effort'

function Pill({ label, detail, warn, icon, onPress, accessibilityLabel }: {
  label: string; detail?: string; warn?: boolean; icon?: IconName; onPress: () => void; accessibilityLabel: string
}) {
  const palette = usePalette()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} hitSlop={6}
      style={({ pressed }) => [styles.pill, { backgroundColor: pressed ? palette.accentSoft : warn ? palette.warningSurface : palette.surface }]}>
      {!!icon && <Icon name={icon} color={palette.accent} size={14} />}
      <Text numberOfLines={1} style={[styles.pillText, { color: warn ? palette.warning : palette.ink }]}>
        {label}{!!detail && <Text style={{ color: palette.muted, fontWeight: '400' }}>{` ${detail}`}</Text>}
      </Text>
    </Pressable>
  )
}

function Round({ icon, label, filled, active, disabled, onPress }: {
  icon: IconName; label: string; filled?: boolean; active?: boolean; disabled?: boolean; onPress: () => void
}) {
  const palette = usePalette()
  const ink = disabled ? palette.muted : filled ? palette.onAccent : active ? palette.accent : palette.ink
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} hitSlop={6}
      style={({ pressed }) => [styles.round, {
        backgroundColor: filled ? (disabled ? palette.line : palette.accent) : active || pressed ? palette.accentSoft : palette.surface,
      }]}>
      <Icon name={icon} color={ink} size={18} />
    </Pressable>
  )
}

/**
 * The message box, as chat apps have it: a pill at rest that grows into a
 * box with the turn's choices inside it. The model pill switches agent and
 * model, the access pill says how much the agent may do (and asks the first
 * time, never preselected), and the options button holds Plan first and worktree.
 * The paperclip adds photos and files, which upload while the person writes;
 * the microphone dictates into the draft, transcribed on the phone. Typing /
 * (or $ for a Codex skill) lists the agent's own commands and skills.
 * The screen remembers each choice on the computer, so the desktop starts
 * from it too.
 */
export function Composer({
  agents, choice, onChange, onAgent, lockedClient, text, onText, onSend, working, onStop, onSteer, onQueue, busy, disabled, placeholder, isNew, accessNote, attachments, commands,
}: {
  agents: AgentRouteView[]
  choice: TurnChoice | undefined
  onChange: (change: Partial<TurnChoice>) => void
  /** Another agent was chosen. */
  onAgent: (client: string) => void
  /** An open conversation continues with its agent: choosing another starts a new conversation. */
  lockedClient?: string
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
}) {
  const palette = usePalette()
  const [focused, setFocused] = useState(false)
  const [open, setOpen] = useState<Open>()
  const [modelTab, setModelTab] = useState<ModelTab>('model')
  const [modelQuery, setModelQuery] = useState('')
  const [sendAfterAccess, setSendAfterAccess] = useState(false)
  // iOS shows a system picker only once the sheet has gone.
  const pickAfterSheet = useRef<PickSource>(undefined)
  const agent = agents.find(item => item.client === choice?.client)
  const model = agent?.models.find(item => item.id === choice?.model)
  const effort = model?.thinkingLevels?.find(level => level.id === choice?.thinking)
  const access = AGENT_ACCESS.find(level => level.id === choice?.access)
  const attached = attachments?.items ?? []
  const dictation = useDictation(text, onText)
  const expanded = focused || !!text || isNew || attached.length > 0 || dictation.listening || !!dictation.problem
  // Uploads finish before the message goes; a failed one is retried or removed first.
  const canSend = !busy && !disabled && !!text.trim() && !!choice && !!agent && !attachments?.uploading && !attachments?.failed && !dictation.listening

  const send = () => {
    if (!canSend || !choice || !agent) return
    // No level chosen for this agent yet: ask, then send with the answer.
    if (!choice.access && agent.access.length) { setSendAfterAccess(true); setOpen('access'); return }
    onSend(choice)
  }
  const chooseAccess = (level: NonNullable<TurnChoice['access']>) => {
    onChange({ access: level })
    setOpen(undefined)
    if (sendAfterAccess && choice) { setSendAfterAccess(false); onSend({ ...choice, access: level }) }
  }

  // A command being typed at the start of the box: the agent's commands that match it.
  const typed = /^([/$])([\w:.-]*)$/.exec(text)
  const suggestions = typed && commands?.length
    ? matchCommands(typed[2], commands.filter(item => item.token.startsWith(typed[1])).map(item => ({ ...item, name: item.token.slice(1) }))).slice(0, 8)
    : []

  const descriptions = agent ? agentAccessDescriptions(agent.client) : undefined
  const recommended = agent ? recommendedAccess(agent) : undefined
  const fixed = agent ? fixedAccess(agent) : undefined
  // While the agent works, a written message goes into the turn (agents that take one; not with attachments) or waits for its end.
  const steers = !!onSteer && !!agent?.canSteer && !attached.length
  const later = <Round icon="later" label="Queue for when the agent finishes" filled={!steers} disabled={!canSend || !onQueue} onPress={() => { if (choice) onQueue?.(choice) }} />
  const action = !working
    ? <Round icon="send" label="Send" filled disabled={!canSend} onPress={send} />
    : !text.trim() && !attached.length
      ? <Round icon="stop" label="Stop the agent" filled disabled={!onStop || busy} onPress={() => onStop?.()} />
      : steers
        ? <>{later}<Round icon="send" label="Send now, while the agent works" filled disabled={!canSend} onPress={() => onSteer?.()} /></>
        : later
  const micButton = dictation.available && !working
    ? <Round icon={dictation.listening ? 'waveform' : 'mic'} active={dictation.listening} label={dictation.listening ? 'Stop dictation' : 'Dictate'} disabled={disabled} onPress={dictation.toggle} />
    : null
  // Ambio chat runs on the computer's own connection: no attachments from the phone, and no worktree of its own.
  const chat = agent?.client === CHAT_DELIVERY
  // A team runs each member as the person set it on the computer: no model to choose here, and its own worktrees.
  const team = !!agent?.team
  const attachButton = attachments && !chat ? <Round icon="attach" label="Attach photos or files" disabled={disabled} onPress={() => setOpen('attach')} /> : null
  const optionsButton = <Round icon={choice?.plan ? 'plan' : 'options'} active={choice?.plan} label={choice?.plan ? 'Message options, Plan first is on' : 'Message options'}
    onPress={() => setOpen('more')} />
  const modelOptions = [
    { id: '', label: 'Agent default', detail: 'Use the default model on your computer' },
    ...(agent?.models ?? []).map(option => ({ id: option.id, label: option.label, detail: undefined })),
  ]
  const tabs: { id: ModelTab; label: string }[] = [{ id: 'agent', label: 'Agent' }, ...(team ? [] : [{ id: 'model' as const, label: 'Model' }])]
  if (model?.thinkingLevels?.length) tabs.push({ id: 'effort', label: 'Effort' })
  const pane = tabs.some(tab => tab.id === modelTab) ? modelTab : team ? 'agent' : 'model'
  const searchable = modelOptions.length > 5
  const query = searchable ? modelQuery.trim().toLowerCase() : ''
  const visibleModels = modelOptions.filter(item => item.label.toLowerCase().includes(query) || item.id.toLowerCase().includes(query))
  const closeModel = () => { setOpen(undefined); setModelQuery('') }

  return (
    <View style={[styles.box, expanded ? styles.boxOpen : styles.boxClosed, { backgroundColor: palette.raised, borderColor: palette.line }]}>
      {suggestions.length > 0 && (
        <ScrollView style={styles.suggestions} keyboardShouldPersistTaps="always" accessibilityLabel="Agent commands">
          {suggestions.map(item => (
            <Pressable key={item.token} accessibilityRole="button" accessibilityLabel={`${item.token}, ${item.description}`}
              onPress={() => onText(`${item.token} `)}
              style={({ pressed }) => [styles.suggestion, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
              <Text numberOfLines={1} style={[styles.suggestionName, { color: palette.ink }]}>{item.token}{!!item.inputHint && <Text style={{ color: palette.muted, fontWeight: '400' }}>{` ${item.inputHint}`}</Text>}</Text>
              {!!item.description && <Text numberOfLines={2} style={[styles.suggestionDetail, { color: palette.muted }]}>{item.description}</Text>}
            </Pressable>
          ))}
        </ScrollView>
      )}
      {attached.length > 0 && <AttachmentStrip items={attached} onRemove={id => attachments!.remove(id)} onRetry={id => attachments!.retry(id)} />}
      {!!attachments?.notice && <Text accessibilityRole="alert" style={[styles.notice, { color: palette.warning }]}>{attachments.notice}</Text>}
      {!!dictation.problem && <Text accessibilityRole="alert" style={[styles.notice, { color: palette.warning }]}>{dictation.problem}</Text>}
      {dictation.listening && <Text accessibilityLiveRegion="polite" style={[styles.notice, { color: palette.accent }]}>Listening. Transcribed on this iPhone; tap the waveform to stop.</Text>}
      <View style={styles.row}>
        {!expanded && attachButton}
        {!expanded && optionsButton}
        <TextInput multiline placeholder={placeholder} placeholderTextColor={palette.faint} value={text} onChangeText={onText}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} editable={!disabled && !dictation.listening}
          onSelectionChange={event => dictation.select(event.nativeEvent.selection.start, event.nativeEvent.selection.end)}
          style={[styles.input, expanded ? styles.inputOpen : styles.inputClosed, { color: palette.ink }]} />
        {/* At rest the box is empty, so the mic stands where Send would. */}
        {!expanded && (micButton ?? action)}
      </View>
      {expanded && (
        <View style={styles.toolbar}>
          {attachButton}
          {optionsButton}
          {!!agent && (
            <Pill label={model?.label ?? agent.label} detail={effort?.label} icon={team ? 'team' : 'model'}
              accessibilityLabel={`Agent and model: ${agent.label}${model ? `, ${model.label}` : ''}${effort ? `, ${effort.label} effort` : ''}`}
              onPress={() => { setModelTab('model'); setOpen('model') }} />
          )}
          {!!agent?.access.length && (
            <Pill label={access?.label ?? 'Choose access'} warn={!access} accessibilityLabel={`What the agent may do: ${access?.label ?? 'not chosen yet'}`} onPress={() => setOpen('access')} />
          )}
          {!!fixed && (
            <Pill label={fixed.label} warn={fixed.warn} accessibilityLabel={`What the agent may do: ${fixed.label}, set by the agent`} onPress={() => setOpen('access')} />
          )}
          <View style={styles.spacer} />
          {micButton}
          {action}
        </View>
      )}

      <Sheet title="Agent and model" subtitle={[agent?.label, model?.label, effort?.label].filter(Boolean).join(' / ')}
        open={open === 'model'} onClose={closeModel}
        controls={<>
          <View style={[styles.tabs, { backgroundColor: palette.surface, borderColor: palette.line }]}>
            {tabs.map(tab => (
              <Pressable key={tab.id} accessibilityRole="tab" accessibilityState={{ selected: pane === tab.id }}
                onPress={() => setModelTab(tab.id)}
                style={[styles.tab, { backgroundColor: pane === tab.id ? palette.accentSoft : 'transparent' }]}>
                <Text style={[styles.tabText, { color: pane === tab.id ? palette.accent : palette.muted }]}>{tab.label}</Text>
              </Pressable>
            ))}
          </View>
          {pane === 'model' && searchable && <SheetSearch label="Search models" value={modelQuery} onChange={setModelQuery} />}
        </>}>
        {/* Teams first, as on the desktop: a lead and the agents it hands work to. */}
        {pane === 'agent' && [...agents.filter(item => item.team), ...agents.filter(item => !item.team)].map(item => {
          const selected = item.client === choice?.client
          const startsNew = !!lockedClient && item.client !== lockedClient
          const about = item.team ? `Led by ${item.team.lead}${item.team.roles.length ? `, with ${item.team.roles.join(', ')}` : ''}` : undefined
          return <SheetOption key={item.client} icon={item.team ? 'team' : 'model'} label={item.label} selected={selected}
            detail={[about, startsNew ? 'Starts a new conversation in this project' : undefined].filter(Boolean).join('. ') || undefined}
            onPress={() => {
              if (startsNew || item.team) closeModel()
              else { setModelQuery(''); setModelTab('model') }
              if (!selected) onAgent(item.client)
            }} />
        })}
        {pane === 'model' && visibleModels.map(option => (
          <SheetOption key={option.id || 'default'} label={option.label} detail={option.detail} selected={(choice?.model ?? '') === option.id}
            onPress={() => {
              const next = agent?.models.find(entry => entry.id === option.id)
              onChange({ model: option.id || undefined, thinking: next?.thinkingLevels?.some(level => level.id === choice?.thinking) ? choice?.thinking : next?.defaultThinking })
              if (next?.thinkingLevels?.length) setModelTab('effort')
              else closeModel()
            }} />
        ))}
        {pane === 'model' && !visibleModels.length && <NoPickerMatches />}
        {pane === 'effort' && model?.thinkingLevels?.map(level => (
          <SheetOption key={level.id} label={level.label} selected={choice?.thinking === level.id}
            onPress={() => { onChange({ thinking: level.id }); closeModel() }} />
        ))}
      </Sheet>

      <Sheet title={agent ? `What may ${agent.label} do without asking?` : 'Access'} note={fixed?.detail ?? accessNote} open={open === 'access'} onClose={() => { setOpen(undefined); setSendAfterAccess(false) }}>
        {(agent?.access ?? []).map(level => (
          <SheetOption key={level.id} label={level.label} badge={level.id === recommended ? 'Recommended' : undefined}
            detail={descriptions?.[level.id] ?? AGENT_ACCESS.find(item => item.id === level.id)?.hint} selected={choice?.access === level.id}
            onPress={() => chooseAccess(level.id)} />
        ))}
      </Sheet>

      <Sheet title="Attach to this message" open={open === 'attach'} onClose={() => setOpen(undefined)}
        onDismiss={() => { const source = pickAfterSheet.current; pickAfterSheet.current = undefined; if (source) void attachments?.pick(source) }}>
        {([['library', 'photo', 'Photo Library'], ['camera', 'camera', 'Take Photo'], ['files', 'document', 'Files']] as const).map(([source, icon, label]) => (
          <SheetOption key={source} icon={icon} label={label} onPress={() => {
            setOpen(undefined)
            if (Platform.OS === 'ios') pickAfterSheet.current = source
            else void attachments?.pick(source)
          }} />
        ))}
      </Sheet>

      <Sheet title="Choices for this message" open={open === 'more'} onClose={() => setOpen(undefined)}>
        <SheetOption icon="plan" label="Plan first" detail="The agent plans without changing anything, and you approve the plan." selected={!!choice?.plan}
          onPress={() => { onChange({ plan: !choice?.plan }); setOpen(undefined) }} />
        {isNew && !chat && !team && <SheetOption icon="folders" label="Own worktree" detail="The agent works in a copy of the project, apart from your checkout." selected={choice?.where === 'worktree'}
          onPress={() => { onChange({ where: choice?.where === 'worktree' ? 'here' : 'worktree' }); setOpen(undefined) }} />}
      </Sheet>
    </View>
  )
}

const styles = StyleSheet.create({
  box: { borderWidth: StyleSheet.hairlineWidth },
  boxClosed: { borderRadius: 999, padding: 6 },
  boxOpen: { borderRadius: 24, paddingHorizontal: 10, paddingTop: 10, paddingBottom: 8, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  input: { flex: 1, fontSize: 17 },
  inputClosed: { minHeight: 40, maxHeight: 40, paddingTop: 10, paddingBottom: 8, paddingHorizontal: 4 },
  inputOpen: { minHeight: 44, maxHeight: 180, paddingHorizontal: 6, paddingTop: 4, paddingBottom: 4 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  spacer: { flex: 1 },
  notice: { fontSize: 13, paddingHorizontal: 6 },
  suggestions: { maxHeight: 240 },
  suggestion: { paddingHorizontal: 8, paddingVertical: 8, borderRadius: 12, gap: 2 },
  suggestionName: { fontSize: 15, fontWeight: '600', fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) },
  suggestionDetail: { fontSize: 13 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 12, paddingHorizontal: 10, minHeight: 42, flexShrink: 1 },
  pillText: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  tabs: { flexDirection: 'row', gap: 3, marginHorizontal: 16, marginBottom: 12, padding: 4,
    borderRadius: 15, borderWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 40, borderRadius: 11 },
  tabText: { fontSize: 14, fontWeight: '600' },
})
