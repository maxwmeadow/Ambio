/**
 * A sheet as an agent reads it: only what the sheet changes, each with its
 * approval, plus the names of what it shows for context. A sheet cloned from
 * the Floor with three edits reads as three lines, not the whole map again
 * (DECISIONS 2026-11-19). Coordinates, live layout and the full comparison
 * stay out; edit_sheet compare has the comparison.
 */

export interface SheetRecord {
  sheet: { name: string; purpose?: string | null; revision: number; resolvedAt?: number | null }
  elements?: Array<{ id?: string; systemId?: string | null; fileId?: string | null; infraId?: string | null; label: string; parentSystemId?: string | null; approvalStatus?: string; proposedName?: string; renameStatus?: string }>
  planned?: Array<{ id: string; kind: string; name: string; declaredPath?: string; members?: unknown; status?: string; approvalStatus?: string; notes?: string; parentSystemId?: string | null }>
  plannedEdges?: Array<{ id?: string; kind: string; srcPlanned?: string | null; srcLive?: string | null; dstPlanned?: string | null; dstLive?: string | null; note?: string; approvalStatus?: string }>
  removals?: Array<{ nodeId: string; nodeType: string; label: string; done?: boolean }>
  annotations?: Array<{ id: string; body: string; author?: string }>
}

export interface SheetDifferences { equivalent?: boolean; differences?: Array<{ kind: string; name: string; detail: string }> }

const CONTEXT_NAMES = 30
const DIFFERENCES = 10

const approval = (status?: string) => status === 'approved' ? 'approved' : status === 'rejected' ? 'rejected' : 'waiting for approval'
const oneLine = (text: string, max = 400) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

/** `nameOf` names a live system by its map path, a file by its path, infrastructure by name. */
export function sheetChanges(record: SheetRecord, nameOf: (id: string) => string, comparison?: SheetDifferences): string {
  const { sheet } = record
  const planned = (record.planned ?? []).filter(node => node.status !== 'flattened')
  const plannedName = new Map(planned.map(node => [node.id, node.name]))
  const ref = (id?: string | null) => {
    if (!id) return 'the top level'
    const raw = id.replace(/^planned:/, '')
    return plannedName.has(raw) ? `planned ${plannedName.get(raw)}` : nameOf(id)
  }
  const lines = [`Sheet "${sheet.name}", revision ${sheet.revision}${sheet.purpose ? `: ${oneLine(sheet.purpose)}` : ''}`]
  if (sheet.resolvedAt) lines.push('Resolved: the code matched it when it was closed.')

  if (planned.length) {
    lines.push('Planned:')
    for (const node of planned) {
      const where = [`in ${ref(node.parentSystemId)}`, node.declaredPath ? `at ${node.declaredPath}` : ''].filter(Boolean).join(', ')
      const built = node.status === 'realized' ? 'built' : 'not built yet'
      lines.push(`  ${node.kind} "${node.name}" ${where}; ${approval(node.approvalStatus)}, ${built}`)
      if (node.notes) lines.push(`    intent: ${oneLine(node.notes)}`)
      const members = Array.isArray(node.members) ? node.members as Array<{ signature?: string; intent?: string; realized?: boolean }> : []
      for (const member of members) lines.push(`    [${member.realized ? 'x' : ' '}] ${member.signature ?? ''}${member.intent ? ` - ${oneLine(member.intent, 160)}` : ''}`)
    }
  }

  const elements = record.elements ?? []
  const live = (element: NonNullable<SheetRecord['elements']>[number]) => element.systemId ?? element.fileId ?? element.infraId ?? ''
  const moves = elements.filter(element => element.approvalStatus)
  if (moves.length) {
    lines.push('Moves:')
    for (const element of moves) lines.push(`  ${nameOf(live(element)) || element.label} into ${ref(element.parentSystemId)}; ${approval(element.approvalStatus)}`)
  }
  const renames = elements.filter(element => element.proposedName && element.renameStatus)
  if (renames.length) {
    lines.push('Renames:')
    for (const element of renames) lines.push(`  ${nameOf(live(element)) || element.label} to "${element.proposedName}"; ${approval(element.renameStatus)}`)
  }
  const removals = record.removals ?? []
  if (removals.length) {
    lines.push('Removals:')
    for (const removal of removals) lines.push(`  ${removal.nodeType} ${nameOf(removal.nodeId) || removal.label}; ${removal.done ? 'done' : 'not done yet'}`)
  }
  const edges = record.plannedEdges ?? []
  if (edges.length) {
    lines.push('Connections:')
    for (const edge of edges) {
      const from = edge.srcPlanned ? ref(`planned:${edge.srcPlanned}`) : ref(edge.srcLive)
      const to = edge.dstPlanned ? ref(`planned:${edge.dstPlanned}`) : ref(edge.dstLive)
      const verb = edge.kind === 'DEPENDS_ON' ? 'uses' : edge.kind.toLowerCase().replace(/_/g, ' ')
      lines.push(`  ${from} ${verb} ${to}${edge.note ? `: ${oneLine(edge.note, 200)}` : ''}; ${approval(edge.approvalStatus)}`)
    }
  }
  const notes = record.annotations ?? []
  if (notes.length) {
    lines.push('Notes (noteId: body):')
    for (const note of notes) lines.push(`  ${note.id}${note.author ? ` (${note.author})` : ''}: ${oneLine(note.body, 1200)}`)
  }

  // Everything else is on the sheet only to show where the change sits.
  const changed = new Set([...moves, ...renames].map(live))
  const context = elements.filter(element => !changed.has(live(element))).map(element => nameOf(live(element)) || element.label)
  if (context.length) lines.push(`Shown for context: ${context.slice(0, CONTEXT_NAMES).join('; ')}${context.length > CONTEXT_NAMES ? `; +${context.length - CONTEXT_NAMES} more` : ''}`)

  if (!planned.length && !moves.length && !renames.length && !removals.length && !edges.length) lines.push('The sheet changes nothing yet.')
  const open = comparison?.differences ?? []
  if (comparison && !open.length) lines.push('The code matches what is approved.')
  if (open.length) {
    lines.push(`Code differs from the sheet in ${open.length} place${open.length === 1 ? '' : 's'}${open.length > DIFFERENCES ? ` (first ${DIFFERENCES}; edit_sheet compare has all)` : ''}:`)
    for (const difference of open.slice(0, DIFFERENCES)) lines.push(`  ${difference.name}: ${oneLine(difference.detail, 200)}`)
  }
  const waiting = pendingChanges(record, nameOf).length
  lines.push(waiting ? `Build only what is approved. ${waiting} still wait${waiting === 1 ? 's' : ''}; if the person already said yes in the conversation, record it with edit_sheet approve.` : 'Build only what is approved.')
  return lines.join('\n')
}

export interface PendingChange { kind: 'addition' | 'move' | 'rename' | 'relationship'; id: string; name: string }

/**
 * What still waits on a sheet, as the review endpoint names it. `members`
 * keeps to those the person named, with the connections between approved ends.
 */
export function pendingChanges(record: SheetRecord, nameOf: (id: string) => string, members?: readonly string[]): PendingChange[] {
  const planned = record.planned ?? [], elements = record.elements ?? []
  const waits = (status?: string) => status === 'pending'
  const nodeName = (element: (typeof elements)[number]) => nameOf(element.systemId ?? element.fileId ?? element.infraId ?? '') || element.label
  const nodes: PendingChange[] = [
    ...planned.filter(node => waits(node.approvalStatus)).map(node => ({ kind: 'addition' as const, id: node.id, name: node.name })),
    ...elements.filter(element => element.id && waits(element.approvalStatus)).map(element => ({ kind: 'move' as const, id: element.id!, name: nodeName(element) })),
    ...elements.filter(element => element.id && waits(element.renameStatus) && element.proposedName).map(element => ({ kind: 'rename' as const, id: element.id!, name: nodeName(element) })),
  ]
  const edges = (record.plannedEdges ?? []).filter(edge => edge.id && waits(edge.approvalStatus))
  const change = (edge: (typeof edges)[number]): PendingChange => ({ kind: 'relationship', id: edge.id!, name: 'connection' })
  if (!members?.length) return [...nodes, ...edges.map(change)]
  const wanted = members.map(member => member.trim().replace(/^planned:/, '').toLowerCase())
  const matches = (item: PendingChange, member: string) => item.id.toLowerCase() === member || item.name.toLowerCase() === member || item.name.toLowerCase().split('/').pop()!.trim() === member
  const missing = members.filter((_, index) => !nodes.some(item => matches(item, wanted[index])))
  if (missing.length) throw new Error(`Nothing called ${missing.map(name => `"${name}"`).join(', ')} waits on this sheet. Waiting: ${nodes.map(item => item.name).join(', ') || 'nothing'}`)
  const chosen = nodes.filter(item => wanted.some(member => matches(item, member)))
  const settled = new Set([...planned.filter(node => node.approvalStatus === 'approved').map(node => node.id), ...chosen.filter(item => item.kind === 'addition').map(item => item.id)])
  return [...chosen, ...edges.filter(edge => [edge.srcPlanned, edge.dstPlanned].every(end => !end || settled.has(end))).map(change)]
}
