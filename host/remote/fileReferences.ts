/**
 * Which project files an agent's reply names (WORK.md `mobile-file-links`).
 * A phone holds no file index, and a project's whole list of paths is too
 * much to send it, so the host reads the index from archd and answers only
 * with the indexed paths a reply's words resolve to. The phone then links
 * them with the desktop's own rule (remarkCodeReferences), given just those.
 */
import { codeReferenceFromHref, codeReferenceFromText } from '../../src/shared/codeReference.ts'
import { normalizeAgentText } from '../../src/shared/agentMessageFormat.ts'
import type { ArchdCall } from '../engines/deliveryEngine.ts'

/** How long a project's index is reused before archd is asked again. */
const INDEX_MS = 30_000
/** Most paths one reply may resolve to. */
const MAX_PATHS = 500

/** Anything a path could be written as: a word with a dot and an extension, with or without a location after it. */
const CANDIDATE = /[^\s`'"<>[\]{}|*,;!?]+\.[A-Za-z0-9]+(?:(?:#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)|(?::\d+(?::\d+)?(?:[-–]\d+(?::\d+)?)?)|(?:\(\d+(?:,\s*\d+)?\)))?/g
/** A Markdown link's target. */
const LINK = /\]\(\s*<?([^)\s>]+)>?/g

export class FileReferences {
  private readonly archd: ArchdCall
  private readonly now: () => number
  private readonly indexes = new Map<string, { at: number; paths: Promise<ReadonlySet<string>> }>()

  constructor(archd: ArchdCall, now: () => number = Date.now) {
    this.archd = archd
    this.now = now
  }

  /** The indexed paths a reply names; `rootPath` is where its agent worked, so absolute paths there count. */
  async resolve(workspaceId: string, text: string, rootPath?: string): Promise<string[]> {
    const index = await this.index(workspaceId)
    if (!index.size) return []
    const normalized = normalizeAgentText(text, rootPath)
    const found = new Set<string>()
    const add = (reference: { relPath: string } | null) => { if (reference && found.size < MAX_PATHS) found.add(reference.relPath) }
    for (const match of normalized.matchAll(LINK)) add(codeReferenceFromHref(match[1], index, rootPath))
    for (const match of normalized.matchAll(CANDIDATE)) {
      const word = match[0].replace(/^[(@]+|[).:]+$/g, '')
      add(codeReferenceFromText(word, index, rootPath) ?? codeReferenceFromText(match[0], index, rootPath))
    }
    return [...found]
  }

  private index(workspaceId: string): Promise<ReadonlySet<string>> {
    const cached = this.indexes.get(workspaceId)
    if (cached && this.now() - cached.at < INDEX_MS) return cached.paths
    const paths = this.archd(`/api/snapshot/${encodeURIComponent(workspaceId)}`).then(response => {
      const files = response.status === 200 && Array.isArray(response.body?.files) ? response.body.files : []
      return new Set<string>(files.flatMap((file: { relPath?: unknown }) => (typeof file?.relPath === 'string' ? [file.relPath.replace(/\\/g, '/')] : [])))
    }, () => new Set<string>())
    this.indexes.set(workspaceId, { at: this.now(), paths })
    return paths
  }
}
