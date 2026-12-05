import { useState } from 'react'
import { router } from 'expo-router'
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput } from 'react-native'
import type { TurnMode } from '@shared/remote/changes.ts'
import { useConnection, useRequest } from '../remote/connection'
import { Button } from '../ui/Button'
import { Segmented } from '../ui/Segmented'
import { MODES, accessWithin } from '../ui/choices'
import { usePalette } from '../ui/theme'

/** Starts a Claude Code conversation in one of the projects this phone may use. */
export default function NewConversation() {
  const { paired } = useConnection()
  const palette = usePalette()
  const { run, busy, error } = useRequest()
  const projects = paired?.grants.projects ?? []
  const levels = accessWithin(paired?.grants.ceiling ?? 'read-only')
  const [workspaceId, setWorkspaceId] = useState(projects[0]?.id ?? '')
  const [mode, setMode] = useState<TurnMode>('build')
  const [access, setAccess] = useState(levels.some(level => level.value === 'edits') ? 'edits' : levels[0]?.value ?? 'ask')
  const [text, setText] = useState('')

  const send = async () => {
    const result = await run<{ conversationId: string }>('send', { workspaceId, text: text.trim(), mode, client: 'claude-code', access })
    if (result) router.replace({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { workspaceId, conversationId: result.conversationId } })
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {projects.length > 1 && <>
          <Text style={[styles.label, { color: palette.muted }]}>Project</Text>
          <Segmented label="Project" value={workspaceId} options={projects.map(project => ({ value: project.id, label: project.name }))} onChange={setWorkspaceId} />
        </>}
        {projects.length === 1 && <Text style={{ color: palette.muted }}>In {projects[0].name}, with Claude Code</Text>}
        <TextInput multiline autoFocus placeholder="What should the agent do?" placeholderTextColor={palette.muted} value={text} onChangeText={setText}
          style={[styles.input, { color: palette.ink, borderColor: palette.line, backgroundColor: palette.surface }]} />
        <Text style={[styles.label, { color: palette.muted }]}>Kind of turn</Text>
        <Segmented label="Kind of turn" value={mode} options={MODES} onChange={setMode} />
        <Text style={[styles.label, { color: palette.muted }]}>What the agent may do</Text>
        <Segmented label="What the agent may do" value={access} options={levels} onChange={setAccess} />
        {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
        <Button label={busy ? 'Sending…' : 'Send'} disabled={busy || !text.trim() || !workspaceId} onPress={() => { void send() }} />
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: 20, gap: 12 },
  label: { fontSize: 13, fontWeight: '600', marginTop: 4 },
  input: { minHeight: 140, borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 16, textAlignVertical: 'top' },
})
