/**
 * Agents' plan sheets for other devices (WORK.md `mobile-review`): which wait
 * for the person, each as a list of proposed changes, and the person's
 * decision, sent to archd as the desktop sends it (src/renderer/store/
 * sheetStore.ts), so the desktop and the agent see it at once.
 */
import type { ArchdCall } from '../engines/deliveryEngine.ts'
import { relationshipWords, type PlanItem, type PlanSummary, type PlanView } from '../../src/shared/remote/plans.ts'

interface Sheet { id: string; workspaceId: string; name: string; purpose?: string | null; revision: number; updatedAt: number; resolvedAt?: number | null }
interface Planned { id: string; kind: string; name: string; declaredPath?: string; approvalStatus: string; parentSystemId?: string | null; notes?: string }
interface Element { id: string; systemId?: string | null; fileId?: string | null; parentSystemId?: string | null; approvalStatus?: string; renameStatus?: string; proposedName?: string }
interface Edge { id: string; kind: string; srcPlanned?: string | null; srcLive?: string | null; dstPlanned?: string | null; dstLive?: string | null; note?: string; approvalStatus: string }
interface Layer { sheet: Sheet; planned?: Planned[] | null; elements?: Element[] | null; plannedEdges?: Edge[] | null }
interface Graph { systems?: Array<{ id: string; name: string; parentId?: string | null }> | null; files?: Array<{ id: string; relPath: string; systemId?: string | null }> | null }

/** Sheets read per project for the list, newest first. */
const LIST_LIMIT = 40

export class PlanProblem extends Error {
  readonly code: 'not-found' | 'conflict' | 'invalid' | 'unavailable'
  constructor(message: string, code: PlanProblem['code']) { super(message); this.code = code }
}

const filename = (node: Planned) => (node.declaredPath || node.name).split(/[\\/]/).pop() || node.name
const failure = (body: any, fallback: string) => (typeof body?.error === 'string' && body.error.trim() ? body.error.trim() : fallback)

function pending(layer: Layer): number {
  return (layer.planned ?? []).filter(node => node.approvalStatus === 'pending').length
    + (layer.elements ?? []).filter(element => element.approvalStatus === 'pending').length
    + (layer.elements ?? []).filter(element => element.renameStatus === 'pending' && element.proposedName && element.systemId).length
    + (layer.plannedEdges ?? []).filter(edge => edge.approvalStatus === 'pending').length
}

export class Plans {
  private readonly archd: ArchdCall
  constructor(archd: ArchdCall) { this.archd = archd }

  /** Every active plan with something waiting, in these projects. */
  async list(workspaceIds: readonly string[]): Promise<PlanSummary[]> {
    const lists = await Promise.all(workspaceIds.map(async workspaceId => {
      const answer = await this.archd(`/api/sheets?workspace=${encodeURIComponent(workspaceId)}`).catch(() => undefined)
      if (answer?.status !== 200 || !Array.isArray(answer.body)) return []
      const sheets = (answer.body as Sheet[]).filter(sheet => !sheet.resolvedAt).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, LIST_LIMIT)
      const layers = await Promise.all(sheets.map(sheet => this.layer(workspaceId, sheet.id).catch(() => undefined)))
      return layers.flatMap(layer => {
        const count = layer ? pending(layer) : 0
        return layer && count ? [{ workspaceId, sheetId: layer.sheet.id, name: layer.sheet.name, pending: count, updatedAt: layer.sheet.updatedAt }] : []
      })
    }))
    return lists.flat().sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async open(workspaceId: string, sheetId: string): Promise<PlanView> {
    const layer = await this.layer(workspaceId, sheetId)
    if (layer.sheet.workspaceId !== workspaceId) throw new PlanProblem('No such plan in this project', 'not-found')
    const graph = await this.archd(`/api/snapshot/${encodeURIComponent(workspaceId)}`).then(answer => (answer.status === 200 ? answer.body as Graph : {}), () => ({} as Graph))
    const systems = new Map((graph.systems ?? []).map(system => [system.id, system]))
    const files = new Map((graph.files ?? []).map(file => [file.id, file]))
    const planned = new Map((layer.planned ?? []).map(node => [node.id, node]))
    const nameOf = (id: string | null | undefined): string => {
      if (!id) return 'the top level'
      if (id.startsWith('planned:')) {
        const node = planned.get(id.slice('planned:'.length))
        return node ? (node.kind === 'file' ? filename(node) : node.name) : 'an item no longer planned'
      }
      return systems.get(id)?.name ?? files.get(id)?.relPath.split(/[\\/]/).pop() ?? 'an item no longer on the map'
    }
    const kindWord = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1)
    const items: PlanItem[] = [
      ...(layer.planned ?? []).filter(node => node.approvalStatus === 'pending').map(node => ({
        key: `planned:${node.id}`, kind: 'addition' as const, title: `Add ${nameOf(`planned:${node.id}`)}`,
        detail: [kindWord(node.kind), node.parentSystemId ? `in ${nameOf(node.parentSystemId)}` : ''].filter(Boolean).join(', '),
        ...(node.notes?.trim() ? { note: node.notes.trim().slice(0, 600) } : {}), asksWhy: true,
      })),
      ...(layer.elements ?? []).filter(element => element.approvalStatus === 'pending').map(element => {
        const id = element.systemId ?? element.fileId ?? ''
        const from = systems.get(id)?.parentId ?? files.get(id)?.systemId
        return { key: `move:${element.id}`, kind: 'move' as const, title: `Move ${nameOf(id)} into ${nameOf(element.parentSystemId)}`, detail: `From ${nameOf(from)}`, asksWhy: false }
      }),
      ...(layer.elements ?? []).filter(element => element.renameStatus === 'pending' && element.proposedName && element.systemId).map(element => ({
        key: `rename:${element.id}`, kind: 'rename' as const, title: `Rename ${nameOf(element.systemId)}`, detail: `to ${element.proposedName}`, asksWhy: false,
      })),
      ...(layer.plannedEdges ?? []).filter(edge => edge.approvalStatus === 'pending').map(edge => ({
        key: `edge:${edge.id}`, kind: 'relationship' as const,
        title: `${nameOf(edge.srcPlanned ? `planned:${edge.srcPlanned}` : edge.srcLive)} ${relationshipWords(edge.kind)} ${nameOf(edge.dstPlanned ? `planned:${edge.dstPlanned}` : edge.dstLive)}`,
        ...(edge.note?.trim() ? { note: edge.note.trim().slice(0, 600) } : {}), asksWhy: true,
      })),
    ]
    return {
      workspaceId, sheetId, name: layer.sheet.name, revision: layer.sheet.revision, items,
      ...(layer.sheet.purpose?.trim() ? { purpose: layer.sheet.purpose.trim() } : {}),
    }
  }

  /**
   * Approves or rejects the named changes of the plan as it stood at
   * `revision`. Additions and relationships go together, so a plan that changed
   * meanwhile refuses them all; moves and renames one by one, as the desktop
   * decides them. The reason reaches the agent.
   */
  async decide(workspaceId: string, sheetId: string, revision: number, keys: readonly string[], decision: 'approved' | 'rejected', reason?: string): Promise<PlanView> {
    const current = await this.open(workspaceId, sheetId)
    if (current.revision !== revision) throw new PlanProblem('The plan changed; look at its current changes', 'conflict')
    const waiting = new Set(current.items.map(item => item.key))
    if (!keys.length || keys.some(key => !waiting.has(key))) throw new PlanProblem('A change is no longer waiting; look at the plan again', 'conflict')
    const why = reason?.trim() ? { reason: reason.trim().slice(0, 2000) } : {}
    const sheet = encodeURIComponent(sheetId)
    const together = keys.filter(key => key.startsWith('planned:') || key.startsWith('edge:'))
    if (together.length) {
      const choices = together.map(key => ({ kind: key.startsWith('edge:') ? 'relationship' : 'addition', id: key.slice(key.indexOf(':') + 1) }))
      const answer = await this.archd(`/api/sheets/${sheet}/review`, { method: 'POST', body: JSON.stringify({ workspaceId, revision, choices, decision, ...why }) })
      if (answer.status !== 200) throw new PlanProblem(failure(answer.body, 'The plan could not be decided'), answer.status === 409 ? 'conflict' : 'unavailable')
    }
    for (const key of keys.filter(item => item.startsWith('move:') || item.startsWith('rename:'))) {
      const element = encodeURIComponent(key.slice(key.indexOf(':') + 1))
      const path = key.startsWith('move:') ? `/api/sheets/${sheet}/elements/${element}/approval` : `/api/sheets/${sheet}/elements/${element}/rename-approval`
      const answer = await this.archd(path, { method: 'POST', body: JSON.stringify({ workspaceId, decision }) })
      if (answer.status !== 200) throw new PlanProblem(failure(answer.body, 'The plan could not be decided'), 'unavailable')
    }
    return this.open(workspaceId, sheetId)
  }

  private async layer(workspaceId: string, sheetId: string): Promise<Layer> {
    const answer = await this.archd(`/api/sheets/${encodeURIComponent(sheetId)}?workspace=${encodeURIComponent(workspaceId)}`)
    if (answer.status === 404) throw new PlanProblem('No such plan in this project', 'not-found')
    if (answer.status !== 200 || !answer.body?.sheet) throw new PlanProblem('The plan could not be read', 'unavailable')
    return answer.body as Layer
  }
}
