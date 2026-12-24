import { dirname, isAbsolute, join, resolve } from 'path'
import os from 'os'
import fs from 'fs'
import { AGENT_GUIDE } from '../src/shared/agentWorkflow.ts'
import { TOOLS_SERVER_NAME } from '../src/shared/toolServers.ts'
import { agentRuleCleanupFiles, agentRuleFiles, installAgentRule, installMuseContext, KeptRuleError, rulePresent, upgradeAgentRule, type AgentRuleFile } from './agentRules.ts'
import { editConfig, isObject, readConfig, valueAt, type ConfigObject } from './configFile.ts'
import {
  getPlatformPaths,
  getClaudeDesktopConfigPath,
  getVsCodeUserMcpPath,
  getZedConfigPath,
  findJetBrainsDirectories,
  jetBrainsReadsMcpJson,
} from './platformPaths.ts'

/**
 * Installing Ambio into an agent, per host and per modality, as an action
 * rather than an instruction.
 *
 * A host is described by where it keeps MCP servers and what an entry there
 * needs; one install, one refresh and one inspection work from that
 * description, so they cannot disagree about a file. The files belong to the
 * person and their client: configFile.ts changes one entry in them and
 * nothing else.
 */

export interface InstallResult {
  ok: boolean
  /** What was done, in the user's terms. */
  detail: string
  /** Files touched, so the user can see and undo. */
  paths: string[]
}

export type ModalityType = 'cli' | 'vscode' | 'desktop' | 'editor'
export type TriggerKind = 'slash command' | 'skill command' | 'instruction' | 'chat prompt'

export interface ServerLocation {
  format: 'json' | 'toml'
  path: string
  /** Where the server map sits in the file. */
  keyPath: string[]
  /**
   * `setup`: the client reads this file everywhere, so adding Ambio writes it.
   * `project`: earlier versions of Ambio wrote this computer's paths here, into
   * a file teams commit; adding Ambio takes them out again. Neither: the client
   * reads it, so an entry already there is reported and kept current.
   */
  role?: 'setup' | 'project'
}

/** A file Ambio used to write that the client does not read. */
export type RetiredLocation = ServerLocation | { format: 'xml'; path: string }

export interface HostDescriptor {
  id: string
  label: string
  familyId: string
  familyLabel: string
  modality: ModalityType
  modalityLabel: string
  /** Where this host keeps MCP servers, used both to detect and to install. */
  configPath: () => string
  /** Dedicated configurations Ambio owns for this client and may remove. */
  serverLocations: (projectRoot?: string) => ServerLocation[]
  /** What an entry needs beyond command and args before this client loads it. */
  entryDefaults?: ConfigObject
  /** Moved out of on install and at launch, cleaned on uninstall. */
  retiredLocations?: () => RetiredLocation[]
  retiredSkillPaths?: () => string[]
  /** Host ids Ambio's entry carried before two hosts became one. */
  formerIds?: string[]
  /** Compatibility files owned by other clients; report without editing them. */
  inheritedServerLocations?: (projectRoot?: string) => ServerLocation[]
  inheritedSkillPaths?: () => string[]
  /**
   * Other surfaces that read this exact configuration. Installing the host
   * configures these too - they are listed so a user looking for "Claude Code
   * in VS Code" can see it is handled, rather than concluding it is missing.
   */
  sharedSurfaces?: { id: string; label: string }[]
  /**
   * Paths whose existence proves this host is installed, for hosts whose
   * config sits directly in the home directory and therefore has no
   * distinguishing parent folder of its own.
   */
  detectPaths?: () => string[]
  /** The only evidence, where the config's own folder is not evidence at all. */
  detectOnly?: () => boolean
  /** Where its reusable workflow lives, if this host supports one. */
  commandPath?: (projectRoot?: string) => string | null
  additionalCommandPaths?: () => string[]
  /** Always-loaded project instructions, where the host supports them. */
  ruleFiles?: (projectRoot?: string) => AgentRuleFile[]
  ruleCleanupFiles?: (projectRoot?: string) => AgentRuleFile[]
  /** What install changes beyond the server entry and workflow files. */
  installExtras?: (brief: string, projectRoot?: string) => string[]
  uninstallExtras?: () => string[]
  /** The command a user types once installed. */
  command?: string
  /** Type of trigger needed to invoke the mapping flow. */
  triggerKind: TriggerKind
  /** Prompt text for modalities without slash commands (e.g. Claude Desktop, JetBrains). */
  promptText?: string
  /** Restart action label and instructions. */
  restartAction: string
  restartDetail: string
  install: (command: string, args: string[], brief: string, projectRoot?: string) => InstallResult
}

/** Why a client that has an Ambio entry will not start Ambio. */
export interface ConfigurationProblem {
  path: string
  kind: 'disabled' | 'malformed' | 'missing' | 'absent'
  detail: string
}

export interface HostConfigurationStatus {
  configured: boolean
  /** Configuration files containing an Ambio MCP entry. */
  configuredPaths: string[]
  /** Existing files that could not be safely inspected. */
  unreadablePaths: string[]
  /** Entries that are there and will not work. */
  problems: ConfigurationProblem[]
  /** Whether the host-specific reusable workflow is present. */
  workflowInstalled: boolean
  workflowPath: string | null
  inheritedPaths: string[]
}

const home = () => os.homedir()
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/** Grok loads each project config between cwd and the nearest git boundary. */
function grokProjectDirectories(projectRoot: string): string[] {
  const roots: string[] = []
  for (let current = resolve(projectRoot); ; current = dirname(current)) {
    roots.push(current)
    if (fs.existsSync(join(current, '.git'))) return roots
    if (dirname(current) === current) return [resolve(projectRoot)]
  }
}

function projectPathVariants(projectRoot: string): string[] {
  const absolute = resolve(projectRoot)
  return [...new Set([
    projectRoot,
    absolute,
    absolute.replaceAll('\\', '/'),
    absolute.replaceAll('/', '\\'),
  ])]
}

/**
 * Antigravity CLI asks before each MCP call its settings do not allow. Installing
 * Ambio into Antigravity allows Ambio's own server there, and only that, so the
 * person's own sessions are not asked about it (rule form from
 * antigravity.google/docs/permissions). The turns Ambio starts do not need it.
 */
export const ANTIGRAVITY_CLI_ALLOW_RULE = 'mcp(ambio/*)'
const ANTIGRAVITY_ALLOW = ['permissions', 'allow']

export function antigravityCliSettingsPath(homeDir: string): string {
  return join(homeDir, '.gemini', 'antigravity-cli', 'settings.json')
}

/** Adds the rule when Antigravity CLI is installed; returns the file it changed. */
export function allowAmbioInAntigravityCli(homeDir: string): string | null {
  const path = antigravityCliSettingsPath(homeDir)
  if (!fs.existsSync(join(path, '..'))) return null
  try {
    return editConfig(path, 'json', ANTIGRAVITY_ALLOW, current => {
      if (current !== undefined && !Array.isArray(current)) return current
      return current?.includes(ANTIGRAVITY_CLI_ALLOW_RULE) ? current : [...(current ?? []), ANTIGRAVITY_CLI_ALLOW_RULE]
    }) ? path : null
  } catch { return null } // Antigravity asks about Ambio's tools instead.
}

/** Removes the rule again, leaving everything else the user allowed. */
export function disallowAmbioInAntigravityCli(homeDir: string): string | null {
  const path = antigravityCliSettingsPath(homeDir)
  if (!fs.existsSync(path)) return null
  return editConfig(path, 'json', ANTIGRAVITY_ALLOW, current =>
    Array.isArray(current) ? current.filter(rule => rule !== ANTIGRAVITY_CLI_ALLOW_RULE) : current) ? path : null
}

const entryPath = (location: ServerLocation, name = 'ambio') => [...location.keyPath, name]

/** The entry this location has, or undefined. Throws when the file cannot be read. */
function readEntry(location: ServerLocation, name = 'ambio'): unknown {
  return valueAt(readConfig(location.path, location.format), entryPath(location, name))
}

/** An argument naming Ambio's own MCP server script, from any Ambio build. */
const AMBIO_SERVER_SCRIPT = /(?:^|[\\/])ambio-mcp\.(?:ts|mjs|js)$/

const stringArgs = (entry: unknown): string[] | undefined =>
  isObject(entry) && Array.isArray(entry.args) && entry.args.every(arg => typeof arg === 'string') ? entry.args as string[] : undefined

/** Whether an entry starts an Ambio server, rather than a wrapper of someone's own. */
export const launchesAmbio = (entry: unknown): boolean => !!stringArgs(entry)?.some(arg => AMBIO_SERVER_SCRIPT.test(arg))

/**
 * The `ambio` entry adding Ambio leaves behind: this launch, the fields the
 * client needs, and whatever else the person set (an environment, a timeout, a
 * list of tools). Adding Ambio means wanting it on.
 */
function installedEntry(current: unknown, defaults: ConfigObject, command: string, args: string[]): ConfigObject {
  const remote = isObject(current) && ['url', 'serverUrl', 'httpUrl'].some(field => field in current)
  const kept: ConfigObject = isObject(current) && !remote ? { ...current } : {}
  if (kept.disabled !== undefined) delete kept.disabled
  if (kept.enabled === false) kept.enabled = true
  if (kept.type !== undefined && kept.type !== 'stdio' && kept.type !== 'local') delete kept.type
  return { ...defaults, ...kept, command, args }
}

/**
 * Fields of the `ambio` entry that say how a host loads a server, which the
 * `ambio-tools` entry beside it needs too. Anything naming Ambio's own tools
 * (allow lists, disabled tools) stays with Ambio's entry.
 */
const TRANSPORT_FIELDS = ['type', 'transport', 'enabled', 'mode', 'source', 'tools']

/**
 * Put Ambio tools (the MCP servers the person added in Ambio) beside every
 * `ambio` entry this host has, launched the same way. Returns the files changed.
 */
export function installToolsEntry(host: HostDescriptor, command: string, args: string[], projectRoot?: string): string[] {
  const changed: string[] = []
  for (const location of host.serverLocations(projectRoot)) {
    try {
      const ambio = readEntry(location)
      if (!isObject(ambio)) continue
      const entry = { ...Object.fromEntries(TRANSPORT_FIELDS.filter(field => field in ambio).map(field => [field, ambio[field]])), command, args: identifiedArgs(args, host.id) }
      if (editConfig(location.path, location.format, entryPath(location, TOOLS_SERVER_NAME), () => entry)) changed.push(location.path)
    } catch { /* a file Ambio cannot change keeps Ambio's entry alone */ }
  }
  return changed
}

/**
 * The same `ambio` entry launched by this Ambio: its command and its leading
 * arguments through the server script become this build's, and what follows
 * the script (`--ambio-host=...`) stays. Undefined when the entry does not
 * launch an Ambio server (someone pointed it elsewhere) or is already current.
 */
export function refreshedAmbioLaunch(
  entry: { command?: unknown; args?: unknown }, command: string, args: string[],
): { command: string; args: string[] } | undefined {
  const current = stringArgs(entry)
  const script = current?.findIndex(arg => AMBIO_SERVER_SCRIPT.test(arg)) ?? -1
  if (!current || script < 0) return undefined
  const next = { command, args: [...args, ...current.slice(script + 1)] }
  return entry.command === next.command && JSON.stringify(current) === JSON.stringify(next.args) ? undefined : next
}

/**
 * Point every `ambio` entry this host has at the running Ambio. An entry
 * written by another build (a second checkout, a moved install) would
 * otherwise keep serving that build's tools to every agent, since adding
 * Ambio again is the only other thing that rewrites it. Returns the files
 * changed.
 */
export function refreshAmbioEntry(host: HostDescriptor, command: string, args: string[], projectRoots: string[] = []): string[] {
  const locations = new Map<string, ServerLocation>()
  for (const location of [...host.serverLocations(), ...projectRoots.flatMap(root => host.serverLocations(root))]) {
    locations.set(JSON.stringify([location.path, location.keyPath]), location)
  }
  const changed = new Set<string>()
  for (const location of locations.values()) {
    if (!fs.existsSync(location.path)) continue
    try {
      if (editConfig(location.path, location.format, entryPath(location), entry => {
        const next = isObject(entry) ? refreshedAmbioLaunch(entry, command, args) : undefined
        return next ? { ...entry as ConfigObject, ...next } : entry
      })) changed.add(location.path)
    } catch { /* a file Ambio cannot change keeps its entry */ }
  }
  return [...changed]
}

/**
 * Whether this host was set up by a version of Ambio that wrote somewhere the
 * client does not read, or not everywhere it does. Installing again moves it;
 * once moved this is false, so nothing the person removes later comes back.
 * Installing turns Ambio on, so an entry they turned off stays where it is.
 */
export function needsMigration(host: HostDescriptor): boolean {
  const former = (host.formerIds ?? []).map(id => `--ambio-host=${id}`)
  const has = (location: RetiredLocation, matches: (entry: unknown) => boolean) => {
    try { return location.format === 'xml' ? hasXmlEntry(location.path) : matches(readEntry(location)) } catch { return false }
  }
  const off = (entry: unknown) => entryProblem(entry)?.kind === 'disabled'
  const locations = host.serverLocations()
  if (locations.some(location => location.role === 'setup' && has(location, off))) return false
  return (host.retiredLocations?.() ?? []).some(location => has(location, entry => launchesAmbio(entry) && !off(entry)))
    || locations.some(location => has(location, entry => launchesAmbio(entry) && !off(entry) && !!stringArgs(entry)?.some(arg => former.includes(arg))))
}

// ── The JetBrains file Ambio wrote before it knew the real one ───────────────

/** Whether an earlier Ambio put its own component into this IDE options file. */
function hasXmlEntry(path: string, name = 'ambio'): boolean {
  try { return fs.readFileSync(path, 'utf8').includes(`<entry key="${name}">`) } catch { return false }
}

/** An options document without Ambio's `name` entry. */
export function removeXmlAmbioEntry(source: string, name = 'ambio'): string {
  return source.replace(new RegExp(`[ \\t]*<entry key="${name}">[\\s\\S]*?<\\/entry>\\r?\\n?`), '')
}

/** What is left of a document only Ambio ever wrote: its component, with no servers. */
const EMPTY_JETBRAINS_XML = /^\s*<application>\s*<component name="LlmMcpServers">\s*<option name="servers">\s*<map>\s*<\/map>\s*<\/option>\s*<\/component>\s*<\/application>\s*$/

/** Take the named entries out of a location, whatever its format. True when it changed. */
export function removeEntries(location: RetiredLocation, names: string[], only: (entry: unknown) => boolean = () => true): boolean {
  if (!fs.existsSync(location.path)) return false
  if (location.format === 'xml') {
    const source = fs.readFileSync(location.path, 'utf8')
    const next = names.reduce((text, name) => removeXmlAmbioEntry(text, name), source)
    if (next === source) return false
    if (EMPTY_JETBRAINS_XML.test(next)) fs.rmSync(location.path)
    else fs.writeFileSync(location.path, next, 'utf8')
    return true
  }
  let changed = false
  for (const name of names) {
    changed = editConfig(location.path, location.format, entryPath(location, name), entry => only(entry) ? undefined : entry) || changed
  }
  // A project file that only ever held Ambio goes with it.
  if (changed && location.role === 'project') {
    const left = readConfig(location.path, location.format)
    const servers = valueAt(left, location.keyPath)
    if (Object.keys(left).length === 1 && isObject(servers) && Object.keys(servers).length === 0) {
      fs.rmSync(location.path)
      try { fs.rmdirSync(dirname(location.path)) } catch { /* holds other files */ }
    }
  }
  return changed
}

/** Ambio's own entries, as opposed to a wrapper someone wrote under its name. */
const ownEntry = (entry: unknown) => launchesAmbio(entry) || !!stringArgs(entry)?.some(arg => /(?:^|[\\/])ambio-tools\.(?:ts|mjs|js)$/.test(arg))

function installCommandFile(path: string, brief: string): string {
  fs.mkdirSync(join(path, '..'), { recursive: true })
  fs.writeFileSync(path, brief, 'utf8')
  return path
}

function removeGeneratedFile(path: string, expectedContents: string): boolean {
  if (!fs.existsSync(path)) return false
  try {
    const actual = fs.readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trimEnd()
    if (actual !== expectedContents.replaceAll('\r\n', '\n').trimEnd()) return false
    fs.rmSync(path)
    return true
  } catch {
    return false
  }
}

/** Where the retired ambio-inbox skill was installed; removed on install and uninstall (DECISIONS 2026-11-16). */
export function inboxSkillPath(mapSkillPath: string): string {
  return join(mapSkillPath, '..', '..', 'ambio-inbox', 'SKILL.md')
}

/** Where the retired ambio-build skill was installed; removed on install and uninstall (DECISIONS 2026-11-18). */
export function buildSkillPath(mapSkillPath: string): string {
  return join(mapSkillPath, '..', '..', 'ambio-build', 'SKILL.md')
}

function removeRetiredSkills(mapSkillPath: string): string[] {
  const removed: string[] = []
  for (const retired of [inboxSkillPath(mapSkillPath), buildSkillPath(mapSkillPath)]) {
    if (!fs.existsSync(retired)) continue
    fs.rmSync(retired, { force: true })
    try { fs.rmdirSync(dirname(retired)) } catch { /* not empty or already gone */ }
    removed.push(retired)
  }
  return removed
}

/**
 * What an agent is told, brought up to date at launch for every project Ambio
 * knows: unedited rule blocks get today's rule, and the retired skills beside
 * an installed map skill go. Setup does the same; this reaches installs made
 * before the guide shrank without asking anyone to run setup again.
 */
export function refreshAgentGuidance(host: HostDescriptor, projectRoots: string[]): string[] {
  const changed: string[] = []
  const mapSkill = host.commandPath?.()
  if (mapSkill && fs.existsSync(mapSkill)) changed.push(...removeRetiredSkills(mapSkill))
  const seen = new Set<string>()
  for (const root of projectRoots) {
    for (const file of [...(host.ruleFiles?.(root) ?? []), ...(host.ruleCleanupFiles?.(root) ?? [])]) {
      if (seen.has(file.path)) continue
      seen.add(file.path)
      try { if (upgradeAgentRule(file)) changed.push(file.path) } catch { /* unreadable or locked: setup can repair it */ }
    }
  }
  return changed
}

function installAgentSkill(path: string, brief: string): string[] {
  const instructions = [
    '---',
    'name: ambio-map',
    'description: Map the current codebase into a semantic system architecture in Ambio. Use when asked to map, name, or propose this project architecture in Ambio.',
    '---',
    '',
    brief,
  ].join('\n')
  // Agents are no longer handed requests through an inbox, and the guide every
  // agent gets replaced the build workflow, so both skills go.
  removeRetiredSkills(path)
  return [installCommandFile(path, instructions)]
}

function identifiedArgs(args: string[], hostId: string): string[] {
  return [...args, `--ambio-host=${hostId}`]
}

/** What stops this entry from starting Ambio on this computer. */
function entryProblem(entry: unknown): { kind: ConfigurationProblem['kind']; detail: string } | undefined {
  if (!isObject(entry) || typeof entry.command !== 'string' || !entry.command.trim() || entry.args !== undefined && !stringArgs(entry)) {
    return { kind: 'malformed', detail: 'Its Ambio entry is incomplete' }
  }
  if (entry.disabled === true || entry.enabled === false) return { kind: 'disabled', detail: 'Ambio is turned off in its settings' }
  const args = stringArgs(entry) ?? []
  const programs = [entry.command, ...(args[0] === 'mcp-run' ? [args[1]] : []), ...args.filter(arg => AMBIO_SERVER_SCRIPT.test(arg))]
  const gone = programs.find(file => typeof file === 'string' && isAbsolute(file) && !fs.existsSync(file))
  return gone ? { kind: 'missing', detail: 'It starts a copy of Ambio that is no longer on this computer' } : undefined
}

/** How this client starts Ambio, read from the client's own settings. */
export function configuredLaunch(host: HostDescriptor, projectRoot?: string): { path: string; command: string; args: string[]; env: Record<string, string> } | undefined {
  const locations = host.serverLocations(projectRoot)
  for (const location of [...locations.filter(item => item.role === 'setup'), ...locations.filter(item => item.role !== 'setup')]) {
    try {
      const entry = readEntry(location)
      if (!isObject(entry) || entryProblem(entry)) continue
      return {
        path: location.path, command: entry.command as string, args: stringArgs(entry) ?? [],
        env: Object.fromEntries(Object.entries(isObject(entry.env) ? entry.env : {}).filter((item): item is [string, string] => typeof item[1] === 'string')),
      }
    } catch { /* reported by inspectHostConfiguration */ }
  }
  return undefined
}

/**
 * Inspect the same configuration locations the installer writes.
 */
export function inspectHostConfiguration(
  host: HostDescriptor,
  projectRoot?: string,
): HostConfigurationStatus {
  const configuredPaths = new Set<string>()
  const unreadablePaths = new Set<string>()
  const problems: ConfigurationProblem[] = []
  const without: string[] = []

  const locations = host.serverLocations(projectRoot)
  for (const location of locations) {
    let entry: unknown
    try {
      const config = readConfig(location.path, location.format)
      const servers = valueAt(config, location.keyPath)
      if (location.keyPath.some((_, depth) => { const value = valueAt(config, location.keyPath.slice(0, depth + 1)); return value !== undefined && !isObject(value) })) unreadablePaths.add(location.path)
      entry = isObject(servers) && Object.hasOwn(servers, 'ambio') ? servers.ambio ?? null : undefined
    } catch { unreadablePaths.add(location.path); continue }
    if (entry === undefined) { if (location.role === 'setup') without.push(location.path); continue }
    configuredPaths.add(location.path)
    const problem = entryProblem(entry)
    if (problem) problems.push({ path: location.path, ...problem })
  }
  // Two apps read two files, and only one of them has Ambio.
  if (locations.some(location => location.role === 'setup' && configuredPaths.has(location.path))) {
    problems.push(...without.filter(path => !unreadablePaths.has(path)).map(path => ({ path, kind: 'absent' as const, detail: 'One of its settings files does not have Ambio' })))
  }

  const isDesktopChat = host.triggerKind === 'chat prompt'
  const inheritedPaths = (host.inheritedServerLocations?.(projectRoot) ?? []).filter(location => {
    try { return readEntry(location) !== undefined } catch { return false }
  }).map(location => location.path)
  inheritedPaths.push(...(host.inheritedSkillPaths?.() ?? []).filter(path => fs.existsSync(path)))

  return {
    configured: configuredPaths.size > 0,
    configuredPaths: [...configuredPaths],
    unreadablePaths: [...unreadablePaths],
    problems,
    workflowInstalled: (isDesktopChat || (() => {
      const path = host.commandPath?.(projectRoot)
      return path ? [path, ...(host.additionalCommandPaths?.() ?? [])].every(path =>
        fs.existsSync(path) && !fs.existsSync(buildSkillPath(path))) : false
    })()) && (host.ruleFiles?.(projectRoot) ?? []).every(rulePresent),
    workflowPath: host.commandPath?.(projectRoot) ?? null,
    inheritedPaths: [...new Set(inheritedPaths)],
  }
}

/** A user-supplied config location for a host Ambio could not find itself. */
export type ConfigOverrides = Record<string, string>

type HostSpec = Omit<HostDescriptor, 'install' | 'ruleFiles' | 'ruleCleanupFiles'> & {
  /** Said when it worked. */
  added: string
}

/** Add Ambio to one client: every file it reads, then its skill and rule. */
function installHost(host: HostDescriptor, added: string, command: string, args: string[], brief: string, projectRoot?: string): InstallResult {
  const hostArgs = identifiedArgs(args, host.id)
  const locations = host.serverLocations(projectRoot)
  const paths = new Set<string>()
  const failures: string[] = []
  let written = 0
  const entry = (current: unknown) => installedEntry(current, host.entryDefaults ?? {}, command, hostArgs)

  for (const location of locations.filter(item => item.role === 'setup')) {
    paths.add(location.path)
    try { editConfig(location.path, location.format, entryPath(location), entry); written += 1 } catch (error) { failures.push(message(error)) }
  }
  if (!written) return { ok: false, detail: failures.join(' '), paths: [...paths] }

  // Other places the client looks can hold an older entry that would win.
  for (const location of locations.filter(item => item.role !== 'setup')) {
    try {
      if (!launchesAmbio(readEntry(location))) continue
      if (location.role === 'project') removeEntries(location, ['ambio', TOOLS_SERVER_NAME], ownEntry)
      else editConfig(location.path, location.format, entryPath(location), entry)
      paths.add(location.path)
    } catch (error) { failures.push(message(error)) }
  }
  for (const location of host.retiredLocations?.() ?? []) {
    try { if (removeEntries(location, ['ambio', TOOLS_SERVER_NAME], ownEntry)) paths.add(location.path) } catch { /* the client does not read it */ }
  }

  const notes: string[] = []
  const attempt = (work: () => void) => {
    try { work() } catch (error) {
      if (error instanceof KeptRuleError) notes.push(error.message)
      else failures.push(message(error))
    }
  }
  for (const path of host.retiredSkillPaths?.() ?? []) attempt(() => { if (fs.existsSync(path)) { fs.rmSync(path); try { fs.rmdirSync(dirname(path)) } catch { /* holds other files */ } } })
  for (const path of [host.commandPath?.(projectRoot), ...(host.additionalCommandPaths?.() ?? [])]) {
    if (path) attempt(() => { for (const file of installAgentSkill(path, brief)) paths.add(file) })
  }
  attempt(() => { for (const file of host.installExtras?.(brief, projectRoot) ?? []) paths.add(file) })
  if (host.id === 'muse') attempt(() => installMuseContext(projectRoot))
  const rules = host.ruleFiles?.(projectRoot) ?? []
  for (const rule of rules) attempt(() => { installAgentRule(rule); paths.add(rule.path) })

  const finished = [added, ...(rules.length ? ['Added project instructions to draw structural changes before code.'] : ['Draw-first guidance is available through Ambio MCP.']), ...notes]
  return failures.length
    ? { ok: false, detail: `Ambio was added, but part of the setup needs repair. ${failures.join(' ')}`, paths: [...paths] }
    : { ok: true, detail: finished.join(' '), paths: [...paths] }
}

/**
 * `env` holds the variables that move a client's own folder. They describe this
 * person's home, so another home (a test's) never uses them.
 */
export function buildHosts(
  homeDir = home(),
  explicitAppDataDir?: string,
  platform: NodeJS.Platform = process.platform,
  overrides: ConfigOverrides = {},
  env: NodeJS.ProcessEnv = homeDir === home() ? process.env : {},
): HostDescriptor[] {
  const paths = getPlatformPaths(homeDir, platform, env)
  const appDataDir = explicitAppDataDir ?? paths.appDataDir
  const xdgConfig = env.XDG_CONFIG_HOME || join(homeDir, '.config')

  // One resolver for both halves of a host. Detection, inspection and install
  // have to agree on the file: an override that moved only the first would
  // report a tool configured while writing somewhere it never reads.
  const primary = (hostId: string, fallback: string): string => overrides[hostId] ?? fallback
  const skill = (folder: string) => join(folder, 'skills', 'ambio-map', 'SKILL.md')
  const json = (path: string, key: string | string[], role?: ServerLocation['role']): ServerLocation => ({ format: 'json', path, keyPath: [key].flat(), ...(role ? { role } : {}) })
  const toml = (path: string, role?: ServerLocation['role']): ServerLocation => ({ format: 'toml', path, keyPath: ['mcp_servers'], ...(role ? { role } : {}) })

  // Claude Code keeps its state file inside CLAUDE_CONFIG_DIR when that is set,
  // and beside ~/.claude when it is not.
  const claudeDir = env.CLAUDE_CONFIG_DIR || join(homeDir, '.claude')
  const claudeCodeConfig = primary('claude-code', join(env.CLAUDE_CONFIG_DIR || homeDir, '.claude.json'))
  const claudeDesktopConfig = primary(
    'claude-desktop', getClaudeDesktopConfigPath(homeDir, platform, appDataDir),
  )
  const copilotDir = env.COPILOT_HOME || join(homeDir, '.copilot')
  const copilotConfig = primary('copilot-cli', join(copilotDir, 'mcp-config.json'))
  const vsCodeFiles = [...new Set([
    ...(overrides.copilot ? [overrides.copilot] : []),
    getVsCodeUserMcpPath(homeDir, platform, false, appDataDir), getVsCodeUserMcpPath(homeDir, platform, true, appDataDir),
  ])]
  const codexConfig = primary('codex', join(env.CODEX_HOME || join(homeDir, '.codex'), 'config.toml'))
  const grokDir = env.GROK_HOME || join(homeDir, '.grok')
  const grokConfig = primary('grok', join(grokDir, 'config.toml'))
  // Muse uses XDG configuration on every platform, rather than Electron's
  // application-data folder.
  const museDir = join(xdgConfig, 'muse')
  const museConfig = primary('muse', join(museDir, 'settings.json'))
  const cursorConfig = primary('cursor', join(homeDir, '.cursor', 'mcp.json'))
  const windsurfConfig = primary('windsurf', join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'))
  // Cascade reads %APPDATA%\devin on Windows and the XDG folder on macOS and
  // Linux (docs.devin.ai, "mcp_config.json").
  const devinDir = join(paths.isWin ? appDataDir : xdgConfig, 'devin')
  const formerDevinDir = join(appDataDir, 'devin')
  const antigravityConfig = primary('antigravity', join(homeDir, '.gemini', 'config', 'mcp_config.json'))
  const zedConfig = primary('zed', getZedConfigPath(homeDir, platform, appDataDir, env))
  // AI Assistant keeps one file for every JetBrains IDE. A file someone located
  // for an earlier Ambio was the per-IDE XML, which it does not read.
  const jetbrainsConfig = overrides.jetbrains && !/\.xml$/i.test(overrides.jetbrains)
    ? overrides.jetbrains : join(homeDir, '.ai', 'mcp', 'mcp.json')
  const jetbrainsDirectories = findJetBrainsDirectories(homeDir, platform, appDataDir)
  const oldJetBrains = jetbrainsDirectories.length > 0 && !jetbrainsDirectories.some(jetBrainsReadsMcpJson)

  const hosts: HostSpec[] = [
    // ── Anthropic Claude Family ──────────────────────────────────────────────
    {
      id: 'claude-code',
      label: 'Claude Code CLI',
      familyId: 'claude',
      familyLabel: 'Claude',
      modality: 'cli',
      modalityLabel: 'Claude Code CLI',
      sharedSurfaces: [
        { id: 'claude-code-vscode', label: 'Claude Code in VS Code' },
        { id: 'claude-code-jetbrains', label: 'Claude Code in JetBrains' },
      ],
      configPath: () => claudeCodeConfig,
      // ~/.claude.json sits directly in the home directory, so its parent
      // proves nothing. The CLI's own ~/.claude directory is the real marker.
      detectPaths: () => [claudeDir],
      serverLocations: projectRoot => [
        json(claudeCodeConfig, 'mcpServers', 'setup'),
        ...(projectRoot ? [
          ...projectPathVariants(projectRoot).map(projectPath => json(claudeCodeConfig, ['projects', projectPath, 'mcpServers'])),
          json(join(projectRoot, '.mcp.json'), 'mcpServers'),
        ] : []),
      ],
      commandPath: () => skill(claudeDir),
      command: '/ambio-map',
      triggerKind: 'slash command',
      restartAction: 'Restart CLI session',
      restartDetail: 'Close the existing terminal session and run claude in a new one, or run /skills reload.',
      added: 'Added Ambio and installed the /ambio-map skill. Restart Claude Code only if its skills folder was created after this session started.',
    },
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      familyId: 'claude',
      familyLabel: 'Claude',
      modality: 'desktop',
      modalityLabel: 'Claude Desktop',
      configPath: () => claudeDesktopConfig,
      serverLocations: () => [json(claudeDesktopConfig, 'mcpServers', 'setup')],
      command: 'Ask Claude in chat to map this project',
      triggerKind: 'chat prompt',
      promptText: "Use Ambio's tools (get_architecture, edit_systems) to map this codebase's architecture into a semantic system tree.",
      restartAction: 'Quit & Relaunch Claude Desktop',
      restartDetail: 'Fully quit Claude Desktop (Cmd+Q on macOS, Alt+F4 on Windows) and relaunch it.',
      added: 'Added Ambio to Claude Desktop. Quit and restart Claude Desktop to load the tools.',
    },

    // ── GitHub Copilot Family ────────────────────────────────────────────────
    // Copilot in VS Code reads the CLI's own file ("Copilot Global" in its
    // guided setup), so the two are one setup. The editor's `servers` files
    // serve only its deprecated local harness: an entry there is kept current,
    // never added.
    {
      id: 'copilot-cli',
      label: 'GitHub Copilot CLI',
      familyId: 'copilot',
      familyLabel: 'GitHub Copilot',
      modality: 'cli',
      modalityLabel: 'Copilot CLI',
      sharedSurfaces: [{ id: 'copilot', label: 'GitHub Copilot in VS Code' }],
      formerIds: ['copilot'],
      configPath: () => copilotConfig,
      serverLocations: projectRoot => [
        json(copilotConfig, 'mcpServers', 'setup'),
        ...vsCodeFiles.map(path => json(path, 'servers')),
        ...(projectRoot ? [json(join(projectRoot, '.vscode', 'mcp.json'), 'servers', 'project')] : []),
      ],
      entryDefaults: { type: 'local', tools: ['*'] },
      commandPath: () => skill(copilotDir),
      command: '/ambio-map',
      triggerKind: 'slash command',
      restartAction: 'Restart CLI session',
      restartDetail: 'Run /skills reload in Copilot CLI, or exit and start a new terminal session.',
      added: 'Added Ambio and installed the /ambio-map Agent Skill for GitHub Copilot, in its CLI and in VS Code.',
      installExtras: (brief, projectRoot) => {
        const legacyPrompt = projectRoot && join(projectRoot, '.github', 'prompts', 'ambio-map.prompt.md')
        return legacyPrompt && removeGeneratedFile(legacyPrompt, brief) ? [legacyPrompt] : []
      },
    },

    // ── OpenAI Codex Family ──────────────────────────────────────────────────
    {
      id: 'codex',
      label: 'Codex CLI',
      familyId: 'codex',
      // Product names, not vendor names: every other family is listed as the
      // thing itself. GitHub Copilot keeps its prefix only because that is the
      // product's own name and "Copilot" alone collides with Microsoft's.
      familyLabel: 'Codex',
      modality: 'cli',
      modalityLabel: 'Codex CLI',
      sharedSurfaces: [
        { id: 'codex-ide', label: 'Codex IDE extension' },
        { id: 'codex-app', label: 'Codex desktop app' },
      ],
      configPath: () => codexConfig,
      serverLocations: projectRoot => [
        toml(codexConfig, 'setup'),
        ...(projectRoot ? [toml(join(projectRoot, '.codex', 'config.toml'))] : []),
      ],
      commandPath: () => skill(join(homeDir, '.agents')),
      command: '$ambio-map',
      triggerKind: 'skill command',
      restartAction: 'Start fresh Codex session',
      restartDetail: 'Exit the current terminal session and launch codex in your project.',
      added: 'Added Ambio and installed the $ambio-map skill. Restart Codex if it is not visible yet.',
    },

    // ── Grok Build ───────────────────────────────────────────────────────────
    {
      id: 'grok',
      label: 'Grok Build CLI',
      familyId: 'grok',
      familyLabel: 'Grok',
      modality: 'cli',
      modalityLabel: 'Grok Build CLI',
      configPath: () => grokConfig,
      inheritedServerLocations: projectRoot => [
        json(claudeCodeConfig, 'mcpServers'),
        json(cursorConfig, 'mcpServers'),
        ...(projectRoot ? grokProjectDirectories(projectRoot).flatMap(root => [
          json(join(root, '.mcp.json'), 'mcpServers'),
          json(join(root, '.cursor', 'mcp.json'), 'mcpServers'),
        ]) : []),
      ],
      inheritedSkillPaths: () => ['.agents', '.claude'].map(dir => skill(join(homeDir, dir))),
      serverLocations: projectRoot => [
        toml(grokConfig, 'setup'),
        ...(projectRoot ? grokProjectDirectories(projectRoot).map(root => toml(join(root, '.grok', 'config.toml'))) : []),
      ],
      commandPath: () => skill(grokDir),
      command: '/ambio-map',
      triggerKind: 'slash command',
      restartAction: 'Start fresh Grok session',
      restartDetail: 'Exit the current session and run grok in your project. Use /mcps to check Ambio and /ambio-map to map it.',
      added: 'Added Ambio and installed /ambio-map for Grok Build. Start a fresh Grok session.',
    },

    // ── Meta Muse Code ───────────────────────────────────────────────────────
    {
      id: 'muse',
      label: 'Muse Code CLI',
      familyId: 'muse',
      familyLabel: 'Muse',
      modality: 'cli',
      modalityLabel: 'Muse Code CLI',
      configPath: () => museConfig,
      inheritedSkillPaths: () => ['.agents', '.claude', '.codex'].map(dir => skill(join(homeDir, dir))),
      serverLocations: () => [json(museConfig, 'mcp_servers', 'setup')],
      entryDefaults: { transport: 'stdio', enabled: true, mode: 'optional' },
      commandPath: () => skill(museDir),
      command: '/ambio-map',
      triggerKind: 'slash command',
      restartAction: 'Start fresh Muse session',
      restartDetail: 'Exit the current session and run muse in your project. Trust the project to load its instructions; use /mcp to check Ambio and /ambio-map to map it.',
      added: 'Added Ambio and installed /ambio-map for Muse Code. Start a fresh Muse session.',
    },

    // ── Cursor Family ────────────────────────────────────────────────────────
    {
      id: 'cursor',
      label: 'Cursor (IDE)',
      familyId: 'cursor',
      familyLabel: 'Cursor',
      modality: 'desktop',
      modalityLabel: 'Cursor IDE',
      sharedSurfaces: [{ id: 'cursor-cli', label: 'cursor-agent CLI' }],
      configPath: () => cursorConfig,
      serverLocations: projectRoot => [
        json(cursorConfig, 'mcpServers', 'setup'),
        ...(projectRoot ? [json(join(projectRoot, '.cursor', 'mcp.json'), 'mcpServers', 'project')] : []),
      ],
      commandPath: () => skill(join(homeDir, '.cursor')),
      command: '/ambio-map',
      triggerKind: 'slash command',
      restartAction: 'Reload Window in Cursor',
      restartDetail: 'Press Cmd+Shift+P (or Ctrl+Shift+P) and run "Developer: Reload Window" or restart Cursor.',
      added: 'Added Ambio and installed the /ambio-map Agent Skill for Cursor. Start a new chat if it is not visible yet.',
    },

    // ── Windsurf Family ──────────────────────────────────────────────────────
    {
      id: 'windsurf',
      label: 'Windsurf (Cascade)',
      familyId: 'windsurf',
      familyLabel: 'Windsurf',
      modality: 'desktop',
      modalityLabel: 'Windsurf IDE',
      configPath: () => windsurfConfig,
      serverLocations: projectRoot => [
        json(windsurfConfig, 'mcpServers', 'setup'),
        json(join(devinDir, 'mcp_config.json'), 'mcpServers', 'setup'),
        ...(projectRoot ? [json(join(projectRoot, '.devin', 'mcp_config.local.json'), 'mcpServers')] : []),
      ],
      retiredLocations: () => formerDevinDir === devinDir ? [] : [json(join(formerDevinDir, 'mcp_config.json'), 'mcpServers')],
      retiredSkillPaths: () => formerDevinDir === devinDir ? [] : [skill(formerDevinDir)],
      commandPath: () => skill(join(homeDir, '.codeium', 'windsurf')),
      additionalCommandPaths: () => [skill(devinDir)],
      command: '/ambio-map',
      triggerKind: 'slash command',
      restartAction: 'Restart Windsurf',
      restartDetail: 'Quit and relaunch Windsurf or click the Refresh icon in the MCP Cascade panel.',
      added: 'Added Ambio and installed its Agent Skill for Windsurf Cascade and Devin Local.',
    },

    // ── Google Antigravity Family ────────────────────────────────────────────
    {
      id: 'antigravity',
      label: 'Antigravity (App & IDE)',
      familyId: 'antigravity',
      familyLabel: 'Antigravity',
      modality: 'desktop',
      modalityLabel: 'Antigravity (App & IDE)',
      sharedSurfaces: [{ id: 'antigravity-cli', label: 'Antigravity CLI (agy)' }],
      configPath: () => antigravityConfig,
      serverLocations: projectRoot => [
        json(antigravityConfig, 'mcpServers', 'setup'),
        json(join(homeDir, '.gemini', 'antigravity-ide', 'mcp_config.json'), 'mcpServers'),
        ...(projectRoot ? [json(join(projectRoot, '.agents', 'mcp_config.json'), 'mcpServers', 'project')] : []),
      ],
      commandPath: () => skill(join(homeDir, '.gemini', 'config')),
      command: 'Use the ambio-map skill',
      triggerKind: 'skill command',
      restartAction: 'Reload Window in Antigravity',
      restartDetail: 'Press Cmd+Shift+P (or Ctrl+Shift+P) and choose "Reload Window" or start a new agent chat.',
      added: 'Added Ambio and installed the ambio-map Agent Skill for Antigravity.',
      installExtras: () => [allowAmbioInAntigravityCli(homeDir)].filter((path): path is string => !!path),
      uninstallExtras: () => [disallowAmbioInAntigravityCli(homeDir)].filter((path): path is string => !!path),
    },

    // ── JetBrains IDE Family ─────────────────────────────────────────────────
    // One file per person for every IDE: AI Assistant's since 2025.3, and Air's
    // beside it.
    {
      id: 'jetbrains',
      label: 'JetBrains (AI Assistant)',
      familyId: 'jetbrains',
      familyLabel: 'JetBrains',
      modality: 'editor',
      modalityLabel: 'JetBrains AI Assistant',
      configPath: () => jetbrainsConfig,
      detectOnly: () => jetbrainsDirectories.length > 0,
      serverLocations: () => [
        json(jetbrainsConfig, 'mcpServers', 'setup'),
        json(join(homeDir, '.jetbrains', 'mcp', 'mcp.json'), 'mcpServers', 'setup'),
      ],
      retiredLocations: () => [
        ...jetbrainsDirectories.map(dir => join(dir, 'options', 'llm.mcpServers.xml')),
        join(appDataDir, 'JetBrains', 'options', 'llm.mcpServers.xml'),
        ...(overrides.jetbrains && overrides.jetbrains !== jetbrainsConfig ? [overrides.jetbrains] : []),
      ].map(path => ({ format: 'xml' as const, path })),
      command: 'Prompt AI Assistant in chat to map this project',
      triggerKind: 'chat prompt',
      promptText: "Use the Ambio MCP tools (get_architecture, edit_systems) to map this codebase's architecture into a tree of semantic systems.",
      restartAction: oldJetBrains ? 'Update your JetBrains IDE' : 'Turn Ambio on in your JetBrains IDE',
      restartDetail: oldJetBrains
        ? 'AI Assistant reads this setup from version 2025.3 on. In an older IDE, add Ambio by hand in Settings | Tools | AI Assistant | Model Context Protocol (MCP).'
        : 'Restart the IDE. New servers can start switched off: turn on Ambio in Settings | Tools | AI Assistant | Model Context Protocol (MCP), or in Settings | AI | Air | MCP Servers.',
      added: 'Added Ambio for JetBrains AI Assistant and Air.',
    },

    // ── Zed Editor Family ────────────────────────────────────────────────────
    {
      id: 'zed',
      label: 'Zed Editor',
      familyId: 'zed',
      familyLabel: 'Zed',
      modality: 'editor',
      modalityLabel: 'Zed Editor',
      configPath: () => zedConfig,
      serverLocations: () => [json(zedConfig, 'context_servers', 'setup')],
      // Older versions of Zed ignore a manually added context server unless it
      // declares source: "custom"; current ones accept it.
      entryDefaults: { source: 'custom' },
      command: 'Ask Zed AI Assistant to map this project',
      triggerKind: 'chat prompt',
      promptText: "Use Ambio's tools to map this codebase's architecture into a semantic system tree.",
      restartAction: 'Restart Zed',
      restartDetail: 'Restart Zed or open Settings -> AI -> MCP Servers to verify the active connection.',
      added: 'Added Ambio to Zed settings.json context_servers.',
    },
  ]
  return hosts.map(({ added, ...spec }) => {
    const host: HostDescriptor = {
      ...spec,
      ruleFiles: projectRoot => agentRuleFiles(spec.id, projectRoot),
      ruleCleanupFiles: projectRoot => agentRuleCleanupFiles(spec.id, projectRoot),
      promptText: spec.promptText ? `${spec.promptText}\n\n${AGENT_GUIDE}` : undefined,
      install: (command, args, brief, projectRoot) => installHost(host, added, command, args, brief, projectRoot),
    }
    return host
  })
}

/**
 * Which hosts look present on this machine.
 */
export function detectHosts(
  homeDir = home(),
  explicitAppDataDir?: string,
  platform: NodeJS.Platform = process.platform,
  overrides: ConfigOverrides = {},
  env: NodeJS.ProcessEnv = homeDir === home() ? process.env : {},
): Record<string, boolean> {
  const seen: Record<string, boolean> = {}
  const homeResolved = resolve(homeDir)
  for (const host of buildHosts(homeDir, explicitAppDataDir, platform, overrides, env)) {
    if (host.detectOnly) { seen[host.id] = host.detectOnly() || !!overrides[host.id]; continue }
    const configPath = host.configPath()
    const parent = resolve(join(configPath, '..'))
    // A config folder of the host's own (~/.codex, ~/.cursor) is good evidence
    // the tool is installed. The home directory is not: it exists for
    // everyone, so counting it marks every such host present on every machine.
    const parentIsEvidence = parent !== homeResolved && fs.existsSync(parent)

    seen[host.id] = parentIsEvidence ||
      fs.existsSync(configPath) ||
      (host.detectPaths?.() ?? []).some(path => fs.existsSync(path)) ||
      host.serverLocations().some(location => location.role === 'setup' && fs.existsSync(location.path))
  }
  return seen
}
