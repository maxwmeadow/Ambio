import { ScrollView, StyleSheet } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { ComputerScope, useConnection } from '../../remote/connection'
import { Group, Row } from '../../ui/List'

/** The projects on the computer this phone may use. */
function Projects() {
  const { paired } = useConnection()
  if (!paired) return null
  const { projects } = paired.grants
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Group footer={projects.length ? 'Choose which projects this phone sees on the computer, in Settings, Devices.' : undefined}>
        {projects.length
          ? projects.map((project, index) => <Row key={project.id} label={project.name} last={index === projects.length - 1} />)
          : <Row label="No projects" detail="Choose some on the computer, in Settings, Devices." last />}
      </Group>
    </ScrollView>
  )
}

export default function MachineProjects() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><Projects /></ComputerScope>
}

const styles = StyleSheet.create({ content: { padding: 16, paddingBottom: 48 } })
