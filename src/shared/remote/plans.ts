/**
 * An agent's plan sheet waiting for the person, as another device reviews it
 * (WORK.md `mobile-review`): what the agent proposes, one change per item, as
 * the desktop's review lists them (SheetProposalReview.tsx). Approving lets the
 * agent build it; requesting changes tells it why.
 */

export type PlanItemKind = 'addition' | 'move' | 'rename' | 'relationship'

export interface PlanItem {
  /** `planned:<id>`, `move:<element>`, `rename:<element>` or `edge:<id>`: what `plan.decide` names. */
  key: string
  kind: PlanItemKind
  title: string
  detail?: string
  /** What the agent wrote about it. */
  note?: string
  /** Requesting changes to it asks what should change, which reaches the agent. */
  asksWhy: boolean
}

export interface PlanView {
  workspaceId: string
  sheetId: string
  name: string
  purpose?: string
  /** The sheet as reviewed: a decision on an older one is refused. */
  revision: number
  items: PlanItem[]
}

/** A plan with something waiting, for the list. */
export interface PlanSummary {
  workspaceId: string
  sheetId: string
  name: string
  pending: number
  updatedAt: number
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const words = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const KINDS: readonly string[] = ['addition', 'move', 'rename', 'relationship']

export function parsePlanView(value: unknown): PlanView | null {
  if (!record(value) || !words(value.workspaceId) || !words(value.sheetId) || typeof value.name !== 'string' || typeof value.revision !== 'number' || !Array.isArray(value.items)) return null
  const items = value.items.filter(record).flatMap((item): PlanItem[] => (
    words(item.key) && KINDS.includes(item.kind as string) && words(item.title)
      ? [{
        key: item.key, kind: item.kind as PlanItemKind, title: item.title, asksWhy: item.asksWhy === true,
        ...(words(item.detail) ? { detail: item.detail } : {}), ...(words(item.note) ? { note: item.note } : {}),
      }]
      : []))
  return { workspaceId: value.workspaceId, sheetId: value.sheetId, name: value.name, revision: value.revision, items, ...(words(value.purpose) ? { purpose: value.purpose } : {}) }
}

export function parsePlans(value: unknown): PlanSummary[] {
  if (!Array.isArray(value)) return []
  return value.filter(record).flatMap((item): PlanSummary[] => (
    words(item.workspaceId) && words(item.sheetId) && typeof item.name === 'string' && typeof item.pending === 'number' && item.pending > 0
      ? [{ workspaceId: item.workspaceId, sheetId: item.sheetId, name: item.name, pending: item.pending, updatedAt: Number(item.updatedAt) || 0 }]
      : []))
}

/** How a relationship reads, as on the desktop's sheet. */
export function relationshipWords(kind: string): string {
  return ({ DEPENDS_ON: 'uses', CALLS: 'calls', CONTAINS: 'contains', IMPORTS: 'imports from', READS: 'reads from', WRITES: 'writes to', PUBLISHES: 'publishes to', SUBSCRIBES: 'subscribes to' } as Record<string, string>)[kind] ?? 'connects to'
}
