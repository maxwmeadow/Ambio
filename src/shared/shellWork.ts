import type { AgentDoing, AgentWorkFile } from './agentFileActivity.ts'

/**
 * What a shell command touches, read from the command itself. Agents read and
 * change many files in one command, often through a script it carries, so the
 * command is the only place that says where they are working.
 *
 * This only names paths, as the command spells them, resolved against the
 * folder it runs in. Whether each is a file, a folder, a pattern or nothing at
 * all is for whoever knows the project's files (canvas/agentWork.ts).
 */

const words = (text: string) => new Set(text.split(' '))
const READ = words('cat head tail sed awk nl less more wc diff cut sort uniq xxd type gc get-content')
const FIND = words('grep rg egrep fgrep ag select-string')
const LIST = words('ls find tree dir get-childitem gci')
const CHANGE = words('rm mv cp touch tee del remove-item move-item copy-item set-content new-item')
/** Shell words and commands that touch nothing worth telling. */
const QUIET = words('cd echo printf true false export set sleep date pwd test [ [[ ]] until while for do done if then else fi break continue read local')
/** Words before a command that are not the command. */
const LEADING = words('! then do else time timeout xargs if while')
const RUN = /^(python3?|py|node|npm|npx|dotnet|pytest|go|cargo|make|bash|sh|powershell|pwsh)(\.exe)?$/
const SHELL = /^(bash|sh|powershell|pwsh)(\.exe)?$/
const GIT_RECORDS = words('add commit merge rebase cherry-pick push stash tag')
const GIT_CHANGES = words('checkout restore rm mv apply revert')
const TESTS = /\b(npm (run )?test|pytest|vitest|jest|playwright test|(go|cargo|dotnet|swift|mix) test|(gradlew?|mvn) [^\n;|&]*test|node --test|rspec|phpunit)\b|-runTests\b|\b(run_tests|TestRunner|SelfTest)\b/i
const SCRIPT_FILE = /\.(py|m?js|sh|ps1)$/i
/** A script that writes files, in the languages agents reach for. */
const WRITES = /open\([^)]*,\s*(?:mode=)?['"][wax]|write_text|write_bytes|writeFile|\.write\(|os\.(remove|rename|replace)|shutil\.(copy|move)|WriteAllText|Set-Content|Out-File|\b(sub|edit|patch|rep|replace_in|ed)\(\s*(\w+\s*\+\s*)?['"]/

const MAX_SCRIPT = 60_000
const MAX_FILES = 200
const absolute = (path: string) => /^([a-z]:)?\//i.test(path)

/** A path with one kind of slash and no `./` or `../` left in it. */
export function plainPath(path: string, windows: boolean): string {
  let plain = windows ? path.replace(/\\+/g, '/').replace(/^\/([a-z])\//i, '$1:/') : path
  plain = plain.replace(/\/+/g, '/').replace(/^\.\//, '')
  for (let next = ''; next !== plain;) { next = plain; plain = plain.replace(/(^|\/)(?!\.\.?\/)[^/]+\/\.\.(\/|$)/, '$1') }
  return plain
}

/** A script as its commands, each a list of words, with the documents it carries taken out. */
export function shellCommands(script: string): { list: string[][]; docs: string[] } {
  const docs: string[] = []
  script = script.replace(/\r/g, '').replace(/<<-?\s*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n([\s\S]*?)\n[ \t]*\2(?=\n|$)/g,
    (_all, _quote, _end, rest, body) => { docs.push(body); return ` @doc${docs.length - 1}@ ${rest}\n` })
  const list: string[][] = []
  let word = '', line: string[] = [], quote = '', has = false
  const endWord = () => { if (has) line.push(word); word = ''; has = false }
  const end = () => { endWord(); if (line.length) list.push(line); line = [] }
  for (let i = 0; i < script.length; i++) {
    const c = script[i], next = script[i + 1]
    if (quote) {
      if (c === quote) quote = ''
      else if (c === '\\' && quote === '"' && next !== undefined && '"\\$`'.includes(next)) word += script[++i]
      else word += c
    } else if (c === '"' || c === "'") { quote = c; has = true }
    else if (c === '\\' && next === '\n') i++
    else if (c === '\\' && next === ' ') { word += ' '; has = true; i++ }
    else if (c === '#' && !has) { while (i < script.length && script[i] !== '\n') i++; end() }
    else if (c === '$' && next === '(') { end(); i++ }
    else if (c === ')' || c === '(' || c === '`' || ((c === '{' || c === '}') && !has)) end()
    else if (c === '>') {
      const fd = /^[0-9&]$/.test(word) ? word : ''
      if (fd) { word = ''; has = false }
      endWord()
      if (next === '>') i++
      if (script[i + 1] === '&') { i += 2; continue }
      line.push(fd === '2' ? '2>' : '>')
    } else if (c === ';' || c === '\n' || c === '|' || c === '&') end()
    else if (c === ' ' || c === '\t') endWord()
    else { word += c; has = true }
  }
  end()
  return { list, docs }
}

/** `a.cs,b.cs` and `"a.cs","b.cs"`, as PowerShell lists files. */
const listed = (word: string) => /^[^\s'"]+,[^\s'"]+$/.test(word) && /\.\w+,/.test(word) ? word.split(',')
  : /^['"]?\S+['"]?(,['"]\S+['"])+$/.test(word) ? word.split(',').map(part => part.replace(/['"]/g, '')) : [word]

export function shellWork(script: string, root: string, depth = 0): { files: AgentWorkFile[]; does: AgentDoing[] } {
  script = script.slice(0, MAX_SCRIPT)
  const windows = /^[a-z]:/i.test(root)
  const home = plainPath(root, windows).replace(/\/$/, '')
  const files = new Map<string, AgentWorkFile>()
  const does = new Set<AgentDoing>()
  const put = (operation: AgentWorkFile['operation'], raw: string, loose = false) => {
    if (!raw || raw.length > 260 || /^[-+@]/.test(raw) || /[\n\0]/.test(raw) || files.size >= MAX_FILES) return
    const path = plainPath(raw, windows)
    if (!path || path === '.' || /^\$/.test(path)) return
    files.set(`${operation}:${path}`, { path, operation, ...(loose ? { loose: true } : {}) })
  }
  let cwd = home
  const names = new Map<string, string>()
  /** A path as the command means it: its variables filled in, from the folder it is in. */
  const at = (raw: string) => {
    const path = plainPath(raw, windows).replace(/\$\{?(\w+)\}?/g, (all, name) => names.get(name) ?? all)
    return cwd !== home && !absolute(path) && !path.startsWith('$') ? `${cwd.replace(/\/$/, '')}/${path}` : path
  }
  /** The paths a carried script names, changed when it writes at all. */
  const body = (text: string) => {
    const writes = WRITES.test(text)
    const set = new Map([...text.matchAll(/^\s*(\w+)\s*=\s*r?f?(['"])([^'"\n]{1,160})\2/gm)].map(match => [match[1], match[3]]))
    for (const match of text.matchAll(/(?:\b(\w+)\s*\+\s*)?r?f?(['"])([^'"\n]{3,200})\2/g)) {
      const said = (match[1] && set.get(match[1]) || '') + match[3].replace(/^\{(\w+)\}/, (_all, name) => set.get(name) ?? '')
      if (!/^[\w .@()~:\\/$[\]-]*\.[a-z]\w{0,9}$/i.test(said)) continue
      const before = text.slice(Math.max(0, match.index - 60), match.index)
      put(writes && !/(import|print|assert)[^\n]*$/.test(before) ? 'write' : 'read', at(said), true)
    }
  }
  const { list, docs } = shellCommands(script)
  for (const raw of list) {
    const line = raw.flatMap(listed)
    for (const word of line) {
      const set = /^\$?(\w+)=([^=].*)$/.exec(word)
      if (!set) break
      names.set(set[1], at(set[2]))
    }
    if (line[0] === 'cd' && line[1]) {
      const to = plainPath(line[1], windows)
      const next = absolute(to) ? to : at(to)
      cwd = absolute(next) ? next : `${home}/${next}`
      if (next.includes('$')) cwd = home
      continue
    }
    if (line[0] === 'for') {
      const from = line.indexOf('in')
      if (from > 0) { for (const word of line.slice(from + 1)) put('read', at(word)); continue }
    }
    let start = 0
    while (start < line.length && (/^\w+=/.test(line[start]) || LEADING.has(line[start]) || line[start - 1] === 'timeout')) start++
    const command = (line[start] ?? '').toLowerCase().replace(/^.*[\\/]/, '')
    const args = line.slice(start + 1)
    for (const word of line) {
      const doc = /^@doc(\d+)@$/.exec(word)
      if (doc && (RUN.test(command) || line.some(item => SCRIPT_FILE.test(item)))) body(docs[Number(doc[1])])
    }
    for (let i = 0; i < args.length; i++) if (args[i] === '>' && args[i + 1]) {
      if (!/^(\/dev\/|nul$|\$null$)/i.test(args[i + 1])) put('write', at(args[i + 1]), true)
      args.splice(i--, 2)
    }
    const errors = args.indexOf('2>')
    if (errors >= 0) args.splice(errors, 2)
    if (command === 'sleep' || line[0] === 'until') does.add('wait')
    if (!command || QUIET.has(command)) continue
    const plain = args.filter(arg => !arg.startsWith('-') && !/^@doc/.test(arg))
    const inPlace = (command === 'sed' || command === 'perl') && args.some(arg => /^-\w*i/.test(arg))
    if (command === 'git') {
      const sub = plain[0] ?? ''
      does.add(sub === 'commit' ? 'commit' : 'git')
      if (GIT_CHANGES.has(sub)) for (const arg of plain.slice(1)) put('write', at(arg))
      else if (!GIT_RECORDS.has(sub)) for (const arg of plain.slice(1)) put('read', at(arg.replace(/^[\w./~^-]{2,}:(?=\S)/, '')))
    } else if (inPlace || CHANGE.has(command)) for (const arg of plain) put('write', at(arg))
    else if (FIND.has(command)) { does.add('search'); for (const arg of plain) put('look', at(arg)) }
    else if (READ.has(command)) for (const arg of plain) put('read', at(arg))
    else if (LIST.has(command)) { does.add('list'); for (const arg of plain) put('look', at(arg)) }
    else {
      does.add('run')
      const inline = args.findIndex(arg => /^-(c|e|command)$/i.test(arg))
      const code = inline >= 0 ? args[inline + 1] : undefined
      if (!code || !RUN.test(command)) continue
      if (!SHELL.test(command)) body(code)
      else if (depth < 3) {
        const inner = shellWork(code, cwd, depth + 1)
        for (const file of inner.files) put(file.operation, cwd !== home && !absolute(file.path) ? `${cwd}/${file.path}` : file.path, file.loose)
        for (const doing of inner.does) does.add(doing)
      }
    }
  }
  if (TESTS.test(script)) does.add('tests')
  // What is changed is not also only read, and what is read not only searched.
  const changed = new Set([...files.values()].filter(file => file.operation === 'write').map(file => file.path))
  const read = new Set([...files.values()].filter(file => file.operation === 'read').map(file => file.path))
  return {
    files: [...files.values()].filter(file => file.operation === 'write' || !changed.has(file.path) && (file.operation === 'read' || !read.has(file.path))),
    does: [...does],
  }
}
