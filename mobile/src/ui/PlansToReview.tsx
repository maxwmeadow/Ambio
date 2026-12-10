import { router } from 'expo-router'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { parsePlans } from '@shared/remote/plans.ts'
import { useConnection, useRead } from '../remote/connection'
import { Icon } from './Icon'
import { type, usePalette } from './theme'

/**
 * Agents' plans on one computer that wait for the person, one row each; asked
 * again when `refresh` changes. Nothing when none wait (or the computer is
 * older and has no plans to offer).
 */
export function PlansToReview({ refresh, computer }: { refresh: string; computer?: string }) {
  const { paired, status } = useConnection()
  const palette = usePalette()
  const read = useRead<unknown>('plans.list', {}, refresh, status.kind === 'online')
  const plans = parsePlans(read.data)
  if (!paired || !plans.length) return null
  const names = new Map(paired.grants.projects.map(item => [item.id, item.name]))
  return (
    <View style={styles.list}>
      {plans.map(plan => (
        <Pressable key={`${plan.workspaceId}/${plan.sheetId}`} accessibilityRole="button"
          accessibilityLabel={`Plan to review: ${plan.name}, ${plan.pending} ${plan.pending === 1 ? 'change' : 'changes'}`}
          onPress={() => router.push({ pathname: '/plan/[workspaceId]/[sheetId]', params: { host: paired.host.id, workspaceId: plan.workspaceId, sheetId: plan.sheetId } })}
          style={({ pressed }) => [styles.row, { backgroundColor: pressed ? palette.accentSoft : palette.warningSurface, borderColor: palette.line }]}>
          <Icon name="plan" color={palette.warning} size={20} />
          <View style={styles.body}>
            <Text numberOfLines={1} style={[type.heading, { color: palette.ink }]}>{plan.name}</Text>
            <Text numberOfLines={1} style={[type.small, { color: palette.muted }]}>
              {[`${plan.pending} ${plan.pending === 1 ? 'change' : 'changes'} to review`, names.get(plan.workspaceId), computer].filter(Boolean).join(', ')}
            </Text>
          </View>
          <Icon name="next" color={palette.muted} size={14} />
        </Pressable>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  list: { gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 13 },
  body: { flex: 1, gap: 2 },
})
