import { ScrollView, StyleSheet } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { CAPABILITY_LIMITS } from '@shared/remote/routes.ts'
import { ComputerScope, useConnection } from '../../remote/connection'
import { Group, Row } from '../../ui/List'
import { usePalette } from '../../ui/theme'

/** What this phone may do on the computer; changed on the computer. */
function Permissions() {
  const { paired } = useConnection()
  const palette = usePalette()
  if (!paired) return null
  const grants = paired.grants
  const limit = CAPABILITY_LIMITS.find(item => item.value === grants.ceiling)
  const may = [
    ['Follow conversations', true],
    ['Start and stop agents', grants.converse],
    ['Answer requests and questions', grants.approve],
    ['Commit, push and finish worktrees', grants.git],
  ] as const
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Group>
        {may.map(([label, allowed], index) => (
          <Row key={label} label={label} value={allowed ? 'Yes' : 'No'} tone={allowed ? palette.success : palette.muted} last={index === may.length - 1} />
        ))}
      </Group>
      <Group title="Agents it starts" footer="Change these on the computer, in Settings, Devices.">
        <Row label={limit?.label ?? grants.ceiling} detail={limit?.detail} last />
      </Group>
    </ScrollView>
  )
}

export default function MachinePermissions() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><Permissions /></ComputerScope>
}

const styles = StyleSheet.create({ content: { padding: 16, gap: 24, paddingBottom: 48 } })
