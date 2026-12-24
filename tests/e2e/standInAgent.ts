import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * An agent Ambio can run, for specs that send a message but are not about the
 * agent: Send needs one, since only agents Ambio runs take a message
 * (DECISIONS 2026-11-16). These specs keep their requests in the renderer's
 * stand-in archd, so starting the agent stops at reading the request and the
 * stand-in never runs. agent-delivery.spec.ts covers agents that do run.
 */
export function standInAgentEnv(): Record<string, string> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-stand-in-'))
  const bin = path.join(home, 'bin')
  const source = fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-agent-sdk.cjs'), 'utf8')
  const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
  fs.mkdirSync(path.dirname(script), { recursive: true })
  fs.writeFileSync(script, source)
  if (process.platform !== 'win32') fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${source}`, { mode: 0o755 })
  // Only the stand-in, the system's folders and Git's are on PATH. An agent
  // installed on this computer would be found before it: on Windows Ambio looks
  // for a claude.exe in every folder before any npm package.
  const windows = process.platform === 'win32'
  const git = (process.env.PATH ?? '').split(path.delimiter).find(dir => dir && fs.existsSync(path.join(dir, windows ? 'git.exe' : 'git')))
  const system = windows ? [path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32')] : ['/usr/bin', '/bin']
  return { PATH: [bin, ...system, ...(git ? [git] : [])].join(path.delimiter), AMBIO_E2E_AGENTS: '1' }
}

/** The Send button while the stand-in agent is chosen. */
export const START_STAND_IN = /^Start Claude Code/
