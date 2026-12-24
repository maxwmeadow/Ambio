import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { AddedProject } from '@shared/remote/projects.ts'
import { useFeeds } from '../remote/connection'
import { useAddProject } from './AddProject'
import { tick } from './feedback'
import { Icon } from './Icon'
import { NoPickerMatches, SheetRow, Sheet, SheetSearch, type PickerOption } from './Picker'
import { type, usePalette } from './theme'

type Props = {
  open: boolean
  value: string
  options: PickerOption<string>[]
  includeAll?: boolean
  waitingElsewhere?: boolean
  /** The computer a new project starts on, unless another is chosen. */
  host?: string
  onChoose: (value: string) => void
  onAdded: (hostId: string, project: AddedProject) => void
  onClose: () => void
}

export function ProjectPicker(props: Props) {
  return props.open ? <ProjectList {...props} /> : null
}

function ProjectList({ value, options, includeAll, waitingElsewhere, host, onChoose, onAdded, onClose }: Props) {
  const palette = usePalette()
  const [query, setQuery] = useState('')
  const [browse, setBrowse] = useState(false)
  const feeds = useFeeds()
  const adding = useAddProject({ host, onAdded: (hostId, project) => { onClose(); onAdded(hostId, project) } })
  const latest = new Map<string, number>()
  for (const { hostId, view } of feeds) {
    for (const item of view.conversations) {
      const key = `${hostId}/${item.workspaceId}`
      latest.set(key, Math.max(latest.get(key) ?? 0, item.updatedAt))
    }
  }
  const search = query.trim().toLocaleLowerCase()
  const matches = options.filter(item => [item.label, item.detail].some(text => text?.toLocaleLowerCase().includes(search)))
    .sort((a, b) => a.label.localeCompare(b.label))
  const recent = options.filter(item => latest.has(item.value) || item.value === value)
    .sort((a, b) => Number(b.value === value) - Number(a.value === value) ||
      (latest.get(b.value) ?? 0) - (latest.get(a.value) ?? 0)).slice(0, 4)
  const compact = !search && !browse && recent.length > 0 && options.length > recent.length
  const rows = compact ? recent : matches
  const row = (item: PickerOption<string>) => {
    const selected = item.value === value
    return <SheetRow key={item.value} accessibilityRole="radio" accessibilityState={{ selected }}
      onPress={() => { if (!selected) tick(); onChoose(item.value); onClose() }}
      style={styles.row}>
      {!item.value && <Icon name="folders" color={palette.accent} />}
      <View style={styles.text}>
        <Text numberOfLines={2} style={[type.heading, { color: selected ? palette.accent : palette.ink }]}>{item.label}</Text>
        {!!item.detail && <Text style={[type.small, { color: palette.muted }]}>{item.detail}</Text>}
      </View>
      {selected && <Icon name="check" color={palette.accent} size={17} />}
    </SheetRow>
  }
  if (adding.active) {
    return <Sheet open title={adding.title} fixedHeight={616} controls={adding.controls} footer={adding.footer} listKey={adding.listKey} onClose={onClose}>{adding.body}</Sheet>
  }
  return (
    <Sheet open title={includeAll ? 'Projects' : 'Choose a project'} onClose={onClose}
      listKey={search ? 'matches' : compact ? 'recent' : 'directory'}
      controls={options.length > 4 ? <SheetSearch label="Search projects" value={query} onChange={setQuery} /> : undefined}>
      {includeAll && !search && row({ value: '', label: 'All projects', detail: waitingElsewhere ? 'Requests waiting in other projects' : undefined })}
      {adding.canAdd && !search && <SheetRow accessibilityRole="button" onPress={() => { tick(); adding.open() }} style={styles.row}>
        <Icon name="plus" color={palette.accent} />
        <Text style={[type.heading, styles.text, { color: palette.accent }]}>Add project</Text>
      </SheetRow>}
      {!search && !!rows.length && <Text accessibilityRole="header" style={[type.caption, styles.group, { color: palette.muted }]}>
        {compact ? 'Recent projects' : 'Projects A–Z'}
      </Text>}
      {rows.map(row)}
      {!rows.length && !!search && <NoPickerMatches />}
      {compact && <Pressable accessibilityRole="button" onPress={() => setBrowse(true)}
        style={[styles.row, styles.browse, { borderColor: palette.line }]}>
        <Text style={[type.heading, styles.text, { color: palette.accent }]}>Browse all projects</Text>
        <Icon name="next" color={palette.accent} size={14} />
      </Pressable>}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  group: { marginTop: 15, marginBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 49, gap: 10, paddingVertical: 8 },
  text: { flex: 1, gap: 2 },
  browse: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 8 },
})
