/**
 * The infra service catalog as an agent reads it (get_architecture scope
 * "infra_catalog").
 *
 * The registry holds every service Ambio knows, with its detection
 * signatures, brand and profile fields: about 150 KB that an agent adding one
 * node does not need. Without a query this returns the roles (what each is,
 * which relationships it takes, its generic ids); with one, the few services
 * that match it, one line each.
 */

export interface CatalogService {
  id: string
  name: string
  category: string
  subtype?: string
  provider?: string
  detect?: { packages?: Record<string, string[]>; sdks?: Record<string, string[]> }
}

export interface CatalogCategory {
  id: string
  edgeKinds?: string[]
}

export interface CatalogInput {
  categories: CatalogCategory[]
  services: CatalogService[]
  query?: string
  limit?: number
}

const DEFAULT_LIMIT = 15

function serviceLine(s: CatalogService): string {
  return `${s.id}  ${s.name} (${s.category}${s.subtype ? `/${s.subtype}` : ''})`
}

function packagesOf(s: CatalogService): string[] {
  const out: string[] = []
  for (const group of [s.detect?.packages, s.detect?.sdks]) {
    for (const names of Object.values(group ?? {})) out.push(...names)
  }
  return out.map(name => name.toLowerCase())
}

/** Higher is better; 0 is no match. */
function score(s: CatalogService, query: string): number {
  const id = s.id.toLowerCase()
  const name = s.name.toLowerCase()
  if (id === query || name === query) return 6
  const slug = id.split('/').pop() ?? id
  if (slug === query || s.provider?.toLowerCase() === query) return 5
  if (s.category === query || s.subtype?.toLowerCase() === query) return 4
  if (name.split(/[^a-z0-9]+/).some(word => word.startsWith(query)) || slug.startsWith(query)) return 3
  if (id.includes(query) || name.includes(query)) return 2
  if (packagesOf(s).some(pkg => pkg === query || pkg.split(/[/@.:-]/).includes(query))) return 1
  return 0
}

/** Services that match a query, best first. Every word must match. */
export function matchServices(services: CatalogService[], query: string): CatalogService[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const scored: Array<{ s: CatalogService; score: number }> = []
  for (const s of services) {
    let total = 0
    for (const word of words) {
      const each = score(s, word)
      if (each === 0) { total = 0; break }
      total += each
    }
    if (total > 0) scored.push({ s, score: total })
  }
  // A generic id is the fallback for its role, so it ranks after the products.
  const generic = (s: CatalogService) => s.id.startsWith('generic/') ? 1 : 0
  scored.sort((a, b) => b.score - a.score || generic(a.s) - generic(b.s) || a.s.id.localeCompare(b.s.id))
  return scored.map(entry => entry.s)
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const current = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = current
    }
  }
  return row[b.length]
}

/** Up to three ids close to one that does not exist, for an error message. */
export function nearestServices(services: CatalogService[], id: string): string[] {
  const query = id.toLowerCase()
  const matched = matchServices(services, query.split('/').pop() ?? query)
  if (matched.length > 0) return matched.slice(0, 3).map(s => s.id)
  return services
    .map(s => ({ id: s.id, d: Math.min(distance(query, s.id.toLowerCase()), distance(query, s.name.toLowerCase())) }))
    .sort((a, b) => a.d - b.d || a.id.localeCompare(b.id))
    .slice(0, 3)
    .map(entry => entry.id)
}

export function infraCatalog(input: CatalogInput): string {
  const query = input.query?.trim() ?? ''
  if (!query) {
    const lines = ['Roles. Pass query (a product, package or role, e.g. "postgres", "stripe", "queue") to list its services; use a generic id when no product fits.']
    for (const category of input.categories) {
      const inRole = input.services.filter(s => s.category === category.id)
      const generic = inRole.filter(s => s.id.startsWith('generic/')).map(s => s.id)
      const kinds = category.edgeKinds?.length ? ` kinds: ${category.edgeKinds.join(' ')}` : ''
      lines.push(`${category.id}  ${inRole.length} services${generic.length ? `; generic: ${generic.join(', ')}` : ''}${kinds}`)
    }
    return lines.join('\n')
  }
  const limit = Math.max(1, Math.floor(input.limit ?? DEFAULT_LIMIT))
  const matched = matchServices(input.services, query)
  if (matched.length === 0) {
    const near = nearestServices(input.services, query)
    return `No service matches "${query}". Closest: ${near.join(', ')}. Without a query this lists the roles and their generic ids.`
  }
  const shown = matched.slice(0, limit)
  const header = matched.length > shown.length
    ? `${shown.length} of ${matched.length} services matching "${query}" (raise limit or narrow the query for more):`
    : `${matched.length} service${matched.length === 1 ? '' : 's'} matching "${query}":`
  const generics = input.services.filter(s => s.id.startsWith('generic/'))
  const fallback = [...new Set(shown.map(s => {
    const inRole = generics.filter(g => g.category === s.category)
    return (inRole.find(g => g.subtype === s.subtype) ?? inRole.find(g => !g.subtype) ?? inRole[0])?.id
  }))].filter((id): id is string => !!id && !shown.some(s => s.id === id))
  const lines = [header, ...shown.map(serviceLine)]
  if (fallback.length) lines.push(`When none of these is it: ${fallback.join(', ')}`)
  return lines.join('\n')
}
