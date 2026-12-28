import { toolRow } from './agentActivity.ts'
import type { AgentFileTarget, AgentStepWork } from './agentFileActivity.ts'
import { shellWork } from './shellWork.ts'

/**
 * What one tool call amounts to, the same for every agent: the files it names
 * and, for one that is not about files, what kind of work it is. The agent's
 * pointer on the map says this (canvas/agentCursors.ts).
 */

const PICTURE = /\.(png|jpe?g|gif|webp|bmp|heic|svg)$/i
const file = (path: string, operation: 'read' | 'write' | 'look'): AgentStepWork => ({ files: [{ path, operation }], does: [] })
const only = (does: AgentStepWork['does'][number], label?: string): AgentStepWork => ({ files: [], does: [does], ...(label ? { label } : {}) })

/** `unity-mcp` reads "Unity": the app a tool server stands for. */
export function serverName(server: string): string {
  const words = server.replace(/([-_ ]?(mcp|server|tools))+$/i, '').split(/[-_\s]+/).filter(Boolean)
  return words.map(word => word[0].toUpperCase() + word.slice(1)).join(' ')
}

/** The app behind a tool from another MCP server, whichever way the agent spells it. */
function appOf(text: string): string | undefined {
  const through = /(?:^|__|· |\s)ambio-tools(?:__| · )([\w-]+?)__/.exec(text)
  if (through) return serverName(through[1])
  const direct = /^(?:run\s+)?mcp__([\w-]+?)__\w/i.exec(text) ?? /^(?:run\s+)?mcp_([a-z0-9-]+)_\w/i.exec(text)
  return direct && !/^ambio$/i.test(direct[1]) ? serverName(direct[1]) : undefined
}

export function stepWork(step: { text: string; command?: string; targets?: readonly AgentFileTarget[] }, root: string): AgentStepWork | undefined {
  const shell = step.command ? shellWork(step.command, root) : undefined
  // An agent that says which files a command read is believed where the command itself names none.
  if (shell && (shell.files.length || !step.targets?.length)) return shell
  if (step.targets?.length) {
    const files = step.targets.map(target => ({ path: target.path, operation: target.operation === 'read' ? 'read' as const : 'write' as const }))
    return { files, does: files.every(item => item.operation === 'read' && PICTURE.test(item.path)) ? ['picture'] : shell?.does ?? [] }
  }
  const app = appOf(step.text)
  if (app) return only('app', app)
  const { badge, tool, target } = toolRow(step.text)
  if (badge === 'Ambio') {
    if (/^(sessions|team)$/.test(tool)) return /^(start|delegate|spawn)\b/.test(target) ? only('team') : /^(send|message)\b/.test(target) ? only('message') : only('agents')
    if (tool === 'screen' || tool === 'browser') return only('app', 'Ambio')
    return only(/^(edit|create|update|delete|move|assign)_/.test(tool) ? 'map-write' : 'map')
  }
  if (/^(TaskStop|KillShell|KillBash)$/i.test(tool)) return only('stop')
  if (/^(BashOutput|TaskOutput|wait|schedule|Monitor)$/i.test(tool)) return only('wait')
  if (/^(ToolSearch|TodoWrite|AskUserQuestion|update_plan|ExitPlanMode|EnterPlanMode|Skill|Auto review)$/i.test(tool)) return undefined
  if (/^web|\bon web$/i.test(tool) || badge === 'Web' || / on Web$/.test(target)) return only('web')
  switch (badge) {
    case 'Run': return target ? shellWork(target, root) : only('run')
    case 'Read': { const path = target || tool; return PICTURE.test(path) ? only('picture') : path && !/^(read|view)$/i.test(path) ? file(path, 'read') : undefined }
    case 'Edit': return target ? { files: target.split(', ').map(path => ({ path, operation: 'write' as const })), does: [] } : undefined
    case 'Search': return { files: target ? [{ path: target, operation: 'look' }] : [], does: ['search'] }
    case 'List': return { files: target ? [{ path: target, operation: 'look' }] : [], does: ['list'] }
    case 'Agent': return only('team')
    default: return undefined
  }
}
