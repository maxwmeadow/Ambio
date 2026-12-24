import fs from 'fs'
import { randomBytes } from 'crypto'
import { dirname } from 'path'
import { isDeepStrictEqual } from 'util'
import { applyEdits, modify, parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { parse as parseToml } from 'smol-toml'

/**
 * Editing one value in a settings file that belongs to someone else.
 *
 * Every client Ambio installs into keeps its own settings beside Ambio's
 * entry, hand-written, commented, and often being rewritten by the client while
 * Ambio looks at it. So the text is edited rather than regenerated, the result is
 * parsed and compared with what was meant before anything is written, and the
 * file is replaced in one step only if it still says what was read.
 */
export type ConfigFormat = 'json' | 'toml'
export type ConfigObject = Record<string, unknown>

/** The file is there, but Ambio cannot safely change it. The message is for the person. */
export class ConfigFileError extends Error {}

export const isObject = (value: unknown): value is ConfigObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)

const formatName = (format: ConfigFormat) => format.toUpperCase()

export function valueAt(document: unknown, path: string[]): unknown {
  let value = document
  for (const key of path) value = isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined
  return value
}

// ── Reading and replacing the file ───────────────────────────────────────────

const BOM = '\ufeff'

/** The file's text, or null when it does not exist. */
function readText(path: string): string | null {
  let bytes: Buffer
  try { bytes = fs.readFileSync(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new ConfigFileError(`${path} could not be opened: ${(error as Error).message}`)
  }
  // A file in another encoding would come back damaged.
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } catch {
    throw new ConfigFileError(`${path} is not UTF-8 text. Ambio left it unchanged.`)
  }
}

const pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

/**
 * Replace the file in one step, so a crash or a client reading at that moment
 * never sees half of it. False when it no longer holds `previous`.
 */
function replaceText(path: string, previous: string | null, next: string): boolean {
  // Dotfile managers link these files; write what the link points at.
  let target = path
  try { target = fs.realpathSync(path) } catch { /* a new file */ }
  fs.mkdirSync(dirname(target), { recursive: true })
  let mode: number | undefined
  if (previous !== null) {
    try { fs.accessSync(target, fs.constants.W_OK) } catch { throw new ConfigFileError(`${path} is read-only. Ambio left it unchanged.`) }
    mode = fs.statSync(target).mode & 0o777
  }
  const temporary = `${target}.ambio-${randomBytes(6).toString('hex')}.tmp`
  try {
    fs.writeFileSync(temporary, next, { encoding: 'utf8', flag: 'wx', mode })
    if (mode !== undefined) fs.chmodSync(temporary, mode)
  } catch {
    // A folder that takes no new files can still hold a writable one.
    fs.rmSync(temporary, { force: true })
    if (readText(path) !== previous) return false
    fs.writeFileSync(target, next, 'utf8')
    return true
  }
  try {
    if (readText(path) !== previous) return false
    for (let attempt = 0; ; attempt += 1) {
      try { fs.renameSync(temporary, target); return true } catch (error) {
        // Windows refuses while the client or a virus scanner has the file open.
        if (attempt >= 8) throw new ConfigFileError(`${path} is in use by another program. Close it, then try again: ${(error as Error).message}`)
        pause(25)
        if (readText(path) !== previous) return false
      }
    }
  } finally { fs.rmSync(temporary, { force: true }) }
}

function parseConfig(path: string, format: ConfigFormat, text: string): ConfigObject {
  let document: unknown
  if (!text.trim()) return {}
  if (format === 'json') {
    const errors: ParseError[] = []
    document = parseJsonc(text, errors, { allowTrailingComma: true })
    if (errors.length) document = undefined
    else if (!isObject(document)) throw new ConfigFileError(`${path} is valid JSON, but must contain an object with a server map. Fix that structure, then try again; Ambio left it unchanged.`)
  } else {
    try { document = parseToml(text) } catch { /* reported below */ }
  }
  if (!isObject(document)) {
    throw new ConfigFileError(`${path} could not be read as ${formatName(format)}. Fix or move it, then try again. Ambio will not overwrite configuration it cannot understand.`)
  }
  // The TOML parser's tables have no prototype; callers expect ordinary objects.
  return plain(document) as ConfigObject
}

/** What the file says; an absent or empty file says nothing. Throws ConfigFileError. */
export function readConfig(path: string, format: ConfigFormat = 'json'): ConfigObject {
  const text = readText(path)
  return text === null ? {} : parseConfig(path, format, text.startsWith(BOM) ? text.slice(1) : text)
}

/**
 * Change the value at `path` to what `update` returns (undefined removes it)
 * and nothing else. Returns whether the file changed. Throws ConfigFileError,
 * with the file untouched, when it cannot be done safely.
 */
export function editConfig(
  file: string, format: ConfigFormat, path: string[], update: (current: unknown) => unknown,
): boolean {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const raw = readText(file)
    const bom = raw?.startsWith(BOM) ? BOM : ''
    const source = (raw ?? '').slice(bom.length)
    const before = parseConfig(file, format, source)
    for (let depth = 1; depth < path.length; depth += 1) {
      const parent = valueAt(before, path.slice(0, depth))
      if (parent !== undefined && !isObject(parent)) {
        throw new ConfigFileError(`${file} is valid ${formatName(format)}, but must contain an object with a "${path.slice(0, depth).join('.')}" server map. Fix that structure, then try again; Ambio left it unchanged.`)
      }
    }
    const current = valueAt(before, path)
    const wanted = update(current)
    if (isDeepStrictEqual(plain(current), plain(wanted))) return false
    const next = format === 'json' ? editJson(source, path, current, wanted) : editToml(source, before, path, current, wanted)
    let after: ConfigObject | undefined
    try { after = parseConfig(file, format, next) } catch { /* not what was meant */ }
    if (!after || !isDeepStrictEqual(plain(valueAt(after, path)), plain(wanted)) || !isDeepStrictEqual(without(before, path), without(after, path))) {
      throw new ConfigFileError(`${file} is written in a way Ambio cannot change safely, so it left the file unchanged. ${wanted === undefined ? 'Remove' : 'Add'} "${path.join('.')}" there by hand.`)
    }
    if (replaceText(file, raw, bom + next)) return true
  }
  throw new ConfigFileError(`${file} kept changing while Ambio was updating it. Close the app that uses it, then try again.`)
}

/** Ordinary objects all the way down, whatever a parser built. */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain)
  return isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)])) : value
}

/** The document without `path`, or the containers that only existed for it. */
function without(document: unknown, path: string[]): unknown {
  const [key, ...rest] = path
  if (!isObject(document)) return document
  const copy = plain(document) as ConfigObject
  if (!rest.length) { delete copy[key]; return copy }
  copy[key] = without(copy[key], rest)
  if (copy[key] === undefined || isObject(copy[key]) && Object.keys(copy[key]).length === 0) delete copy[key]
  return copy
}

/** The fields to write one by one, so comments and order around the others stay. */
function changedFields(current: unknown, wanted: unknown): Array<[string, unknown]> | undefined {
  if (!isObject(current) || !isObject(wanted)) return undefined
  return [...new Set([...Object.keys(current), ...Object.keys(wanted)])]
    .filter(key => !isDeepStrictEqual(plain(current[key]), plain(wanted[key])))
    .map(key => [key, wanted[key]])
}

// ── JSON, with the comments and trailing commas editors allow ────────────────

function editJson(source: string, path: string[], current: unknown, wanted: unknown): string {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  if (!source.trim()) {
    return JSON.stringify(path.reduceRight<unknown>((value, key) => ({ [key]: value }), wanted), null, 2).replaceAll('\n', eol) + eol
  }
  const unit = /^([ \t]+)"/m.exec(source)?.[1] ?? '  '
  // One-line files stay one line; others get the entry laid out as theirs are.
  const compact = !source.trim().includes('\n')
  const line = (depth: number) => compact ? '' : eol + unit.repeat(depth)
  const layout = (value: unknown, depth: number) => compact ? JSON.stringify(value)
    : JSON.stringify(value, null, unit).replaceAll('\n', line(depth))
  const set = (text: string, at: string[], value: unknown): string => {
    // jsonc-parser finds where; its own formatter would also rewrite the
    // neighbours, so only the inserted text is laid out here.
    const document = parseJsonc(text) as unknown
    const edits = modify(text, at, value, {})
    let depth = 0
    while (depth < at.length && valueAt(document, at.slice(0, depth + 1)) !== undefined) depth += 1
    if (value === undefined) return applyEdits(text, edits)
    if (depth === at.length) return applyEdits(text, edits.map(edit => ({ ...edit, content: layout(value, depth) })))
    const added = at.slice(depth + 1).reduceRight<unknown>((inner, key) => ({ [key]: inner }), value)
    return applyEdits(text, edits.map(edit => ({
      ...edit,
      content: (edit.content.startsWith(',') ? ',' : '') + line(depth + 1) + JSON.stringify(at[depth]) + (compact ? ':' : ': ') + layout(added, depth + 1)
        + (/^[ \t]*\}/.test(text.slice(edit.offset)) ? line(depth) : ''),
    })))
  }
  const fields = changedFields(current, wanted)
  return fields ? fields.reduce((text, [key, value]) => set(text, [...path, key], value), source) : set(source, path, wanted)
}

// ── TOML ─────────────────────────────────────────────────────────────────────
// No TOML library edits text in place, so the statements are located here and
// every edit is checked against a real parser by editConfig.

interface TomlStatement { path: string[]; start: number; keyEnd: number; lastKey: number; valueStart: number; valueEnd: number; end: number }
interface TomlSection { path: string[]; array: boolean; start: number; bodyStart: number; end: number; statements: TomlStatement[] }

function scanToml(source: string): TomlSection[] {
  let at = 0
  const lineEnd = (from: number) => { const end = source.indexOf('\n', from); return end < 0 ? source.length : end + 1 }
  const space = () => { while (source[at] === ' ' || source[at] === '\t') at += 1 }
  const quoted = () => {
    const quote = source[at]
    const long = quote.repeat(3)
    if (source.startsWith(long, at)) {
      at += 3
      while (at < source.length && !source.startsWith(long, at)) at += quote === '"' && source[at] === '\\' ? 2 : 1
      at += 3
      // Up to two quotes may sit against the closing ones.
      while (source[at] === quote) at += 1
      return
    }
    at += 1
    while (at < source.length && source[at] !== quote && source[at] !== '\n') at += quote === '"' && source[at] === '\\' ? 2 : 1
    at += 1
  }
  const keys = () => {
    const path: string[] = []
    let last = at
    for (;;) {
      space()
      last = at
      if (source[at] === '"' || source[at] === "'") quoted()
      else while (at < source.length && /[^\s.=\]#"']/.test(source[at])) at += 1
      if (at === last) throw new ConfigFileError('unexpected key')
      path.push(Object.keys(parseToml(`${source.slice(last, at)} = 0`))[0])
      const end = at
      space()
      if (source[at] !== '.') return { path, last, end }
      at += 1
    }
  }
  const sections: TomlSection[] = [{ path: [], array: false, start: 0, bodyStart: 0, end: source.length, statements: [] }]
  while (at < source.length) {
    const start = at
    space()
    if (at >= source.length) break
    if (source[at] === '\r' || source[at] === '\n' || source[at] === '#') { at = lineEnd(at); continue }
    const section = sections[sections.length - 1]
    if (source[at] === '[') {
      const array = source[at + 1] === '['
      at += array ? 2 : 1
      const { path } = keys()
      at = lineEnd(at)
      section.end = start
      sections.push({ path, array, start, bodyStart: at, end: source.length, statements: [] })
      continue
    }
    const { path, last, end } = keys()
    at += 1 // =
    space()
    const valueStart = at
    let valueEnd = at
    for (let depth = 0; at < source.length;) {
      const char = source[at]
      if (char === '"' || char === "'") { quoted(); valueEnd = at; continue }
      if (char === '#') { at = lineEnd(at) - 1; if (depth) { at += 1; continue } break }
      if (char === '\n' && !depth) break
      if (char === '[' || char === '{') depth += 1
      if (char === ']' || char === '}') depth -= 1
      at += 1
      if (!/\s/.test(char)) valueEnd = at
    }
    at = lineEnd(at)
    section.statements.push({ path: [...section.path, ...path], start, keyEnd: end, lastKey: last, valueStart, valueEnd, end: at })
  }
  return sections
}

const startsWith = (path: string[], prefix: string[]) => prefix.every((key, index) => path[index] === key)
const samePath = (a: string[], b: string[]) => a.length === b.length && startsWith(a, b)
const tomlKey = (key: string) => /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key)

function tomlValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value).replaceAll('\x7f', '\\u007f')
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(', ')}]`
  if (isObject(value)) {
    const fields = Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => `${tomlKey(key)} = ${tomlValue(item)}`)
    return fields.length ? `{ ${fields.join(', ')} }` : '{}'
  }
  return String(value)
}

/** Where a section stops being Ambio's: a comment set off above the next header is about that one. */
function ownedEnd(source: string, section: TomlSection): number {
  const from = section.statements.at(-1)?.end ?? section.bodyStart
  const gap = /^(?:[ \t]*#.*(?:\r?\n|$))*(?:[ \t]*\r?\n)+/.exec(source.slice(from, section.end))
  return gap ? from + gap[0].length : from
}

function editToml(source: string, document: ConfigObject, path: string[], current: unknown, wanted: unknown): string {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const sections = scanToml(source)
  const statements = sections.flatMap(section => section.statements)
  const edits: Array<{ start: number; end: number; text: string }> = []
  const apply = () => edits.sort((a, b) => b.start - a.start).reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), source)

  // An inline table holding the value is one line: write it whole.
  const inline = statements.find(statement => statement.path.length <= path.length && startsWith(path, statement.path))
  if (inline) {
    if (wanted === undefined && inline.path.length === path.length) edits.push({ start: inline.start, end: inline.end, text: '' })
    else {
      const holder = structuredClone(plain(valueAt(document, inline.path))) as unknown
      const rest = path.slice(inline.path.length)
      let value: unknown = wanted
      if (rest.length) {
        let parent = holder as ConfigObject
        for (const key of rest.slice(0, -1)) parent = (parent[key] ??= {}) as ConfigObject
        if (wanted === undefined) delete parent[rest[rest.length - 1]]
        else parent[rest[rest.length - 1]] = wanted
        value = holder
      }
      edits.push({ start: inline.valueStart, end: inline.valueEnd, text: tomlValue(value) })
    }
    return apply()
  }

  const remove = (target: string[]) => {
    for (const section of sections) {
      if (section.path.length && startsWith(section.path, target)) {
        const end = ownedEnd(source, section)
        // Last in the file: the blank line above it was only there for it.
        const blank = end === source.length ? /(?:^|\n)([ \t]*\r?\n)$/.exec(source.slice(0, section.start))?.[1].length ?? 0 : 0
        edits.push({ start: section.start - blank, end, text: '' })
      } else for (const statement of section.statements) {
        if (startsWith(statement.path, target)) edits.push({ start: statement.start, end: statement.end, text: '' })
      }
    }
  }
  if (wanted === undefined) { remove(path); return apply() }

  const table = sections.find(section => !section.array && section.path.length && samePath(section.path, path))
  const dotted = statements.filter(statement => statement.path.length > path.length && startsWith(statement.path, path) && !startsWith(sections.find(section => section.statements.includes(statement))!.path, path))
  const fields = changedFields(current, wanted) ?? Object.entries(wanted as ConfigObject)
  if (!table && !dotted.length) {
    const block = [`[${path.map(tomlKey).join('.')}]`, ...Object.entries(wanted as ConfigObject)
      // A field written as its own table below ([server.env]) is already there.
      .filter(([key, value]) => value !== undefined && !(isObject(current) && Object.hasOwn(current, key) && isDeepStrictEqual(plain(current[key]), plain(value))))
      .map(([key, value]) => `${tomlKey(key)} = ${tomlValue(value)}`), ''].join(eol)
    for (const [key, value] of fields) if (value === undefined) remove([...path, key])
    const text = apply()
    return text + (text && !text.endsWith('\n') ? eol : '') + (text.trim() ? eol : '') + block
  }
  const added: string[] = []
  const prefix = dotted.length ? source.slice(dotted[0].start, dotted[0].lastKey) : ''
  for (const [key, value] of fields) {
    const existing = statements.find(statement => samePath(statement.path, [...path, key]))
    if (existing && value !== undefined) edits.push({ start: existing.valueStart, end: existing.valueEnd, text: tomlValue(value) })
    else {
      remove([...path, key])
      if (value !== undefined) added.push(`${table ? '' : prefix}${tomlKey(key)} = ${tomlValue(value)}${eol}`)
    }
  }
  if (added.length) {
    const at = table ? table.bodyStart : dotted[dotted.length - 1].end
    edits.push({ start: at, end: at, text: (at && source[at - 1] !== '\n' ? eol : '') + added.join('') })
  }
  return apply()
}
