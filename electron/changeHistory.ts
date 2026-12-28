import fs from 'node:fs'
import os from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { ChangedFile, HistoryCommit, HistoryConversation, HistoryEntry, HistoryFileVersions, HistoryList, HistorySource, HistoryTurn, HistoryWorking, TurnOutcome } from '../src/shared/changeHistory.ts'

/**
 * The record behind Review Changes: each agent turn Ambio runs, with the
 * checkout as it was when the turn started and ended.
 *
 * The snapshot is the whole working tree, written as a Git tree through a
 * private copy of the index, so the person's staging area, stash and branches
 * are untouched, and an edit made by a script or the shell is caught the same
 * as one made by an edit tool. Each turn keeps one ref, refs/ambio/history/<id>,
 * so Git keeps both trees until the turn leaves the history.
 */

/** As long as archd keeps the map's journal: past this a turn has no map half. */
export const HISTORY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const MAX_TURNS = 500
const MAX_COMMITS = 40
/** Larger files are listed but not shown. */
const MAX_VERSION_BYTES = 4 << 20
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const IDENTITY = { GIT_AUTHOR_NAME: 'Ambio', GIT_AUTHOR_EMAIL: 'ambio@localhost', GIT_COMMITTER_NAME: 'Ambio', GIT_COMMITTER_EMAIL: 'ambio@localhost' }

interface GitResult { code: number; stdout: Buffer; stderr: string }

function git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<GitResult> {
  return new Promise(done => {
    execFile('git', ['-C', cwd, '-c', 'core.quotePath=false', '-c', 'core.safecrlf=false', ...args], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...env },
      encoding: 'buffer', maxBuffer: 256 << 20, windowsHide: true, timeout: 120_000,
    }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0
      done({ code, stdout: stdout as Buffer, stderr: String(stderr ?? '') })
    })
  })
}

const text = (result: GitResult) => result.stdout.toString('utf8').trim()

async function gitOk(cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
  const result = await git(cwd, args, env)
  if (result.code !== 0) throw new Error(result.stderr.trim() || `git ${args[0]} failed`)
  return text(result)
}

/** The checkout's working tree as a Git tree, or null when it is not a repository. */
export async function snapshotTree(root: string): Promise<string | null> {
  const top = await git(root, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0) return null
  const topLevel = text(top)
  const indexPath = resolve(root, await gitOk(root, ['rev-parse', '--git-path', 'index']))
  const scratch = join(os.tmpdir(), `ambio-index-${randomUUID()}`)
  try {
    // A copy of the real index keeps its stat cache, so only changed files are read.
    if (fs.existsSync(indexPath)) fs.copyFileSync(indexPath, scratch)
    const env = { GIT_INDEX_FILE: scratch }
    await gitOk(topLevel, ['add', '--all', '--', '.'], env)
    return await gitOk(topLevel, ['write-tree'], env)
  } finally {
    fs.rmSync(scratch, { force: true })
  }
}

async function commitTree(root: string, tree: string, message: string, parent?: string): Promise<string> {
  return gitOk(root, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message], IDENTITY)
}

const historyRef = (id: string) => `refs/ambio/history/${id}`

function parseNameStatus(output: string): Map<string, { status: ChangedFile['status']; previousPath?: string }> {
  const parts = output.split('\0')
  const statuses = new Map<string, { status: ChangedFile['status']; previousPath?: string }>()
  for (let index = 0; index < parts.length;) {
    const code = parts[index++]
    if (!code) continue
    if (code.startsWith('R') || code.startsWith('C')) {
      const previousPath = parts[index++]; const path = parts[index++]
      if (path) statuses.set(path, code.startsWith('R') ? { status: 'renamed', previousPath } : { status: 'added' })
    } else {
      const path = parts[index++]
      if (path) statuses.set(path, { status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified' })
    }
  }
  return statuses
}

function parseNumstat(output: string): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const parts = output.split('\0')
  const counts = new Map<string, { additions: number; deletions: number; binary: boolean }>()
  for (let index = 0; index < parts.length;) {
    const record = parts[index++]
    if (!record) continue
    const [added, deleted, path] = record.split('\t')
    let file = path
    // A rename's counts come before an empty path, then the old and new paths.
    if (path === '') { index++; file = parts[index++] }
    if (!file) continue
    const binary = added === '-' && deleted === '-'
    counts.set(file, { additions: binary ? 0 : Number(added) || 0, deletions: binary ? 0 : Number(deleted) || 0, binary })
  }
  return counts
}

/** The files that differ between two trees or commits, relative to the checkout. */
export async function changedFiles(root: string, from: string, to: string): Promise<ChangedFile[]> {
  const common = ['diff', '--no-color', '--no-ext-diff', '-M', '--relative', '-z']
  const [names, numbers] = await Promise.all([
    gitOk(root, [...common, '--name-status', from, to]),
    gitOk(root, [...common, '--numstat', from, to]),
  ])
  const counts = parseNumstat(numbers)
  return [...parseNameStatus(names)].map(([path, change]) => {
    const count = counts.get(path) ?? { additions: 0, deletions: 0, binary: false }
    return { path, ...(change.previousPath ? { previousPath: change.previousPath } : {}), status: change.status, additions: count.additions, deletions: count.deletions, ...(count.binary ? { binary: true } : {}) }
  }).sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * A conversation's two ends: the checkout before its earliest kept turn, and
 * after its latest, or none while that turn still runs (the checkout now).
 */
function conversationSpan(turns: HistoryTurn[]): { before?: string; after?: string; running: boolean } {
  const last = turns[turns.length - 1]
  const running = last?.outcome === 'running'
  const before = turns.find(turn => turn.before)?.before
  return { ...(before ? { before } : {}), ...(!running && last?.after ? { after: last.after } : {}), running }
}

const sameRoot = (a: string, b: string) => {
  const canonical = (path: string) => { try { return fs.realpathSync(path) } catch { return resolve(path) } }
  const left = canonical(a); const right = canonical(b)
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

interface LiveTurn { workspaceId: string; conversationId: string; rootPath: string; before?: string; counting: Promise<unknown> }
export interface CountedFile { path: string; added: number; removed: number }

/** More files than this in one step are not counted one by one. */
const MAX_COUNTED = 120

async function countFiles(root: string, before: string, files: ReadonlyArray<{ path: string; loose?: true }>): Promise<CountedFile[] | undefined> {
  const specs = [...new Set(files.flatMap(({ path, loose }) => {
    const inside = (isAbsolute(path) ? relative(root, path) : path).replace(/\\/g, '/').replace(/^\.\//, '')
    if (!inside || inside.startsWith('../') || isAbsolute(inside)) return []
    return [`:(literal)${inside}`, ...(/[*?]/.test(inside) ? [`:(glob)${inside}`] : []), ...(loose ? [`:(glob)**/${inside}`] : [])]
  }))]
  if (!specs.length || specs.length > MAX_COUNTED * 3) return undefined
  const paths = (await gitOk(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate', '--', ...specs])).split('\0').filter(Boolean)
  if (!paths.length) return []
  if (paths.length > MAX_COUNTED) return undefined
  const indexPath = resolve(root, await gitOk(root, ['rev-parse', '--git-path', 'index']))
  const scratch = join(os.tmpdir(), `ambio-index-${randomUUID()}`)
  try {
    if (fs.existsSync(indexPath)) fs.copyFileSync(indexPath, scratch)
    const env = { GIT_INDEX_FILE: scratch }
    await gitOk(root, ['update-index', '--add', '--remove', '--', ...paths], env)
    const numbers = parseNumstat(await gitOk(root, ['diff', '--cached', '--no-color', '--no-ext-diff', '--no-renames', '--relative', '--numstat', '-z', before, '--', ...paths.map(path => `:(literal)${path}`)], env))
    return [...numbers].map(([path, count]) => ({ path, added: count.additions, removed: count.deletions }))
  } finally {
    fs.rmSync(scratch, { force: true })
  }
}

export interface TurnStart {
  workspaceId: string
  rootPath: string
  conversationId: string
  title: string
  agent: string
  model?: string
  ownCheckout?: boolean
}

export interface ChangeHistoryOptions {
  /** Saves the map as it is now and says when (archd's /api/history/mark). */
  markMap?: (workspaceId: string, rootPath: string) => Promise<number | undefined>
  /** How long to let the map catch up with the turn's last edits before saving it. */
  settleMs?: number
  /** A turn started or ended: Review Changes, if open, reads the history again. */
  onChange?: (workspaceId: string) => void
  /** What the conversation's agent named it, when it did; otherwise its first request is its title. */
  title?: (workspaceId: string, conversationId: string) => string | undefined
}

export class ChangeHistory {
  private readonly writing = new Map<string, Promise<unknown>>()
  /** Turns started in this process; any other turn still running was cut off by a restart. */
  private readonly live = new Map<string, LiveTurn>()
  private readonly directory: string
  private readonly options: ChangeHistoryOptions
  constructor(directory: string, options: ChangeHistoryOptions = {}) {
    this.directory = directory
    this.options = options
  }

  private file(workspaceId: string) { return join(this.directory, `${workspaceId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`) }

  private read(workspaceId: string): HistoryTurn[] {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file(workspaceId), 'utf8')) as { turns?: HistoryTurn[] }
      return Array.isArray(saved.turns) ? saved.turns.filter(turn => turn?.workspaceId === workspaceId) : []
    } catch { return [] }
  }

  private write(workspaceId: string, turns: HistoryTurn[]) {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const file = this.file(workspaceId)
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ turns }), { mode: 0o600 })
    fs.renameSync(`${file}.tmp`, file)
  }

  /** Changes one workspace's record, one change at a time. */
  private update<T>(workspaceId: string, change: (turns: HistoryTurn[]) => Promise<T> | T): Promise<T> {
    const prior = this.writing.get(workspaceId) ?? Promise.resolve()
    const next = prior.catch(() => {}).then(async () => {
      const turns = this.read(workspaceId)
      const result = await change(turns)
      this.write(workspaceId, turns)
      return result
    })
    this.writing.set(workspaceId, next)
    return next
  }

  /** Snapshot the checkout before an agent starts. Never throws: a turn runs whether or not it can be recorded. */
  async begin(start: TurnStart): Promise<string | undefined> {
    try {
      const id = randomUUID()
      const startedAt = Date.now()
      const [tree, mapSince] = await Promise.all([
        snapshotTree(start.rootPath).catch(() => null),
        this.options.markMap?.(start.workspaceId, start.rootPath).catch(() => undefined),
      ])
      let before: string | undefined
      if (tree) {
        before = await commitTree(start.rootPath, tree, 'Ambio: checkout before an agent turn')
        await gitOk(start.rootPath, ['update-ref', historyRef(id), before])
      }
      const turn: HistoryTurn = {
        kind: 'turn', id, workspaceId: start.workspaceId, rootPath: start.rootPath, conversationId: start.conversationId,
        title: start.title.trim().split('\n')[0].slice(0, 200), agent: start.agent, ...(start.model ? { model: start.model } : {}),
        startedAt, outcome: 'running', ...(mapSince ? { mapSince } : {}), ...(before ? { before } : {}), files: [],
        ...(start.ownCheckout ? { ownCheckout: true } : {}),
      }
      this.live.set(id, { conversationId: start.conversationId, workspaceId: start.workspaceId, rootPath: start.rootPath, ...(before ? { before } : {}), counting: Promise.resolve() })
      await this.update(start.workspaceId, turns => { turns.push(turn); this.prune(turns) })
      this.options.onChange?.(start.workspaceId)
      return id
    } catch { return undefined }
  }

  /**
   * What a running turn has really changed in the files a step named, against
   * the checkout as the turn began: a command's edits are counted like an edit
   * tool's, and a file it left alone is not listed. Undefined when there is
   * nothing to compare with (no repository, no such turn).
   */
  counts(workspaceId: string, conversationId: string, files: ReadonlyArray<{ path: string; loose?: true }>): Promise<CountedFile[] | undefined> {
    const turn = [...this.live.values()].findLast(item => item.workspaceId === workspaceId && item.conversationId === conversationId)
    if (!turn?.before) return Promise.resolve(undefined)
    // One at a time: a run of quick edits must not become a pile of Git processes.
    const next = turn.counting.then(() => countFiles(turn.rootPath, turn.before!, files)).catch(() => undefined)
    turn.counting = next
    return next
  }

  /** Snapshot the checkout after the turn, and keep what it changed. */
  async end(workspaceId: string, id: string | undefined, outcome: Exclude<TurnOutcome, 'running'>): Promise<void> {
    if (!id) return
    this.live.delete(id)
    try {
      const turn = this.read(workspaceId).find(item => item.id === id)
      if (!turn || turn.outcome !== 'running') return
      const endedAt = Date.now()
      const finished = await this.finish(turn, outcome, endedAt)
      await this.update(workspaceId, turns => {
        const index = turns.findIndex(item => item.id === id)
        if (index >= 0) turns[index] = { ...turns[index], ...finished }
      })
      this.options.onChange?.(workspaceId)
      if (this.options.markMap) {
        // The map follows the files a moment later; save it once it has caught up.
        await new Promise(done => setTimeout(done, this.options.settleMs ?? 3000))
        const mapUntil = await this.options.markMap(workspaceId, turn.rootPath).catch(() => undefined)
        if (mapUntil) await this.update(workspaceId, turns => {
          const index = turns.findIndex(item => item.id === id)
          if (index >= 0) turns[index] = { ...turns[index], mapUntil }
        })
        if (mapUntil) this.options.onChange?.(workspaceId)
      }
    } catch { /* the turn stays as it was recorded */ }
  }

  private async finish(turn: HistoryTurn, outcome: TurnOutcome, endedAt: number): Promise<Partial<HistoryTurn>> {
    const finished: Partial<HistoryTurn> = { outcome, endedAt }
    if (!turn.before || !fs.existsSync(turn.rootPath)) return finished
    const tree = await snapshotTree(turn.rootPath).catch(() => null)
    if (!tree) return finished
    const after = await commitTree(turn.rootPath, tree, 'Ambio: checkout after an agent turn', turn.before)
    await gitOk(turn.rootPath, ['update-ref', historyRef(turn.id), after])
    return { ...finished, after, files: await changedFiles(turn.rootPath, turn.before, after) }
  }

  /** Drops turns past the history's horizon, and the refs that kept their trees. */
  private prune(turns: HistoryTurn[]) {
    const horizon = Date.now() - HISTORY_RETENTION_MS
    const keep = turns.filter(turn => turn.startedAt >= horizon).slice(-MAX_TURNS)
    for (const turn of turns) {
      if (keep.includes(turn) || !turn.before || !fs.existsSync(turn.rootPath)) continue
      void git(turn.rootPath, ['update-ref', '-d', historyRef(turn.id)])
    }
    turns.splice(0, turns.length, ...keep)
  }

  /** Turns that were running when Ambio last closed end now, with what they had changed by then. */
  private async recover(workspaceId: string, turns: HistoryTurn[]) {
    const cut = turns.filter(turn => turn.outcome === 'running' && !this.live.has(turn.id))
    if (!cut.length) return
    const finished = new Map<string, Partial<HistoryTurn>>()
    for (const turn of cut) finished.set(turn.id, await this.finish(turn, 'interrupted', turn.endedAt ?? Date.now()).catch(() => ({ outcome: 'interrupted' as const })))
    await this.update(workspaceId, current => {
      for (let index = 0; index < current.length; index++) {
        const change = finished.get(current[index].id)
        if (change && current[index].outcome === 'running') current[index] = { ...current[index], ...change }
      }
    })
  }

  /** Everything that changed in a checkout, newest first. */
  async list(workspaceId: string, rootPath: string): Promise<HistoryList> {
    await this.recover(workspaceId, this.read(workspaceId))
    const turns = this.read(workspaceId).filter(turn => sameRoot(turn.rootPath, rootPath))
    const isGit = (await git(rootPath, ['rev-parse', '--is-inside-work-tree'])).code === 0
    const entries: HistoryEntry[] = await this.conversations(turns, isGit)
    if (isGit) {
      const [commits, working] = await Promise.all([this.commits(rootPath, turns).catch(() => []), this.working(rootPath, turns).catch(() => null)])
      entries.push(...commits)
      if (working) entries.push(working)
    }
    const at = (entry: HistoryEntry) => entry.kind === 'conversation' ? entry.lastAt : entry.kind === 'commit' ? entry.at : Number.MAX_SAFE_INTEGER
    return { git: isGit, rootPath, entries: entries.sort((a, b) => at(b) - at(a)) }
  }

  /**
   * One conversation's net change, wherever its turns worked (the project's
   * folder or a worktree): the same entry Review Changes lists for it.
   */
  async conversation(workspaceId: string, conversationId: string): Promise<HistoryConversation | undefined> {
    await this.recover(workspaceId, this.read(workspaceId))
    const turns = this.read(workspaceId).filter(turn => turn.conversationId === conversationId)
    if (!turns.length) return undefined
    const last = turns.reduce((latest, turn) => (turn.startedAt > latest.startedAt ? turn : latest))
    const isGit = (await git(last.rootPath, ['rev-parse', '--is-inside-work-tree'])).code === 0
    return (await this.conversations(turns, isGit))[0]
  }

  /**
   * Each conversation's turns as one entry, compared from before its first
   * turn to after its latest (or the checkout now, while one runs): a file a
   * turn wrote and a later turn put back is not listed.
   */
  private async conversations(turns: HistoryTurn[], isGit: boolean): Promise<HistoryConversation[]> {
    const byConversation = new Map<string, HistoryTurn[]>()
    for (const turn of [...turns].sort((a, b) => a.startedAt - b.startedAt)) {
      const group = byConversation.get(turn.conversationId)
      if (group) group.push(turn)
      else byConversation.set(turn.conversationId, [turn])
    }
    return Promise.all([...byConversation.values()].map(async group => {
      const first = group[0]
      const last = group[group.length - 1]
      const span = conversationSpan(group)
      let files: ChangedFile[] = []
      if (isGit && span.before) {
        const to = span.after ?? (span.running ? await snapshotTree(last.rootPath).catch(() => null) : null)
        if (to) files = await changedFiles(last.rootPath, span.before, to).catch(() => [])
      }
      return {
        kind: 'conversation', id: first.conversationId, workspaceId: first.workspaceId, rootPath: last.rootPath,
        title: this.options.title?.(first.workspaceId, first.conversationId) || first.title, agent: last.agent, ...(last.model ? { model: last.model } : {}),
        startedAt: first.startedAt, lastAt: last.startedAt, ...(last.endedAt ? { endedAt: last.endedAt } : {}),
        outcome: last.outcome, turns: group.length,
        ...(first.mapSince ? { mapSince: first.mapSince } : {}), ...(last.mapUntil ? { mapUntil: last.mapUntil } : {}),
        ...(span.before ? { before: span.before } : {}), ...(span.after ? { after: span.after } : {}),
        files, ...(group.some(turn => turn.ownCheckout) ? { ownCheckout: true } : {}),
      } satisfies HistoryConversation
    }))
  }

  /** Recent commits on the checkout's branch, but not those an agent made during a turn: the turn shows them. */
  private async commits(rootPath: string, turns: HistoryTurn[]): Promise<HistoryCommit[]> {
    const log = await git(rootPath, ['log', `-n${MAX_COMMITS + 1}`, '--first-parent', '--format=%H%x1f%ct%x1f%an%x1f%s%x1e', '--', '.'])
    if (log.code !== 0) return []
    const rows = log.stdout.toString('utf8').split('\x1e').map(row => row.trim()).filter(Boolean).map(row => {
      const [id, seconds, author, subject] = row.split('\x1f')
      return { id, at: Number(seconds) * 1000, author, subject }
    })
    const commits: HistoryCommit[] = rows.slice(0, MAX_COMMITS).map((row, index) => ({
      kind: 'commit', id: row.id, subject: row.subject, author: row.author, at: row.at,
      ...(rows[index + 1] ? { parentAt: rows[index + 1].at } : {}),
    }))
    const during = (at: number) => turns.some(turn => at >= turn.startedAt - 1000 && at <= (turn.endedAt ?? Date.now()) + 1000)
    return commits.filter(commit => !during(commit.at))
  }

  /**
   * What uncommitted work is compared with: the last commit, or the checkout as
   * the last agent turn left it when that turn ended after the commit, so a
   * turn's changes are listed once, under the turn.
   */
  private async workingBase(rootPath: string, turns: HistoryTurn[]): Promise<{ rev: string | null; since: number; afterTurn?: true }> {
    const head = await git(rootPath, ['log', '-1', '--format=%H%x1f%ct'])
    const [sha, seconds] = text(head).split('\x1f')
    const commit = { rev: head.code === 0 && sha ? sha : null, since: head.code === 0 && seconds ? Number(seconds) * 1000 : 0 }
    const last = turns.filter(turn => turn.after && turn.endedAt && turn.outcome !== 'running' && turn.endedAt > commit.since && sameRoot(turn.rootPath, rootPath))
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0]
    return last?.after && last.endedAt ? { rev: last.after, since: last.endedAt, afterTurn: true } : commit
  }

  /** What is not committed yet and no turn accounts for, staged or not, untracked files included. */
  private async working(rootPath: string, turns: HistoryTurn[]): Promise<HistoryWorking | null> {
    const tree = await snapshotTree(rootPath)
    if (!tree) return null
    const base = await this.workingBase(rootPath, turns)
    const files = await changedFiles(rootPath, base.rev ?? EMPTY_TREE, tree)
    return { kind: 'working', id: 'working', since: base.since, files, ...(base.afterTurn ? { afterTurn: true } : {}) }
  }

  /** The files a commit changed; turns and uncommitted work carry theirs in the list. */
  async files(rootPath: string, source: HistorySource): Promise<ChangedFile[]> {
    if (source.kind !== 'commit' || !/^[0-9a-f]{7,64}$/.test(source.id)) return []
    const parent = await git(rootPath, ['rev-parse', '-q', '--verify', `${source.id}^`])
    return changedFiles(rootPath, parent.code === 0 ? text(parent) : EMPTY_TREE, source.id)
  }

  /** One file's two sides, for the diff tab. */
  async versions(workspaceId: string, rootPath: string, source: HistorySource, path: string, previousPath?: string): Promise<HistoryFileVersions> {
    if (!path || path.split(/[\\/]/).includes('..') || (previousPath && previousPath.split(/[\\/]/).includes('..'))) throw new Error('Invalid path.')
    let from: string | null; let to: string | null
    let live = false
    if (source.kind === 'conversation') {
      const group = this.read(workspaceId).filter(item => item.conversationId === source.id).sort((a, b) => a.startedAt - b.startedAt)
      const span = conversationSpan(group)
      if (!span.before) throw new Error('This conversation kept no copy of the code.')
      rootPath = group[group.length - 1].rootPath
      from = span.before; to = span.after ?? null; live = !to
    } else if (source.kind === 'turn') {
      const turn = this.read(workspaceId).find(item => item.id === source.id)
      if (!turn?.before) throw new Error('This turn kept no copy of the code.')
      rootPath = turn.rootPath
      from = turn.before; to = turn.after ?? null; live = !to
    } else if (source.kind === 'commit') {
      if (!/^[0-9a-f]{7,64}$/.test(source.id)) throw new Error('Invalid commit.')
      const parent = await git(rootPath, ['rev-parse', '-q', '--verify', `${source.id}^`])
      from = parent.code === 0 ? text(parent) : null; to = source.id
    } else {
      from = (await this.workingBase(rootPath, this.read(workspaceId))).rev; to = null
    }
    const blob = async (rev: string | null, file: string): Promise<Buffer | null> => {
      if (!rev) return null
      // Through the checkout's filters (line endings), so both sides read as the file on disk does.
      const shown = await git(rootPath, ['cat-file', '--filters', `${rev}:./${file}`])
      return shown.code === 0 ? shown.stdout : null
    }
    const disk = (file: string): Buffer | null => {
      const absolute = resolve(rootPath, file)
      if (!absolute.startsWith(resolve(rootPath) + sep)) return null
      try { return fs.statSync(absolute).isFile() ? fs.readFileSync(absolute) : null } catch { return null }
    }
    const before = await blob(from, previousPath ?? path)
    // A turn that is still running is compared with the checkout as it is now.
    const after = source.kind === 'working' || live ? disk(path) : await blob(to, path)
    const tooLarge = (before?.length ?? 0) > MAX_VERSION_BYTES || (after?.length ?? 0) > MAX_VERSION_BYTES
    const binary = [before, after].some(side => side && side.subarray(0, 8000).includes(0))
    if (tooLarge || binary) return { path, before: null, after: null, ...(binary ? { binary: true } : {}), ...(tooLarge ? { tooLarge: true } : {}) }
    return { path, before: before?.toString('utf8') ?? null, after: after?.toString('utf8') ?? null }
  }
}
