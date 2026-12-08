import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelOption } from '../src/shared/agentDelivery.ts'
import type { AgentCommand } from '../src/shared/agentCommands.ts'
import { ANTIGRAVITY_CLI_ENV, type DriverLauncher } from './agentDrivers.ts'
import { AcpClient } from './acpClient.ts'

/** Combine vendor catalogs; no model-family or client-identity guesses. */
export function antigravityOptions(print: ModelOption[], session: any): ModelOption[] {
  const legacy: Array<{ modelId: string; name: string }> = session?.models?.availableModels ?? []
  const config: any[] = session?.configOptions ?? []
  const choices = (option: any): any[] => (option?.options ?? []).flatMap((item: any) => Array.isArray(item.options) ? item.options : [item])
  const model = config.find(option => option.category === 'model' || option.id === 'model')
  const thoughtIn = (options: any[]) => options.find(option => option.category === 'thought_level' || option.id === 'thought_level')
  // A thinking level belongs to one model. The session reports it for its
  // current model; the catalog probe reads every model's (optionsByModel).
  // Without that, only the current model is known to have one.
  const byModel: Record<string, any[]> | undefined = session?.optionsByModel
  const thoughtFor = (id: string) => byModel?.[id] ? thoughtIn(byModel[id]) : id === model?.currentValue ? thoughtIn(config) : undefined
  const acp: ModelOption[] = choices(model).map(item => {
    const thought = thoughtFor(item.value)
    const thinkingLevels = choices(thought).map(level => ({ id: level.value, label: level.name }))
    return {
      id: item.value, label: item.name, transport: 'acp' as const,
      aliases: legacy.filter(entry => entry.modelId === item.value || thinkingLevels.some(level => entry.modelId === `${item.value}-${level.id}`)).map(entry => entry.modelId),
      ...(thinkingLevels.length ? { thinkingLevels, defaultThinking: thought.currentValue } : {}),
    }
  })
  for (const entry of legacy) if (!acp.some(item => item.id === entry.modelId || item.aliases?.includes(entry.modelId))) acp.push({ id: entry.modelId, label: entry.name, transport: 'acp' })
  for (const option of acp) option.printIds = print.filter(item => item.id === option.id || option.aliases?.includes(item.id)).map(item => item.id)
  return [...acp, ...print.filter(entry => !acp.some(item => item.id === entry.id || item.aliases?.includes(entry.id))).map(entry => ({ ...entry, transport: 'print' as const }))]
}

/** An explicit model chooses the transport once; retained sessions never change it. */
export function antigravityRoute(models: ModelOption[], selected: string | undefined, pinned?: 'acp' | 'print', thinking?: string): { transport: 'acp' | 'print'; model?: string; thinking?: string } {
  const option = selected ? models.find(item => item.id === selected || item.aliases?.includes(selected)) : undefined
  if (selected && !option && pinned !== 'print') throw new Error('This model is missing from the Antigravity catalog. Use Refresh models to look up your available models.')
  const transport = pinned ?? option?.transport ?? 'print'
  const level = thinking ?? option?.thinkingLevels?.find(level => selected === `${option.id}-${level.id}`)?.id
  if (transport === 'acp' && selected && option?.transport !== 'acp') throw new Error('This conversation uses Antigravity’s Gemini connection. Start a new conversation to use this model; your existing conversation is kept.')
  // A retained print conversation can still use models also offered over ACP.
  if (transport === 'print' && option?.transport === 'acp') {
    const alias = level ? option.printIds?.find(id => id === `${option.id}-${level}`)
      : option.printIds?.find(id => id === selected) ?? option.printIds?.find(id => id === `${option.id}-${option.defaultThinking}`) ?? option.printIds?.[0]
    if (!alias) throw new Error('This model is only offered through the Gemini connection. Start a new conversation to use it.')
    return { transport, model: alias }
  }
  return { transport, ...(selected ? { model: transport === 'acp' ? option!.id : selected } : {}), ...(transport === 'acp' && level ? { thinking: level } : {}) }
}

/** Inspect one empty vendor session without sending a prompt or supplying MCP servers. */
export function inspectAntigravity(launcher: DriverLauncher, spawnProcess: typeof spawn = spawn): Promise<any> {
  return new Promise(resolve => {
    const cwd = fs.mkdtempSync(join(tmpdir(), 'ambio-agy-catalog-'))
    const child = spawnProcess(launcher.command, [...launcher.args, 'acp'], { cwd, shell: false, windowsHide: true, env: { ...process.env, ...ANTIGRAVITY_CLI_ENV, ...(launcher.bundledNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, stdio: ['pipe', 'pipe', 'ignore'] })
    let buffer = '', finished = false
    const decoder = new StringDecoder('utf8')
    let discovered: any
    let commands: AgentCommand[] | undefined
    let commandsReceived!: () => void
    const listedCommands = new Promise<void>(done => { commandsReceived = done })
    const client = new AcpClient({ cwd, prompt: '', readOnly: true, mcpServers: [], send: line => child.stdin?.write(`${line}\n`), onSession: () => {}, onEvent: () => {},
      onCommands: list => { commands = list; commandsReceived() },
    })
    const finish = (session?: any) => {
      if (finished) return
      finished = true; discovered = session; clearTimeout(timer); client.close(); child.stdin?.end(); child.kill()
    }
    const timer = setTimeout(() => finish(), 30000)
    child.stdin?.on('error', () => {})
    child.on('error', () => finish())
    child.on('close', () => {
      finish()
      // Only the scratch directory created above is removed, after process exit.
      fs.rm(cwd, { recursive: true, force: true }, () => {})
      resolve(discovered)
    })
    child.stdout?.on('data', chunk => {
      buffer += decoder.write(chunk)
      if (buffer.length > 1024 * 1024) { finish(); return }
      const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? ''
      for (const line of lines) client.receive(line)
    })
    child.once('spawn', () => {
      void client.open().then(async session => {
        // Without this, the current model's options would be taken for every model's.
        const optionsByModel = await client.optionsByModel().catch(() => undefined)
        if (!commands && !finished) {
          let wait: ReturnType<typeof setTimeout> | undefined
          await Promise.race([listedCommands, new Promise<void>(done => { wait = setTimeout(done, 3000) })])
          clearTimeout(wait)
        }
        let closeTimeout: ReturnType<typeof setTimeout> | undefined
        await Promise.race([client.disposeSession().catch(() => {}), new Promise<void>(done => { closeTimeout = setTimeout(done, 500) })])
        clearTimeout(closeTimeout)
        finish({ ...session, optionsByModel, commands })
      }, () => finish()).catch(() => finish())
    })
  })
}
