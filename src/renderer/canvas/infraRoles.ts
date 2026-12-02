/**
 * Words for the infra layer, shared by the tray, the inspector and the canvas
 * so a role reads the same wherever it appears (docs/INFRA.md "Roles").
 */

/**
 * Whether a piece of infrastructure holds the code it runs, and so is a frame
 * on the map: Lambda, a container, Vercel. A gateway is the same role in the
 * registry but only routes requests to a host; nothing runs on it, so it is
 * listed with the services and never drawn as a frame.
 */
export const holdsSystems = (node: { category: string; subtype?: string | null }) =>
  node.category === 'platform' && node.subtype !== 'gateway'

/** The role as a person reads it: a gateway is a gateway, not hosting. */
export const roleLabel = (node: { category: string; subtype?: string | null }) =>
  node.category === 'platform' && node.subtype === 'gateway' ? 'Gateway' : ROLE_LABEL[node.category] ?? node.category

export const ROLE_LABEL: Record<string, string> = {
  database: 'Database',
  cache: 'Cache',
  queue: 'Queue',
  storage: 'Storage',
  search: 'Search',
  llm: 'LLM',
  api: 'External API',
  auth: 'Auth',
  secrets: 'Secrets',
  platform: 'Hosting',
  observability: 'Observability',
  email: 'Email',
  scheduler: 'Scheduled jobs',
  flags: 'Feature flags',
  realtime: 'Realtime',
}

/** How each implementation kind is said to a person. */
export const IMPLEMENTATION_LABEL: Record<string, string> = {
  'in-process': 'in-process stand-in',
  'local-service': 'local service',
  emulator: 'local emulator',
  vendor: 'vendor SDK',
}

/** Relationship kinds as verbs, for "who touches it". */
export const RELATIONSHIP_LABEL: Record<string, string> = {
  IMPLEMENTS: 'Implemented by',
  USES: 'Used by',
  READS: 'Read by',
  WRITES: 'Written by',
  MIGRATES: 'Migrated by',
  INVALIDATES: 'Invalidated by',
  PUBLISHES: 'Publishers',
  CONSUMES: 'Consumers',
  SUBSCRIBES: 'Subscribers',
  QUERIES: 'Queried by',
  INDEXES: 'Indexed by',
  CALLS: 'Called by',
  HANDLES_WEBHOOK: 'Webhooks handled by',
  AUTHENTICATES_VIA: 'Authenticates',
  PROTECTS: 'Protects',
  DEPLOYS_TO: 'Deploys',
  RUNS_ON: 'Runs',
  REPORTS_TO: 'Reports from',
  CAPTURES: 'Errors captured by',
  SENDS_VIA: 'Mail sent by',
  SCHEDULED_BY: 'Runs on schedule',
  EVALUATES: 'Evaluated by',
}

/** What one file is to an item it touches: "2 writers, 3 readers". */
export const ITEM_ROLE: Record<string, [string, string]> = {
  WRITES: ['writer', 'writers'],
  READS: ['reader', 'readers'],
  MIGRATES: ['migration', 'migrations'],
  INVALIDATES: ['invalidator', 'invalidators'],
  PUBLISHES: ['publisher', 'publishers'],
  CONSUMES: ['consumer', 'consumers'],
  SUBSCRIBES: ['subscriber', 'subscribers'],
}

/** Display order: what fills the role, then who uses it, most specific first. */
export const RELATIONSHIP_ORDER = [
  'IMPLEMENTS', 'WRITES', 'READS', 'MIGRATES', 'INVALIDATES', 'PUBLISHES', 'CONSUMES',
  'SUBSCRIBES', 'CALLS', 'HANDLES_WEBHOOK', 'QUERIES', 'INDEXES', 'SENDS_VIA', 'CAPTURES',
  'REPORTS_TO', 'EVALUATES', 'AUTHENTICATES_VIA', 'PROTECTS', 'SCHEDULED_BY', 'DEPLOYS_TO',
  'RUNS_ON', 'USES',
]

/**
 * The questions a person asks about who touches a resource. The detector's
 * twenty-odd kinds fold into these; an import alone ("uses", "implements")
 * says only that the code is connected.
 */
export const RELATIONSHIP_GROUPS: ReadonlyArray<{ id: string; title: string; kinds: readonly string[] }> = [
  { id: 'data', title: 'Reads or writes its data', kinds: ['WRITES', 'READS', 'MIGRATES', 'INVALIDATES', 'QUERIES', 'INDEXES'] },
  { id: 'messages', title: 'Sends or receives messages', kinds: ['PUBLISHES', 'CONSUMES', 'SUBSCRIBES', 'SENDS_VIA', 'HANDLES_WEBHOOK'] },
  { id: 'calls', title: 'Calls it', kinds: ['CALLS', 'EVALUATES', 'REPORTS_TO', 'CAPTURES'] },
  { id: 'auth', title: 'Signs in with it', kinds: ['AUTHENTICATES_VIA', 'PROTECTS'] },
  { id: 'hosting', title: 'Runs on or deploys to it', kinds: ['RUNS_ON', 'DEPLOYS_TO', 'SCHEDULED_BY'] },
  { id: 'connected', title: 'Connected by an import only', kinds: ['IMPLEMENTS', 'USES'] },
]

/** The group a relationship kind belongs to; an unknown kind counts as connected. */
export function relationshipGroup(kind: string) {
  return RELATIONSHIP_GROUPS.find(group => group.kinds.includes(kind)) ?? RELATIONSHIP_GROUPS[RELATIONSHIP_GROUPS.length - 1]
}

/** One relationship kind as a short verb, beside a file in a group. */
export const RELATIONSHIP_VERB: Record<string, string> = {
  READS: 'reads', WRITES: 'writes', MIGRATES: 'migrates', INVALIDATES: 'invalidates',
  PUBLISHES: 'publishes', CONSUMES: 'consumes', SUBSCRIBES: 'subscribes', QUERIES: 'queries',
  INDEXES: 'indexes', CALLS: 'calls', HANDLES_WEBHOOK: 'handles webhooks', AUTHENTICATES_VIA: 'signs in',
  PROTECTS: 'protects', DEPLOYS_TO: 'deploys', RUNS_ON: 'runs on', REPORTS_TO: 'reports',
  CAPTURES: 'reports errors', SENDS_VIA: 'sends mail', SCHEDULED_BY: 'scheduled', EVALUATES: 'evaluates',
  IMPLEMENTS: 'implements', USES: 'imports',
}

/**
 * "Reads or writes its data, 2 files": what some code does with a resource,
 * in the groups' words. An import counts only when nothing more is known.
 */
export function relationshipSummary(kinds: Iterable<string>, files: number): string {
  const present = new Set([...kinds].map(kind => relationshipGroup(kind).id))
  const specific = RELATIONSHIP_GROUPS.filter(group => group.id !== 'connected' && present.has(group.id))
  const groups = specific.length > 0 ? specific : RELATIONSHIP_GROUPS.filter(group => group.id === 'connected')
  const words = groups.map((group, index) => index === 0 ? group.title : group.title.charAt(0).toLowerCase() + group.title.slice(1))
  return files > 1 ? `${words.join(', ')}, ${files} files` : words.join(', ')
}

export interface DetectedBy {
  evidence?: Array<{ signal: string; ref: string; detail?: string }>
  declaredOnly?: boolean
  /** Which of several nodes of one service this is (one per Dockerfile). */
  instance?: string
}

export function readDetectedBy(raw: unknown): DetectedBy {
  if (!raw) return {}
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) as DetectedBy } catch { return {} }
  }
  return raw as DetectedBy
}

export function fileName(relPath: string): string {
  return relPath.split('/').pop() ?? relPath
}

/**
 * The rest of "boto3 in jobs.py …" for a package detection could not settle:
 * what the file creates when no service fits, its few candidates, or how many
 * there are when listing them would bury the panel.
 */
export function unresolvedText(
  item: { Candidates?: string[] | null; Detail?: string },
  nameOf: (id: string) => string,
): string {
  const candidates = item.Candidates ?? []
  if (candidates.length === 0) return item.Detail ? `${item.Detail}.` : 'names no service Ambio knows.'
  if (candidates.length > 4) return `could be any of ${candidates.length} services; it names none of them.`
  return `could be ${candidates.map(nameOf).join(', ')}.`
}

/** An infra card's authored size. */
export const INFRA_CARD_SIZE = { width: 260, height: 160 }
/** A platform frame's authored size: roomy enough to drop a system into. */
export const PLATFORM_FRAME_SIZE = { width: 480, height: 300 }
