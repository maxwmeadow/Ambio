import { useState } from 'react'
import { Stack, useLocalSearchParams } from 'expo-router'
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import { parsePlanView, type PlanItem, type PlanView } from '@shared/remote/plans.ts'
import { ComputerScope, useConnection, useRead, useRequest } from '../../../remote/connection'
import { tap } from '../../../ui/feedback'
import { Button } from '../../../ui/Button'
import { ConnectionBanner } from '../../../ui/ConnectionBanner'
import { ReasonSheet } from '../../../ui/ReasonSheet'
import { type, usePalette } from '../../../ui/theme'

const KIND_WORDS: Record<PlanItem['kind'], string> = { addition: 'New', move: 'Move', rename: 'Rename', relationship: 'Relationship' }

/**
 * An agent's plan, waiting for the person: each change it proposes, to approve
 * so the agent builds it, or to send back with what should change. The same
 * decisions as the desktop's review; it shows them at once.
 */
function PlanScreen() {
  const { workspaceId, sheetId } = useLocalSearchParams<{ workspaceId: string; sheetId: string }>()
  const { paired, status, reach } = useConnection()
  const palette = usePalette()
  const read = useRead<unknown>('plan.open', { workspaceId, sheetId }, `${workspaceId}:${sheetId}`)
  const [decided, setDecided] = useState<PlanView | null>(null)
  const { run, busy, error } = useRequest()
  const [asking, setAsking] = useState<PlanItem[] | null>(null)
  const plan = decided ?? (read.data === undefined ? undefined : parsePlanView(read.data))
  const online = status.kind === 'online'
  const canDecide = !!paired?.grants.approve && online
  const project = paired?.grants.projects.find(item => item.id === workspaceId)?.name

  const decide = async (items: PlanItem[], decision: 'approved' | 'rejected', reason?: string) => {
    if (!plan) return
    tap()
    const result = await run<unknown>('plan.decide', { workspaceId, sheetId, revision: plan.revision, keys: items.map(item => item.key), decision, ...(reason ? { reason } : {}) })
    setAsking(null)
    if (result) setDecided(parsePlanView(result))
    // Refused (it changed meanwhile, say): show it as it is now.
    else { setDecided(null); read.reload() }
  }
  const requestChanges = (items: PlanItem[]) => (items.some(item => item.asksWhy) ? setAsking(items) : void decide(items, 'rejected'))

  return (
    <>
      <Stack.Screen options={{ title: plan?.name ?? 'Plan' }} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={read.loading && !!plan} onRefresh={() => { setDecided(null); read.reload() }} />}>
        <ConnectionBanner reach={reach} stale={false} />
        {plan === undefined ? (read.error ? <Text style={{ color: palette.danger }}>{read.error}</Text> : <ActivityIndicator />)
          : plan === null ? <Text style={[type.body, { color: palette.muted }]}>This computer cannot show this plan. Update Ambio on it.</Text>
          : <>
            <View style={styles.hero}>
              {!!project && <Text style={[type.small, { color: palette.muted }]}>{project}</Text>}
              {!!plan.purpose && <Text style={[type.body, { color: palette.ink }]}>{plan.purpose}</Text>}
            </View>
            {!plan.items.length ? <Text style={[type.body, { color: palette.muted }]}>Nothing in this plan waits for you.</Text> : <>
              {plan.items.map(item => (
                <View key={item.key} style={[styles.item, { backgroundColor: palette.surface, borderColor: palette.line }]}>
                  <Text style={[type.caption, { color: palette.muted }]}>{KIND_WORDS[item.kind]}</Text>
                  <Text style={[type.heading, { color: palette.ink }]}>{item.title}</Text>
                  {!!item.detail && <Text style={[type.small, { color: palette.muted }]}>{item.detail}</Text>}
                  {!!item.note && <Text style={[type.small, { color: palette.ink }]}>{item.note}</Text>}
                  {canDecide && (
                    <View style={styles.actions}>
                      <Button label="Approve" kind="secondary" disabled={busy} accessibilityLabel={`Approve: ${item.title}`} onPress={() => { void decide([item], 'approved') }} />
                      <Button label={item.asksWhy ? 'Request changes' : 'Reject'} kind="secondary" disabled={busy}
                        accessibilityLabel={`${item.asksWhy ? 'Request changes' : 'Reject'}: ${item.title}`} onPress={() => requestChanges([item])} />
                    </View>
                  )}
                </View>
              ))}
              {canDecide && plan.items.length > 1 && (
                <View style={styles.all}>
                  <Button label={`Approve all ${plan.items.length}`} disabled={busy} onPress={() => { void decide(plan.items, 'approved') }} />
                  <Button label="Request changes to all" kind="secondary" disabled={busy} onPress={() => requestChanges(plan.items)} />
                </View>
              )}
              {!paired?.grants.approve && <Text style={[type.small, { color: palette.muted }]}>This phone may read plans but not decide them. Allow it on the computer, in Settings, Devices.</Text>}
            </>}
          </>}
        {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
      </ScrollView>
      <ReasonSheet open={!!asking} count={asking?.length ?? 0} busy={busy} onClose={() => setAsking(null)}
        onSend={reason => { if (asking) void decide(asking, 'rejected', reason) }} />
    </>
  )
}

/** On the computer the route names (`host`), else the one used last. */
export default function Plan() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><PlanScreen /></ComputerScope>
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: 48 },
  hero: { gap: 4, marginBottom: 4 },
  item: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 4 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 8 },
  all: { gap: 8, marginTop: 8 },
})
