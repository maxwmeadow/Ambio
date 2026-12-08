import { useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import type { AgentAccess } from '@shared/agentDelivery.ts'
import { AGENT_ACCESS } from '@shared/agentDelivery.ts'
import type { AgentRouteView } from '@shared/remote/routes.ts'
import { Picker, type PickerOption } from './Picker'
import { usePalette } from './theme'

/** What a turn is sent with, as the desktop's composer chooses it. */
export interface TurnChoice {
  client: string
  model?: string
  thinking?: string
  access?: AgentAccess
  plan: boolean
  /** A new conversation only: in the project's folder or its own worktree. */
  where?: 'here' | 'worktree'
}

/** The first choice for an agent: its default model, Allow edits when the device may, no plan. */
export function defaultChoice(agent: AgentRouteView | undefined, previous?: Partial<TurnChoice>): TurnChoice | undefined {
  if (!agent) return undefined
  const access = agent.access.some(level => level.id === previous?.access) ? previous!.access
    : agent.access.find(level => level.id === 'edits')?.id ?? agent.access[0]?.id
  const model = agent.models.find(item => item.id === previous?.model)
  const thinking = model?.thinkingLevels?.some(level => level.id === previous?.thinking) ? previous!.thinking : model?.defaultThinking
  return { client: agent.client, ...(model ? { model: model.id } : {}), ...(thinking ? { thinking } : {}), ...(access ? { access } : {}), plan: false }
}

type Sheet = 'agent' | 'model' | 'thinking' | 'access' | undefined

function Chip({ label, active, onPress, accessibilityLabel }: { label: string; active?: boolean; onPress: () => void; accessibilityLabel: string }) {
  const palette = usePalette()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ selected: !!active }} onPress={onPress}
      style={({ pressed }) => [styles.chip, {
        backgroundColor: active ? palette.accent : pressed ? palette.accentSoft : palette.surface,
        borderColor: active ? palette.accent : palette.line,
      }]}>
      <Text style={{ color: active ? palette.onAccent : palette.ink, fontSize: 14, fontWeight: active ? '600' : '400' }}>{label}</Text>
    </Pressable>
  )
}

/**
 * The message box with the turn's choices under it: agent, model, effort,
 * access, Plan first and, for a new conversation, its own worktree. Only
 * what the host says this device may choose is offered.
 */
export function Composer({ agents, choice, onChoice, text, onText, onSend, sendLabel, busy, disabled, placeholder, isNew, autoFocus }: {
  agents: AgentRouteView[]
  choice: TurnChoice | undefined
  onChoice: (choice: TurnChoice) => void
  text: string
  onText: (text: string) => void
  onSend: () => void
  sendLabel: string
  busy: boolean
  disabled?: boolean
  placeholder: string
  isNew: boolean
  autoFocus?: boolean
}) {
  const palette = usePalette()
  const [sheet, setSheet] = useState<Sheet>()
  const agent = agents.find(item => item.client === choice?.client)
  const model = agent?.models.find(item => item.id === choice?.model)
  const levels = model?.thinkingLevels ?? []
  const access = AGENT_ACCESS.find(level => level.id === choice?.access)
  const set = (patch: Partial<TurnChoice>) => choice && onChoice({ ...choice, ...patch })
  const canSend = !busy && !disabled && !!text.trim() && !!choice

  const sheets: Record<Exclude<Sheet, undefined>, { title: string; value?: string; options: PickerOption<string>[]; choose: (value: string) => void }> = {
    agent: {
      title: 'Agent', value: choice?.client, options: agents.map(item => ({ value: item.client, label: item.label })),
      choose: value => { const next = defaultChoice(agents.find(item => item.client === value), choice); if (next) onChoice({ ...next, plan: choice?.plan ?? false, ...(choice?.where ? { where: choice.where } : {}) }) },
    },
    model: {
      title: 'Model', value: choice?.model ?? '', options: [{ value: '', label: 'Default', detail: 'The model the agent uses on its own' }, ...(agent?.models ?? []).map(item => ({ value: item.id, label: item.label }))],
      choose: value => {
        const next = agent?.models.find(item => item.id === value)
        const thinking = next?.thinkingLevels?.some(level => level.id === choice?.thinking) ? choice?.thinking : next?.defaultThinking
        set({ model: value || undefined, thinking })
      },
    },
    thinking: {
      title: 'Effort', value: choice?.thinking ?? '', options: [{ value: '', label: 'Default' }, ...levels.map(level => ({ value: level.id, label: level.label }))],
      choose: value => set({ thinking: value || undefined }),
    },
    access: {
      title: 'What the agent may do', value: choice?.access,
      options: (agent?.access ?? []).map(level => ({ value: level.id, label: level.label, detail: AGENT_ACCESS.find(item => item.id === level.id)?.hint })),
      choose: value => set({ access: value as AgentAccess }),
    },
  }
  const open = sheet ? sheets[sheet] : undefined

  return (
    <View style={styles.composer}>
      <View style={[styles.box, { borderColor: palette.line, backgroundColor: palette.surface }]}>
        <TextInput multiline autoFocus={autoFocus} placeholder={placeholder} placeholderTextColor={palette.faint} value={text} onChangeText={onText}
          editable={!disabled} style={[styles.input, { color: palette.ink }]} />
        <Pressable accessibilityRole="button" accessibilityLabel={sendLabel} accessibilityState={{ disabled: !canSend }} disabled={!canSend} onPress={onSend}
          style={[styles.send, { backgroundColor: canSend ? palette.accent : palette.line }]}>
          <Text style={{ color: palette.onAccent, fontSize: 18, fontWeight: '700' }}>{busy ? '…' : '↑'}</Text>
        </Pressable>
      </View>
      {!!choice && (
        <View style={styles.chips}>
          {agents.length > 1 && <Chip label={agent?.label ?? 'Agent'} accessibilityLabel={`Agent: ${agent?.label ?? ''}`} onPress={() => setSheet('agent')} />}
          {!!agent?.models.length && <Chip label={model?.label ?? 'Default model'} accessibilityLabel={`Model: ${model?.label ?? 'Default'}`} onPress={() => setSheet('model')} />}
          {levels.length > 0 && <Chip label={`${levels.find(level => level.id === choice.thinking)?.label ?? 'Default'} effort`} accessibilityLabel="Effort" onPress={() => setSheet('thinking')} />}
          {!!access && <Chip label={access.label} accessibilityLabel={`What the agent may do: ${access.label}`} onPress={() => setSheet('access')} />}
          <Chip label="Plan first" active={choice.plan} accessibilityLabel="Plan first: the agent plans without changing anything" onPress={() => set({ plan: !choice.plan })} />
          {isNew && <Chip label="Own worktree" active={choice.where === 'worktree'} accessibilityLabel="Start in its own worktree" onPress={() => set({ where: choice.where === 'worktree' ? 'here' : 'worktree' })} />}
        </View>
      )}
      {open && <Picker title={open.title} open value={open.value} options={open.options} onChoose={open.choose} onClose={() => setSheet(undefined)} />}
    </View>
  )
}

const styles = StyleSheet.create({
  composer: { gap: 10 },
  box: { flexDirection: 'row', alignItems: 'flex-end', borderWidth: 1, borderRadius: 16, paddingLeft: 14, paddingRight: 6, paddingVertical: 6, gap: 8 },
  input: { flex: 1, minHeight: 36, maxHeight: 160, fontSize: 16, paddingTop: 8, paddingBottom: 8 },
  send: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
})
