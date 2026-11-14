import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { join } from 'node:path'
import type { AgentCommand } from '../src/shared/agentCommands.ts'
import type { ModelOption } from '../src/shared/agentDelivery.ts'
import type { DriverLauncher } from './agentDrivers.ts'
import { antigravityModels, readAgentOutput, validModel } from './agentModels.ts'
import { antigravityOptions, inspectAntigravity } from './antigravityTransport.ts'

interface Catalog {
  models: ModelOption[]
  commands: AgentCommand[]
  refreshedAt?: number
}

const CATALOG_MAX_AGE_MS = 24 * 60 * 60_000

/** The saved choices belong to one local CLI installation and profile. */
export class AntigravityCatalog {
  private pending = new Map<string, Promise<Catalog>>()
  private failures = new Map<string, { error: unknown; retryAt: number }>()
  private directory: string
  private consoleLauncher?: string
  private changed: () => void

  constructor(directory: string, consoleLauncher?: string, changed: () => void = () => {}) {
    this.directory = directory
    this.consoleLauncher = consoleLauncher
    this.changed = changed
  }

  private file(launcher: DriverLauncher): string {
    const key = createHash('sha256').update(JSON.stringify([launcher.command, launcher.args, launcher.bundledNode,
      process.env.GEMINI_DIR, process.env.XDG_CONFIG_HOME])).digest('hex')
    return join(this.directory, `${key}.json`)
  }

  read(launcher: DriverLauncher): Catalog {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file(launcher), 'utf8'))
      if (Array.isArray(saved?.models) && Array.isArray(saved?.commands)
        && saved.models.every((model: ModelOption) => validModel(model?.id) && typeof model.label === 'string'
          && (model.transport === 'acp' || model.transport === 'print'))
        && saved.commands.every((command: AgentCommand) => typeof command?.name === 'string' && typeof command.description === 'string')) return saved
    } catch { /* first use or an unreadable catalog */ }
    return { models: [], commands: [] }
  }

  /** A cold picker waits for choices. A stale picker keeps its saved choices. */
  async load(launcher: DriverLauncher, now = Date.now()): Promise<Catalog> {
    const saved = this.read(launcher)
    if (saved.models.length && typeof saved.refreshedAt === 'number' && now - saved.refreshedAt < CATALOG_MAX_AGE_MS) return saved

    const file = this.file(launcher)
    const failure = this.failures.get(file)
    const pending = this.pending.get(file)
    if (!pending && failure && now < failure.retryAt) {
      if (saved.models.length) return saved
      throw failure.error
    }
    const refresh = pending ?? this.refresh(launcher)
    if (!saved.models.length) return refresh
    void refresh.catch(() => {}) // Keep the last successful catalog available.
    return saved
  }

  private save(file: string, catalog: Catalog): void {
    const temp = `${file}.${randomUUID()}.tmp`
    fs.mkdirSync(this.directory, { recursive: true })
    try {
      fs.writeFileSync(temp, JSON.stringify(catalog))
      fs.renameSync(temp, file)
    } finally {
      fs.rmSync(temp, { force: true })
    }
    this.changed()
  }

  refresh(launcher: DriverLauncher): Promise<Catalog> {
    const file = this.file(launcher)
    const existing = this.pending.get(file)
    if (existing) return existing
    const probe = this.consoleLauncher
      ? { ...launcher, command: this.consoleLauncher, args: ['agent-catalog', launcher.command, ...launcher.args] }
      : launcher
    // Let each Windows console shut down before starting the next probe.
    // Both processes can start the vendor's per-user helpers.
    const task = (async () => {
      const output = await readAgentOutput(probe, ['models'], true)
      const session = await inspectAntigravity(probe)
      const print = antigravityModels(output)
      const models = antigravityOptions(print, session).filter(option => validModel(option.id) && typeof option.label === 'string')
      const saved = this.read(launcher)
      if (!models.length || (!session && saved.models.some(model => model.transport === 'acp'))) {
        throw new Error('Could not refresh Antigravity models. Check that Antigravity CLI is signed in, then try again.')
      }
      if (!print.length && saved.models.some(model => model.transport === 'print' || model.printIds?.length)) {
        throw new Error('Could not refresh Antigravity’s print models. The saved model list is still available.')
      }
      const catalog = { models, commands: session?.commands ?? saved.commands, refreshedAt: Date.now() }
      this.save(file, catalog)
      this.failures.delete(file)
      return catalog
    })().catch(error => {
      this.failures.set(file, { error, retryAt: Date.now() + 60_000 })
      throw error
    }).finally(() => this.pending.delete(file))
    this.pending.set(file, task)
    return task
  }

  /** A live session only reports thinking settings for its current model. */
  observe(launcher: DriverLauncher, session: unknown): void {
    const file = this.file(launcher)
    if (this.pending.has(file)) return
    try {
      const saved = this.read(launcher)
      const reported = antigravityOptions([], session).filter(option => validModel(option.id) && typeof option.label === 'string')
      if (!reported.length) return
      const acp = reported.map(option => {
        const existing = saved.models.find(model => model.id === option.id && model.transport === 'acp')
        if (!existing) return option
        return {
          ...option,
          ...(existing.thinkingLevels && !option.thinkingLevels ? { thinkingLevels: existing.thinkingLevels, defaultThinking: existing.defaultThinking } : {}),
          aliases: [...new Set([...(option.aliases ?? []), ...(existing.aliases ?? [])])],
          printIds: existing.printIds,
        }
      })
      const ids = new Set(acp.flatMap(model => [model.id, ...(model.aliases ?? [])]))
      const models = [...acp.filter(option => !acp.some(model => model.aliases?.includes(option.id))),
        ...saved.models.filter(option => option.transport === 'print' && !ids.has(option.id))]
      if (JSON.stringify(models) !== JSON.stringify(saved.models)) this.save(file, { ...saved, models })
    } catch { /* catalog updates should never interrupt a turn */ }
  }
}
