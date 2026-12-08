import { useEffect, useState } from 'react'
import { router, useLocalSearchParams } from 'expo-router'
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useConnection, useRequest } from '../remote/connection'
import { Composer, defaultChoice, type TurnChoice } from '../ui/Composer'
import { Picker } from '../ui/Picker'
import { type, usePalette } from '../ui/theme'

/** Starts a conversation in one of the projects this phone may use, with any agent and level it may choose. */
export default function NewConversation() {
  const params = useLocalSearchParams<{ workspaceId?: string }>()
  const { paired, status, agents, agentsProblem } = useConnection()
  const palette = usePalette()
  const { run, busy, error } = useRequest()
  const projects = paired?.grants.projects ?? []
  const [workspaceId, setWorkspaceId] = useState(projects.find(item => item.id === params.workspaceId)?.id ?? projects[0]?.id ?? '')
  const [choice, setChoice] = useState<TurnChoice>()
  const [text, setText] = useState('')
  const [picking, setPicking] = useState(false)
  // The agents arrive from the computer; choose for the first once they do.
  useEffect(() => { if (!choice && agents.length) setChoice(defaultChoice(agents[0])) }, [agents, choice])
  const project = projects.find(item => item.id === workspaceId)

  const send = async () => {
    if (!choice) return
    const { client, model, thinking, access, plan, where } = choice
    const result = await run<{ conversationId: string }>('send', {
      workspaceId, text: text.trim(), client, plan,
      ...(model ? { model } : {}), ...(thinking ? { thinking } : {}), ...(access ? { access } : {}), ...(where ? { where } : {}),
    })
    if (result) router.replace({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { workspaceId, conversationId: result.conversationId } })
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Pressable accessibilityRole="button" accessibilityLabel={`Project: ${project?.name ?? 'none'}`} disabled={projects.length < 2} onPress={() => setPicking(true)}
          style={[styles.project, { borderColor: palette.line, backgroundColor: palette.surface }]}>
          <Text style={[type.caption, { color: palette.muted }]}>Project</Text>
          <View style={styles.projectRow}>
            <Text style={[type.heading, { color: palette.ink, flex: 1 }]}>{project?.name ?? 'No project'}</Text>
            {projects.length > 1 && <Text style={{ color: palette.accent }}>Change</Text>}
          </View>
        </Pressable>
        {!agents.length && <Text style={[type.small, { color: agentsProblem ? palette.warning : palette.muted }]}>{agentsProblem ?? (status.kind === 'online' ? 'Asking your computer which agents this phone may start.' : 'Connect to your computer to start a conversation.')}</Text>}
        <Composer agents={agents} choice={choice} onChoice={setChoice} text={text} onText={setText} onSend={() => { void send() }}
          sendLabel="Start" busy={busy} disabled={status.kind !== 'online' || !workspaceId} placeholder="What should the agent do?" isNew autoFocus />
        {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
      </ScrollView>
      <Picker title="Project" open={picking} value={workspaceId} options={projects.map(item => ({ value: item.id, label: item.name }))} onChoose={setWorkspaceId} onClose={() => setPicking(false)} />
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: 16, gap: 14 },
  project: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 4 },
  projectRow: { flexDirection: 'row', alignItems: 'center' },
})
