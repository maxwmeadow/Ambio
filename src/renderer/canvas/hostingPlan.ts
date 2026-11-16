import type { DbDependency, DbFile, DbInfraNode, DbSystem, FloorLayout, InfraContent } from '../../shared/types'
import { holdsSystems, readDetectedBy } from './infraRoles.ts'

export interface HostingPlatform {
  id: string
  /** service, or service#instance for one of several (a Dockerfile each). */
  key: string
  hosts: Array<{ dir?: string; file?: string; via?: string }>
}

export interface HostingInput {
  platforms: readonly HostingPlatform[]
  systems: ReadonlyArray<Pick<DbSystem, 'id' | 'parentId'>>
  files: ReadonlyArray<Pick<DbFile, 'id' | 'relPath' | 'systemId'>>
  /** RUNS_ON / DEPLOYS_TO relationships into platforms. */
  runsOn: ReadonlyArray<Pick<DbDependency, 'src' | 'srcType' | 'dst'>>
}

/** Share of a system's files that must sit in a host's folder for it to be hosted there. */
const MAJORITY = 0.6

export function planHosting(input: HostingInput): Map<string, string> {
  const parentOf = new Map<string, string>()
  const systemParent = new Map(input.systems.map(system => [system.id, system.parentId ?? null]))
  const rootOf = (systemId: string): string => {
    let current = systemId
    const seen = new Set<string>()
    while (!seen.has(current)) {
      seen.add(current)
      const parent = systemParent.get(current)
      if (!parent) return current
      current = parent
    }
    return current
  }
  const filesByRoot = new Map<string, string[]>()
  const rootOfFile = new Map<string, string>()
  for (const file of input.files) {
    if (!file.systemId || !systemParent.has(file.systemId)) continue
    const root = rootOf(file.systemId)
    rootOfFile.set(file.id, root)
    const paths = filesByRoot.get(root) ?? []
    paths.push(file.relPath)
    filesByRoot.set(root, paths)
  }
  const byKey = new Map(input.platforms.map(platform => [platform.key, platform]))

  // Claims: which host wants which root system, and how specifically.
  const claims = new Map<string, { platformId: string; specificity: number }>()
  const claim = (systemId: string, platformId: string, specificity: number) => {
    const current = claims.get(systemId)
    if (!current || specificity > current.specificity
      || (specificity === current.specificity && platformId < current.platformId)) {
      claims.set(systemId, { platformId, specificity })
    }
  }
  const inFolder = (relPath: string, dir: string) => dir === '.' || dir === '' || relPath.startsWith(dir.replace(/\/$/, '') + '/')

  // A platform that names the files it runs (vercel.json functions) is not
  // also claiming the whole project because its config sits at the root.
  const namesItsFiles = new Set(input.runsOn.map(edge => edge.dst))
  for (const platform of input.platforms) {
    for (const host of platform.hosts) {
      const via = host.via ? byKey.get(host.via) : undefined
      if (via && via.id !== platform.id) {
        // The platform runs this folder through a container: the container
        // sits inside the platform, and the container holds the code.
        parentOf.set(via.id, platform.id)
      }
    }
    const scopes = platform.hosts.filter(host =>
      (!host.via || !byKey.has(host.via)) && (host.file || host.dir !== undefined) &&
      !((host.dir === '.' || host.dir === '') && namesItsFiles.has(platform.id) && !host.via))
    for (const [root, paths] of filesByRoot) {
      let inside = 0
      let depth = 0
      for (const relPath of paths) {
        let matchedDepth = -1
        for (const { dir, file } of scopes) {
          if (file === relPath) matchedDepth = Math.max(matchedDepth, relPath.split('/').length)
          if (dir !== undefined && inFolder(relPath, dir)) {
            matchedDepth = Math.max(matchedDepth, dir === '.' || dir === '' ? 0 : dir.split('/').length)
          }
        }
        if (matchedDepth >= 0) { inside++; depth = Math.max(depth, matchedDepth) }
      }
      if (inside / paths.length >= MAJORITY) claim(root, platform.id, 10 + depth)
    }
  }
  // A named file running on a platform is stronger evidence than a folder.
  for (const edge of input.runsOn) {
    const root = edge.srcType === 'system' && systemParent.has(edge.src) ? rootOf(edge.src) : rootOfFile.get(edge.src)
    if (root && input.platforms.some(platform => platform.id === edge.dst)) claim(root, edge.dst, 100)
  }
  // A folder claimed at the root ("the whole app") only takes systems no
  // narrower host claimed; the claim logic already prefers depth.
  for (const [systemId, { platformId }] of claims) parentOf.set(systemId, platformId)

  // Never nest a frame inside itself.
  for (const [child] of parentOf) {
    const seen = new Set<string>([child])
    let current = parentOf.get(child)
    while (current) {
      if (seen.has(current)) { parentOf.delete(child); break }
      seen.add(current)
      current = parentOf.get(current)
    }
  }
  return parentOf
}

/** Saved frames are already placed. New hosts may collect eligible root
 * systems and standalone containers. A container with existing contents can
 * move intact when its enclosing deployment platform is confirmed later.
 *
 * A host is new until the Floor has saved a layout row for it. The layout
 * pass that places it writes that row, so a host collects its systems once,
 * and a frame someone emptied on purpose stays empty, on every machine. A
 * reviewer or agent that places a host writes the same row. */
export function incomingHostingParents(
  nodes: readonly DbInfraNode[], contents: readonly InfraContent[],
  systems: HostingInput['systems'], files: HostingInput['files'],
  dependencies: readonly DbDependency[], layouts: readonly FloorLayout[],
): Map<string, string> | undefined {
  const saved = new Map(layouts.map(row => [row.nodeId, row]))
  const liveIds = new Set([...nodes, ...systems, ...files].map(node => node.id))
  const occupiedHosts = new Set(layouts.flatMap(row =>
    row.parentNodeType === 'infra' && row.parentNodeId && liveIds.has(row.nodeId) ? [row.parentNodeId] : []))
  const newHosts = new Set(nodes.filter(node => !occupiedHosts.has(node.id) && !saved.has(node.id)).map(node => node.id))
  if (!newHosts.size) return undefined
  const platforms = nodes.map(node => {
    const instance = readDetectedBy(node.detectedBy).instance
    return { id: node.id, key: instance ? `${node.service}#${instance}` : node.service, hosts: [] as HostingPlatform['hosts'] }
  })
  const platformById = new Map(platforms.map(platform => [platform.id, platform]))
  for (const item of contents) {
    const platform = platformById.get(item.infraId)
    if (!platform || item.kind !== 'hosts') continue
    const { dir, file, via } = item.detail ?? {}
    platform.hosts.push({
      dir: typeof dir === 'string' ? dir : undefined,
      file: typeof file === 'string' ? file : undefined,
      via: typeof via === 'string' ? via : undefined,
    })
  }
  const runsOn = dependencies.filter(dep => dep.dstType === 'infra' && dep.status !== 'dismissed'
    && dep.evidence !== 'canvas:hosted' && (dep.dependencyType === 'RUNS_ON' || dep.dependencyType === 'DEPLOYS_TO'))
  const plan = planHosting({ platforms, systems, files, runsOn })
  for (const [child, parent] of plan) {
    if (!newHosts.has(parent) || saved.get(child)?.parentNodeId) plan.delete(child)
  }
  // A proposed parent can be visually inside an existing child through a
  // saved layout. Respect that layout even when the semantic tree differs.
  for (const [child, parent] of plan) {
    const seen = new Set([child])
    for (let ancestor: string | null | undefined = parent; ancestor; ancestor = plan.get(ancestor) ?? saved.get(ancestor)?.parentNodeId) {
      if (seen.has(ancestor)) { plan.delete(child); break }
      seen.add(ancestor)
    }
  }
  return plan.size ? plan : undefined
}

/**
 * The hosts the Floor draws: those that hold a system or file, directly or
 * through a host they run, and any the person asked to see. A frame with
 * nothing in it says nothing, so a host like that waits in the sidebar. Its
 * saved row is kept, so it neither collects systems again nor loses its place.
 */
export function hostsOnMap(
  hosts: readonly { id: string }[],
  layouts: readonly Pick<FloorLayout, 'nodeId' | 'nodeType' | 'parentNodeId'>[],
  incoming: ReadonlyMap<string, string> | undefined,
  liveIds: ReadonlySet<string>,
  shown: ReadonlySet<string>,
): Set<string> {
  const hostIds = new Set(hosts.map(host => host.id))
  const held = new Map<string, string[]>()
  const hold = (child: string, parent: string) => {
    if (!hostIds.has(parent) || child === parent) return
    const children = held.get(parent) ?? []
    children.push(child)
    held.set(parent, children)
  }
  for (const row of layouts) {
    if (row.parentNodeId && row.nodeType !== 'note' && liveIds.has(row.nodeId)) hold(row.nodeId, row.parentNodeId)
  }
  for (const [child, parent] of incoming ?? []) hold(child, parent)

  const onMap = new Set<string>()
  const holds = (id: string, seen: Set<string>): boolean => {
    if (onMap.has(id)) return true
    if (seen.has(id)) return false
    seen.add(id)
    const full = (held.get(id) ?? []).some(child => !hostIds.has(child) || holds(child, seen))
    if (full) onMap.add(id)
    return full
  }
  for (const id of hostIds) holds(id, new Set())
  for (const id of shown) if (hostIds.has(id)) onMap.add(id)
  // A host inside one that is drawn is drawn with it, empty or not: taking a
  // frame out of the frame that holds it would move it on the map.
  for (let grew = true; grew;) {
    grew = false
    for (const [parent, children] of held) {
      if (!onMap.has(parent)) continue
      for (const child of children) {
        if (hostIds.has(child) && !onMap.has(child)) { onMap.add(child); grew = true }
      }
    }
  }
  return onMap
}

/** The hosts a proposal review shows: each host a proposed top-level system
 * names, and the platforms that run those hosts (Railway around Docker), with
 * the deployments that put the systems inside them. Only "via" contents come
 * along, for nesting: in review the agent's choice and the reviewer's gestures
 * decide where a system runs, not folder matches. */
export function reviewHosting(
  systems: ReadonlyArray<{ nodeId: string; hostRefId?: string | null; topLevel: boolean; rejected: boolean }>,
  nodes: readonly DbInfraNode[], contents: readonly InfraContent[], workspaceId: string,
): { infraNodes: DbInfraNode[]; infraContents: InfraContent[]; dependencies: DbDependency[]; outer: Map<string, string> } {
  const hosts = new Map(nodes.filter(node => holdsSystems(node) && node.status !== 'dismissed').map(node => [node.id, node]))
  const placed = systems.filter(system => system.topLevel && !system.rejected && system.hostRefId && hosts.has(system.hostRefId))
  const keyOf = (node: DbInfraNode) => {
    const instance = readDetectedBy(node.detectedBy).instance
    return instance ? `${node.service}#${instance}` : node.service
  }
  const byKey = new Map([...hosts.values()].map(node => [keyOf(node), node.id]))
  const viaContents = contents.filter(item => item.kind === 'hosts' && hosts.has(item.infraId)
    && typeof item.detail?.via === 'string' && byKey.has(item.detail.via as string))
  const outer = new Map<string, string>()
  for (const item of viaContents) {
    const inner = byKey.get(item.detail!.via as string)!
    if (inner !== item.infraId && !outer.has(inner)) outer.set(inner, item.infraId)
  }
  const shown = new Set<string>()
  for (const system of placed) {
    for (let host: string | undefined = system.hostRefId!; host && !shown.has(host); host = outer.get(host)) shown.add(host)
  }
  return {
    infraNodes: [...shown].map(id => hosts.get(id)!),
    infraContents: viaContents.filter(item => shown.has(item.infraId)),
    dependencies: placed.map(system => ({
      id: `review-host:${system.nodeId}`, workspaceId, src: system.nodeId, dst: system.hostRefId!,
      srcType: 'system', dstType: 'infra', dependencyType: 'DEPLOYS_TO', weight: 1, createdBy: 'agent', status: 'confirmed',
    })),
    /** Each shown host's enclosing platform (Docker's Railway). */
    outer: new Map([...outer].filter(([inner, enclosing]) => shown.has(inner) && shown.has(enclosing))),
  }
}

/** One row of the review list: a host frame or a proposed system. */
export type ReviewRow<System> =
  | { kind: 'host'; key: string; host: DbInfraNode; depth: number; childCount: number }
  | { kind: 'system'; key: string; node: System; depth: number; childCount: number }

/**
 * The review list as the canvas draws it: hosts hold the hosts they run and
 * the top-level systems placed on them, and everything else follows. Rows a
 * reviewer has not expanded hide what they hold.
 */
export function reviewRows<System extends { systemKey: string; name: string; hostRefId?: string | null; parentRefType: string; decision: string; children: System[] }>(
  roots: readonly System[], hosting: { infraNodes: readonly DbInfraNode[]; outer: ReadonlyMap<string, string> },
  expanded: ReadonlySet<string>,
): ReviewRow<System>[] {
  const shown = new Map(hosting.infraNodes.map(host => [host.id, host]))
  const hostOf = (system: System) => system.parentRefType === 'scope' && system.decision !== 'rejected'
    && system.hostRefId && shown.has(system.hostRefId) ? system.hostRefId : null
  const innerHosts = new Map<string, DbInfraNode[]>()
  const outerHosts: DbInfraNode[] = []
  for (const host of shown.values()) {
    const enclosing = hosting.outer.get(host.id)
    if (enclosing) innerHosts.set(enclosing, [...(innerHosts.get(enclosing) ?? []), host])
    else outerHosts.push(host)
  }
  const hostedSystems = new Map<string, System[]>()
  const loose: System[] = []
  for (const root of roots) {
    const host = hostOf(root)
    if (host) hostedSystems.set(host, [...(hostedSystems.get(host) ?? []), root])
    else loose.push(root)
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)
  const rows: ReviewRow<System>[] = []
  const walkSystem = (node: System, depth: number) => {
    const key = node.systemKey
    rows.push({ kind: 'system', key, node, depth, childCount: node.children.length })
    if (expanded.has(key)) for (const child of node.children) walkSystem(child, depth + 1)
  }
  const walkHost = (host: DbInfraNode, depth: number) => {
    const key = `host:${host.id}`
    const hosts = [...(innerHosts.get(host.id) ?? [])].sort(byName)
    const systems = hostedSystems.get(host.id) ?? []
    rows.push({ kind: 'host', key, host, depth, childCount: hosts.length + systems.length })
    if (!expanded.has(key)) return
    for (const inner of hosts) walkHost(inner, depth + 1)
    for (const system of systems) walkSystem(system, depth + 1)
  }
  for (const host of outerHosts.sort(byName)) walkHost(host, 0)
  for (const system of loose) walkSystem(system, 0)
  return rows
}
