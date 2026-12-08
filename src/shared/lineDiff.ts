/**
 * A line diff for clients without an editor's merge view (the phone): the
 * shortest edit between two versions of a file (Myers' O(ND) algorithm), as
 * hunks with a few lines of context, numbered on both sides. Pure, so any
 * client can run it.
 */

export interface DiffLine {
  kind: 'context' | 'added' | 'removed'
  text: string
  /** The line's number in the old version; absent for an added line. */
  before?: number
  /** The line's number in the new version; absent for a removed line. */
  after?: number
}

export interface DiffHunk {
  lines: DiffLine[]
}

export interface LineDiff {
  hunks: DiffHunk[]
  additions: number
  deletions: number
}

/** Past this many differing lines the two versions are shown as one replaced the other. */
const MAX_EDIT = 4000

const linesOf = (text: string | null) => {
  if (!text) return []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

type Op = 'equal' | 'insert' | 'delete'

/** The edit script between a and b, one op per line, by Myers' greedy algorithm. */
function editScript(a: string[], b: string[]): Op[] {
  // Common ends are not part of the search.
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const head: Op[] = Array(start).fill('equal')
  const tail: Op[] = Array(a.length - endA).fill('equal')
  const x0 = a.slice(start, endA)
  const y0 = b.slice(start, endB)
  const n = x0.length
  const m = y0.length
  if (!n) return [...head, ...Array(m).fill('insert'), ...tail]
  if (!m) return [...head, ...Array(n).fill('delete'), ...tail]

  const max = Math.min(n + m, MAX_EDIT)
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  let found = -1
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1
      let y = x - k
      while (x < n && y < m && x0[x] === y0[y]) { x++; y++ }
      v[offset + k] = x
      if (x >= n && y >= m) { found = d; break }
    }
  }
  // Too different to be worth reading as edits: the new version replaced the old.
  if (found < 0) return [...head, ...Array(n).fill('delete'), ...Array(m).fill('insert'), ...tail]

  const ops: Op[] = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const previous = trace[d]
    const k = x - y
    const down = k === -d || (k !== d && previous[offset + k - 1] < previous[offset + k + 1])
    const prevK = down ? k + 1 : k - 1
    const prevX = previous[offset + prevK]
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) { ops.push('equal'); x--; y-- }
    ops.push(down ? 'insert' : 'delete')
    if (down) y--
    else x--
  }
  while (x > 0 && y > 0) { ops.push('equal'); x--; y-- }
  return [...head, ...ops.reverse(), ...tail]
}

/** The changes from `before` to `after` (null: the file did not exist), with `context` unchanged lines around each. */
export function lineDiff(before: string | null, after: string | null, context = 3): LineDiff {
  const a = linesOf(before)
  const b = linesOf(after)
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  let additions = 0
  let deletions = 0
  for (const op of editScript(a, b)) {
    if (op === 'equal') { lines.push({ kind: 'context', text: a[i], before: ++i, after: ++j }) }
    else if (op === 'delete') { lines.push({ kind: 'removed', text: a[i], before: ++i }); deletions++ }
    else { lines.push({ kind: 'added', text: b[j], after: ++j }); additions++ }
  }
  // Keep each change with `context` lines either side; runs that touch become one hunk.
  const keep = new Uint8Array(lines.length)
  lines.forEach((line, index) => {
    if (line.kind === 'context') return
    for (let at = Math.max(0, index - context); at <= Math.min(lines.length - 1, index + context); at++) keep[at] = 1
  })
  const hunks: DiffHunk[] = []
  let current: DiffLine[] | undefined
  lines.forEach((line, index) => {
    if (!keep[index]) { current = undefined; return }
    if (!current) { current = []; hunks.push({ lines: current }) }
    current.push(line)
  })
  return { hunks, additions, deletions }
}
