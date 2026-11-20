import { INFRA_AUTHORED_KEY, infraAttributeValues, infraRecordValueText, type InfraRecordEntry } from '../src/shared/infraRecord.ts'
import { infraLabel } from '../src/shared/infraLabel.ts'
import { infraContentTitle, infraItemDetails } from '../src/shared/infraProperties.ts'

/**
 * The infra layer as an agent reads it (get_architecture scope "infra").
 *
 * Raw rows are ids and joins; an agent reading them spends turns resolving
 * what a person would see at a glance. This renders each node as the plan
 * describes it (docs/INFRA.md): role and what fills it locally, what it
 * needs to run, who touches it and how, and its contract - with file paths,
 * and with the next action where one is due (a proposal to decide, a "uses"
 * that could say READS or WRITES).
 */

export interface SummaryNode {
  id: string
  name: string
  subtitle?: string
  category: string
  subtype?: string
  service?: string
  status?: string
  implementations?: Array<{ environment: string; kind: string; ref: string }>
}

export interface SummaryEdge {
  src: string
  dst: string
  srcType: string
  dependencyType: string
  targetItem?: string
  status?: string
}

export interface SummaryInput {
  nodes: SummaryNode[]
  edges: SummaryEdge[]
  contents: Array<{ infraId: string; kind: string; name: string; detail?: Record<string, unknown>; evidence?: string }>
  requirements: Array<{ name: string; kind?: string; infraId?: string | null; present: boolean }>
  recordEntries?: InfraRecordEntry[]
  unresolved: Array<{ Package: string; Candidates: string[] | null; Evidence: string; Detail?: string }>
  /** Relationship kinds each role accepts (category → kinds). */
  edgeKinds?: Record<string, string[]>
  /** file or system id → path or name. */
  nameOf: (id: string) => string
  status?: string
  /** Only this node, in full: what get_architecture scope infra with a path shows. */
  only?: string
}

const KIND_LABEL: Record<string, string> = {
  'in-process': 'in-process stand-in',
  'local-service': 'local service',
  emulator: 'emulator',
  vendor: 'vendor SDK',
}

function list(names: string[], max = 8): string {
  const unique = [...new Set(names)]
  return unique.length > max ? `${unique.slice(0, max).join(', ')} (+${unique.length - max} more)` : unique.join(', ')
}

const summaryContentTitle = (kind: string) => kind === 'hosts' ? 'Deploys the folders'
  : kind === 'secret' ? 'Secrets read (names only)' : infraContentTitle(kind)

/** A host deploying the project root is stored under the folder label "app";
 * an agent reads that as one folder, not as everything. */
function summaryContentName(item: SummaryInput['contents'][number]): string {
  if (item.kind !== 'hosts' || item.detail?.file) return item.name
  const dir = item.detail?.dir
  if (dir !== '.' && dir !== '') return item.name
  return typeof item.detail?.via === 'string' ? `the whole repository via ${item.detail.via.replace(/^docker\/docker#/, '')}` : 'the whole repository'
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function describeImplementation(impl: { kind: string; ref: string }): string {
  const ref = impl.ref.startsWith('compose:') ? `${impl.ref.slice(8)} (docker compose)` : impl.ref
  return `${ref} - ${KIND_LABEL[impl.kind] ?? impl.kind}`
}

export function infraSummary(input: SummaryInput): string {
  const nodes = input.nodes
    .filter(node => node.status !== 'dismissed')
    .filter(node => !input.status || node.status === input.status)
    .filter(node => !input.only || node.id === input.only)
  if (input.only) input = { ...input, unresolved: [], requirements: input.requirements.filter(req => req.infraId === input.only) }
  if (nodes.length === 0 && input.unresolved.length === 0) {
    return input.status
      ? `No ${input.status} infrastructure.`
      : 'No infrastructure recorded or detected yet. Detection runs as files are saved; record what you find with edit_infra create.'
  }
  const proposed = nodes.filter(node => node.status === 'proposed').length
  const lines: string[] = [`Infrastructure: ${nodes.length} node${nodes.length === 1 ? '' : 's'}${proposed ? `, ${proposed} proposed by detection` : ''}.`]
  const sorted = [...nodes].sort((a, b) =>
    (a.status === 'proposed' ? 1 : 0) - (b.status === 'proposed' ? 1 : 0) || a.name.localeCompare(b.name))
  let usesOnly = 0
  for (const node of sorted) {
    const role = [node.category, node.subtype].filter(Boolean).join(', ')
    lines.push('')
    lines.push(`${infraLabel(node)} - ${role}${node.service ? ` (${node.service})` : ''}${node.status === 'proposed' ? ' - PROPOSED' : ''} - id ${node.id}`)
    const recorded = (input.recordEntries ?? []).filter(entry => entry.infraId === node.id && entry.state !== 'removed')
    for (const entry of recorded.slice(0, 12)) {
      const value = infraRecordValueText(entry.value).replaceAll('\n', ', ')
      lines.push(`  ${entry.field}${entry.environment ? ` (${entry.environment})` : ''}: ${value} [${entry.state} by ${entry.author}]`)
    }
    if (recorded.length > 12) lines.push('  More settings: use edit_infra op "record" to read the resource record.')
    const local = (node.implementations ?? []).filter(impl => impl.environment === 'local')
    if (local.length > 0) lines.push(`  Locally: ${local.map(describeImplementation).join('; ')}`)
    const needs = input.requirements.filter(req => req.infraId === node.id && req.kind !== 'secret')
    if (needs.length > 0) {
      lines.push(`  Needs: ${needs.map(req => `${req.name}${req.present ? '' : ' (not set locally)'}`).join(', ')}`)
    }
    const edges = input.edges.filter(edge => edge.dst === node.id && edge.status !== 'dismissed')
    const byKind = new Map<string, SummaryEdge[]>()
    for (const edge of edges) {
      const key = edge.targetItem ? `${edge.dependencyType} ${edge.targetItem}` : edge.dependencyType
      byKind.set(key, [...(byKind.get(key) ?? []), edge])
    }
    const keys = [...byKind.keys()].sort((a, b) =>
      (a === 'IMPLEMENTS' ? -1 : 0) - (b === 'IMPLEMENTS' ? -1 : 0) || (a === 'USES' ? 1 : 0) - (b === 'USES' ? 1 : 0) || a.localeCompare(b))
    for (const key of keys) {
      const group = byKind.get(key)!
      const label = key === 'IMPLEMENTS' ? 'Implemented by' : key === 'USES' ? 'Uses (from imports)' : key.charAt(0) + key.slice(1).toLowerCase().replace('_', ' ')
      lines.push(`  ${label}: ${list(group.map(edge => input.nameOf(edge.src)))}`)
      if (key === 'USES') usesOnly++
    }
    if (edges.length === 0) lines.push('  No file is connected to it yet.')
    // A gateway shares the platform role but runs nothing: it is not a place to put systems.
    const gateway = node.category === 'platform' && node.subtype === 'gateway'
    if (gateway) lines.push('  Routes requests to the code behind it. Not a host: nothing runs on it, so never set it as a system\'s host.')
    const recordable = gateway ? [] : (input.edgeKinds?.[node.category] ?? []).filter(kind => kind !== 'IMPLEMENTS' && kind !== 'USES')
    if (recordable.length > 0) lines.push(`  Record as: ${recordable.join(', ')}`)
    const items = input.contents.filter(item => item.infraId === node.id)
    const itemKinds = [...new Set(items.map(item => item.kind))]
    for (const kind of itemKinds) {
      lines.push(`  ${summaryContentTitle(kind)}: ${list(items.filter(item => item.kind === kind).map(item =>
        typeof item.detail?.cron === 'string' ? `${item.name} (${item.detail.cron})` : summaryContentName(item)), 12)}`)
      for (const item of items.filter(item => item.kind === kind).slice(0, 12)) {
        // What a person or agent wrote about the item, then what detection found.
        const by = item.detail?.[INFRA_AUTHORED_KEY]
        const authors = by && typeof by === 'object' ? by as Record<string, unknown> : {}
        const properties = [
          ...Object.keys(authors).map(key => ({ label: `${key} [by ${String(authors[key])}]`, values: infraAttributeValues(item.detail?.[key]) }))
            .filter(row => row.values.length > 0),
          ...infraItemDetails(node.service, item, new Set(Object.keys(authors))).filter(row => row.label !== 'Expression'),
        ]
        if (properties.length === 0) continue
        const values = properties.map(row => `${row.label}: ${list(row.values, 12)}`).join('; ')
        lines.push(`    ${item.name} — ${values}${item.evidence ? ` (${item.evidence})` : ''}`)
      }
    }
    // A contract gap is often the bug itself: a topic sent with nobody listening.
    for (const item of items) {
      if (typeof item.detail?.warning !== 'string') continue
      const who = [...asStrings(item.detail.publishers), ...asStrings(item.detail.consumers)]
      lines.push(`  ! ${item.kind} ${item.name}: ${item.detail.warning}${who.length ? ` (${list(who, 3)})` : ''}`)
    }
  }
  const unclaimed = input.requirements.filter(req => !req.infraId && req.kind !== 'secret').map(req => req.name)
  if (unclaimed.length > 0) {
    lines.push('')
    lines.push(`Env vars no infra claims: ${list(unclaimed, 16)}`)
  }
  if (input.unresolved.length > 0) {
    lines.push('')
    lines.push('Detection could not tell which service these are:')
    for (const item of input.unresolved) {
      const candidates = item.Candidates ?? []
      lines.push(candidates.length > 0
        ? `  ${item.Package} in ${item.Evidence} - one of ${list(candidates, 8)}`
        : `  ${item.Package} in ${item.Evidence} - ${item.Detail ?? 'names no known service'}`)
    }
  }
  const next: string[] = []
  if (proposed > 0) next.push('confirm or dismiss proposals once you have read the code: edit_infra {op:"decide", id, status}')
  if (usesOnly > 0) next.push('when you know how a file uses a node, record it: edit_infra {op:"connect", id, src, kind:"WRITES", item:"bookings"}')
  if (nodes.length > 0) next.push('to see everything a resource\'s profile asks for and what the person wrote in it: edit_infra {op:"record", id}')
  if (next.length > 0) {
    lines.push('')
    lines.push(`Next: ${next.join('; ')}.`)
  }
  return lines.join('\n')
}

/** About 1,500 tokens, like the map outline. */
const OUTLINE_BUDGET = 5400

/**
 * Infrastructure at a glance: one line per node, grouped by role, with how
 * much is recorded about it. A project with a lot of infrastructure no longer
 * gets every setting and item of every node at once; a node opens by name
 * (path) to its full profile (DECISIONS 2026-11-19).
 */
export function infraOutline(input: SummaryInput): string {
  const nodes = input.nodes
    .filter(node => node.status !== 'dismissed')
    .filter(node => !input.status || node.status === input.status)
  if (nodes.length === 0 && input.unresolved.length === 0) return infraSummary(input)
  const proposed = nodes.filter(node => node.status === 'proposed').length
  const lines = [`Infrastructure: ${nodes.length} node${nodes.length === 1 ? '' : 's'}${proposed ? `, ${proposed} proposed by detection` : ''}.`]
  const byCategory = new Map<string, SummaryNode[]>()
  for (const node of nodes) byCategory.set(node.category, [...(byCategory.get(node.category) ?? []), node])
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  for (const category of [...byCategory.keys()].sort()) {
    lines.push(`${category.charAt(0).toUpperCase()}${category.slice(1)}:`)
    for (const node of byCategory.get(category)!.sort((a, b) => infraLabel(a).localeCompare(infraLabel(b)))) {
      const users = new Set(input.edges.filter(edge => edge.dst === node.id && edge.status !== 'dismissed').map(edge => edge.src)).size
      const settings = (input.recordEntries ?? []).filter(entry => entry.infraId === node.id && entry.state !== 'removed').length
      const items = input.contents.filter(item => item.infraId === node.id).length
      const role = [node.subtype, node.service].filter(Boolean).join(', ')
      const facts = [users ? `used by ${count(users, 'file or system')}` : 'nothing connected yet', settings ? count(settings, 'setting') : '', items ? count(items, 'item') : ''].filter(Boolean)
      lines.push(`  ${infraLabel(node)}${role ? ` (${role})` : ''}${node.status === 'proposed' ? ' PROPOSED' : ''}: ${facts.join(', ')}`)
    }
  }
  const gaps = infraGaps(input)
  if (gaps.length) lines.push('Contract gaps:', ...gaps.map(gap => `  ${gap}`))
  const unclaimed = input.requirements.filter(req => !req.infraId && req.kind !== 'secret').length
  if (unclaimed) lines.push(`${count(unclaimed, 'env var')} no infrastructure claims.`)
  if (input.unresolved.length) lines.push(`Detection could not tell which service ${count(input.unresolved.length, 'package')} ${input.unresolved.length === 1 ? 'is' : 'are'}; record them with edit_infra create once you know.`)
  lines.push('Open one with path "<its name>" for its settings, contents and connections; edit_infra takes the same name as id.')
  let text = lines.join('\n')
  if (text.length > OUTLINE_BUDGET) {
    const kept: string[] = []
    let used = 0
    for (const [index, line] of lines.entries()) {
      if (used + line.length + 1 > OUTLINE_BUDGET - 80) { kept.push(`+${lines.length - index - 1} more lines. Open a node with path "<its name>".`); break }
      kept.push(line)
      used += line.length + 1
    }
    text = kept.join('\n')
  }
  return text
}

/**
 * Contract gaps detection found (a topic published with nobody consuming it),
 * as lines to put in front of an agent that has just started debugging. They
 * are often the bug itself, and cost nothing to mention.
 */
export function infraGaps(input: Pick<SummaryInput, 'nodes' | 'contents'>, max = 5): string[] {
  const nameOf = new Map(input.nodes.filter(node => node.status !== 'dismissed').map(node => [node.id, infraLabel(node)]))
  const gaps = input.contents.filter(item => nameOf.has(item.infraId) && typeof item.detail?.warning === 'string')
    .sort((a, b) => (b.detail?.similar ? 1 : 0) - (a.detail?.similar ? 1 : 0))
  // A typo shows up on both sides (receipts published, receipt consumed);
  // say it once.
  const said = new Set<string>()
  const lines: string[] = []
  for (const item of gaps) {
    const similar = typeof item.detail?.similar === 'string' ? item.detail.similar : null
    if (similar && said.has(`${item.infraId}:${similar}`)) continue
    said.add(`${item.infraId}:${item.name}`)
    const who = [...asStrings(item.detail?.publishers), ...asStrings(item.detail?.consumers),
      ...asStrings(item.detail?.readers), ...asStrings(item.detail?.invalidators)]
    const label = infraContentTitle(item.kind).toLowerCase().replace(/s$/, '')
    lines.push(`${nameOf.get(item.infraId)} ${label} "${item.name}": ${item.detail!.warning}${who.length ? ` (${list(who, 3)})` : ''}`)
  }
  const shown = lines.slice(0, max)
  if (lines.length > max) shown.push(`+${lines.length - max} more: get_architecture scope "infra"`)
  return shown
}
