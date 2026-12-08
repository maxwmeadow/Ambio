import { useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { AGENT_ACCESS, agentAccessDescriptions } from '@shared/agentDelivery.ts'
import type { AgentRouteView } from '@shared/remote/routes.ts'
import { recommendedAccess, type TurnChoice } from '@shared/remote/turnChoice.ts'
import { Sheet, SheetOption, SheetSection } from './Picker'
import { usePalette } from './theme'

type Open = 'model' | 'access' | 'more' | undefined

function Pill({ label, detail, warn, onPress, accessibilityLabel }: { label: string; detail?: string; warn?: boolean; onPress: () => void; accessibilityLabel: string }) {
  const palette = usePalette()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} hitSlop={6}
      style={({ pressed }) => [styles.pill, { backgroundColor: pressed ? palette.accentSoft : warn ? palette.warningSurface : palette.surface }]}>
      <Text numberOfLines={1} style={{ color: warn ? palette.warning : palette.ink, fontSize: 15, fontWeight: '600' }}>
        {label}{!!detail && <Text style={{ color: palette.muted, fontWeight: '400' }}>{` ${detail}`}</Text>}
      </Text>
    </Pressable>
  )
}

function Round({ glyph, label, filled, disabled, onPress }: { glyph: 'plus' | 'send' | 'stop'; label: string; filled?: boolean; disabled?: boolean; onPress: () => void }) {
  const palette = usePalette()
  const ink = filled ? palette.background : palette.ink
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} hitSlop={6}
      style={({ pressed }) => [styles.round, { backgroundColor: filled ? (disabled ? palette.line : palette.ink) : pressed ? palette.accentSoft : palette.surface }]}>
      {glyph === 'stop'
        ? <View style={[styles.stop, { backgroundColor: ink }]} />
        : <Text style={[styles.glyph, { color: ink, fontWeight: glyph === 'send' ? '700' : '300' }]}>{glyph === 'send' ? '↑' : '+'}</Text>}
    </Pressable>
  )
}

/**
 * The message box, as chat apps have it: a pill at rest that grows into a
 * box with the turn's choices inside it. The model pill switches agent and
 * model, the access pill says how much the agent may do (and asks the first
 * time, never preselected), + holds Plan first and a worktree of its own.
 * The screen remembers each choice on the computer, so the desktop starts
 * from it too.
 */
export function Composer({
  agents, choice, onChange, onAgent, lockedClient, text, onText, onSend, working, onStop, busy, disabled, placeholder, isNew, accessNote, autoFocus,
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
  busy: boolean
  disabled?: boolean
  placeholder: string
  isNew: boolean
  accessNote?: string
  autoFocus?: boolean
}) {
  const palette = usePalette()
  const [focused, setFocused] = useState(!!autoFocus)
  const [open, setOpen] = useState<Open>()
  const [sendAfterAccess, setSendAfterAccess] = useState(false)
  const agent = agents.find(item => item.client === choice?.client)
  const model = agent?.models.find(item => item.id === choice?.model)
  const effort = model?.thinkingLevels?.find(level => level.id === choice?.thinking)
  const access = AGENT_ACCESS.find(level => level.id === choice?.access)
  const expanded = focused || !!text || isNew
  const canSend = !busy && !disabled && !!text.trim() && !!choice && !!agent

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

  const descriptions = agent ? agentAccessDescriptions(agent.client) : undefined
  const recommended = agent ? recommendedAccess(agent) : undefined
  const action = working
    ? <Round glyph="stop" label="Stop the agent" filled disabled={!onStop || busy} onPress={() => onStop?.()} />
    : <Round glyph="send" label="Send" filled disabled={!canSend} onPress={send} />
  const modelOptions = [
    { id: '', label: 'Default', detail: agent?.models.length ? 'The model the agent uses on its own' : undefined },
    ...(agent?.models ?? []).map(option => ({ id: option.id, label: option.label, detail: undefined })),
  ]

  return (
    <View style={[styles.box, expanded ? styles.boxOpen : styles.boxClosed, { backgroundColor: palette.raised, borderColor: palette.line }]}>
      <View style={styles.row}>
        {!expanded && <Round glyph="plus" label="More choices" onPress={() => setOpen('more')} />}
        <TextInput multiline autoFocus={autoFocus} placeholder={placeholder} placeholderTextColor={palette.faint} value={text} onChangeText={onText}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} editable={!disabled}
          style={[styles.input, expanded ? styles.inputOpen : styles.inputClosed, { color: palette.ink }]} />
        {!expanded && action}
      </View>
      {expanded && (
        <View style={styles.toolbar}>
          <Round glyph="plus" label="More choices" onPress={() => setOpen('more')} />
          {!!agent && (
            <Pill label={model?.label ?? agent.label} detail={effort?.label}
              accessibilityLabel={`Agent and model: ${agent.label}${model ? `, ${model.label}` : ''}${effort ? `, ${effort.label} effort` : ''}`} onPress={() => setOpen('model')} />
          )}
          {!!agent?.access.length && (
            <Pill label={access?.label ?? 'Choose access'} warn={!access} accessibilityLabel={`What the agent may do: ${access?.label ?? 'not chosen yet'}`} onPress={() => setOpen('access')} />
          )}
          {choice?.plan && <Pill label="Plan" accessibilityLabel="Plan first is on; tap to turn it off" onPress={() => onChange({ plan: false })} />}
          <View style={styles.spacer} />
          {action}
        </View>
      )}

      <Sheet title="Agent and model" open={open === 'model'} onClose={() => setOpen(undefined)}>
        {agents.map(item => {
          const elsewhere = !!lockedClient && item.client !== lockedClient
          if (item.client !== choice?.client) {
            return (
              <View key={item.client}>
                <SheetSection label={item.label} detail={elsewhere ? 'Starts a new conversation in this project' : undefined} />
                <SheetOption label={`Use ${item.label}`} onPress={() => { setOpen(undefined); onAgent(item.client) }} />
              </View>
            )
          }
          return (
            <View key={item.client}>
              <SheetSection label={item.label} />
              {modelOptions.map(option => (
                <SheetOption key={option.id || 'default'} label={option.label} detail={option.detail} selected={(choice?.model ?? '') === option.id}
                  onPress={() => {
                    const next = item.models.find(entry => entry.id === option.id)
                    onChange({ model: option.id || undefined, thinking: next?.thinkingLevels?.some(level => level.id === choice?.thinking) ? choice?.thinking : next?.defaultThinking })
                    if (!next?.thinkingLevels?.length) setOpen(undefined)
                  }} />
              ))}
              {!!model?.thinkingLevels?.length && <>
                <SheetSection label="Effort" />
                {model.thinkingLevels.map(level => (
                  <SheetOption key={level.id} label={level.label} selected={choice?.thinking === level.id} onPress={() => { onChange({ thinking: level.id }); setOpen(undefined) }} />
                ))}
              </>}
            </View>
          )
        })}
      </Sheet>

      <Sheet title={agent ? `What may ${agent.label} do without asking?` : 'Access'} note={accessNote} open={open === 'access'} onClose={() => { setOpen(undefined); setSendAfterAccess(false) }}>
        {(agent?.access ?? []).map(level => (
          <SheetOption key={level.id} label={level.label} badge={level.id === recommended ? 'Recommended' : undefined}
            detail={descriptions?.[level.id] ?? AGENT_ACCESS.find(item => item.id === level.id)?.hint} selected={choice?.access === level.id}
            onPress={() => chooseAccess(level.id)} />
        ))}
      </Sheet>

      <Sheet title="Choices for this message" open={open === 'more'} onClose={() => setOpen(undefined)}>
        <SheetOption label="Plan first" detail="The agent plans without changing anything, and you approve the plan." selected={!!choice?.plan}
          onPress={() => { onChange({ plan: !choice?.plan }); setOpen(undefined) }} />
        {isNew && <SheetOption label="Own worktree" detail="The agent works in a copy of the project, apart from your checkout." selected={choice?.where === 'worktree'}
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
  pill: { borderRadius: 999, paddingHorizontal: 12, height: 36, justifyContent: 'center', flexShrink: 1 },
  round: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  glyph: { fontSize: 22, lineHeight: 26 },
  stop: { width: 13, height: 13, borderRadius: 3 },
})
