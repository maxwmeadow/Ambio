import { _electron as electron, expect, test } from '@playwright/test'
import { createHmac, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { InstructionFileText, InstructionSaveResult, MemoryView } from '../../src/shared/memory'
import { pairWithHost, RemoteClient } from '../../src/shared/remote/client/remoteClient'
import { parsePairingUrl } from '../../src/shared/remote/protocol'
import { appWindow } from './appWindow'

/**
 * A phone reads and changes the instruction files of the checkout its
 * conversation works in, not of the one the desktop's map shows. Loopback
 * stands in for Tailscale, and the agent only has to be found.
 */
test('a phone changes the files its own conversation reads', async () => {
  test.setTimeout(90_000)
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-memory-phone-')))
  const root = path.join(home, 'project'), worktree = path.join(home, 'worktree'), bin = path.join(home, 'bin')
  for (const dir of [root, worktree, bin, path.join(home, '.ambio', 'delivery')]) fs.mkdirSync(dir, { recursive: true })
  // The same file in both, so only the checkout tells them apart.
  for (const checkout of [root, worktree]) fs.writeFileSync(path.join(checkout, 'AGENTS.md'), 'Run the tests.\n')
  fs.writeFileSync(path.join(worktree, 'GEMINI.md'), 'Only on this branch.\n')
  fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'agy.exe' : 'agy'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Memory fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  const key = 'a'.repeat(64)
  fs.writeFileSync(path.join(home, '.ambio', 'delivery', `${key}.json`), JSON.stringify({ key, workspaceId: 'demo', messageId: 'm1', threadId: 'branch', hostId: 'antigravity-cli',
    rootPath: worktree, state: 'completed', startedAt: 1, endedAt: 2, note: 'Work', tasks: [{ id: 'b1', kind: 'command', title: 'npm run dev', state: 'completed', stop: 'task', startedAt: 1, endedAt: 2 }], logPath: path.join(home, 'run.log') }))
  const { ELECTRON_RUN_AS_NODE: _node, CLAUDE_CONFIG_DIR: _claude, CODEX_HOME: _codex, GROK_HOME: _grok, ...env } = process.env
  const launchPath = process.platform === 'win32' ? [bin, path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32')].join(path.delimiter) : bin
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, PATH: launchPath, AMBIO_E2E: '1', AMBIO_E2E_AGENTS: '1', AMBIO_E2E_REMOTE_LOOPBACK: '1' },
  })
  try {
    const page = await appWindow(app)
    await page.waitForURL(/e2e=1/)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Devices', exact: true }).click()
    await settings.getByText('Other ways to connect').click()
    await settings.getByRole('button', { name: 'Use Tailscale only' }).click()
    await expect(settings).toContainText(/On, at 127\.0\.0\.1:\d+ on Tailscale\./)
    const { url } = await page.evaluate(() => window.ambio.remote.pair(['demo'], 'edits'))
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const platform = {
      WebSocket: globalThis.WebSocket as never,
      devicePublicKey: publicKey.export({ format: 'jwk' }).x as string,
      sign: async (message: string) => sign(null, Buffer.from(message), privateKey).toString('base64url'),
      verify: async (key: string, message: string, signature: string) => verify(null, Buffer.from(message), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(signature, 'base64url')),
      hmacSha256: async (key: string, message: string) => createHmac('sha256', key).update(message).digest('base64url'),
      newId: () => randomUUID(),
    }
    const phone = new RemoteClient(platform, await pairWithHost(platform, parsePairingUrl(url)!, 'Test iPhone'))
    try {
      phone.connect()
      await expect.poll(() => phone.connection.kind).toBe('online')
      const listed = async (conversationId?: string) => (await phone.request<MemoryView>('memory.list', { workspaceId: 'demo', ...(conversationId ? { conversationId } : {}) })).files.map(file => file.id)
      expect(await listed()).toEqual(['AGENTS.md'])
      expect(await listed('branch')).toEqual(['AGENTS.md', 'GEMINI.md'])

      const at = { workspaceId: 'demo', conversationId: 'branch', fileId: 'AGENTS.md' }
      const file = await phone.request<InstructionFileText>('memory.file', at)
      const saved = await phone.request<InstructionSaveResult>('memory.saveFile', { ...at, text: 'Run make check.\n', hash: file.hash })
      expect(saved.status).toBe('saved')
      expect(fs.readFileSync(path.join(worktree, 'AGENTS.md'), 'utf8')).toBe('Run make check.\n')
      expect(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8')).toBe('Run the tests.\n')

      // What its agent ran in the background reaches the phone too.
      const tasks = await phone.request<Array<{ id: string }>>('task.list', { workspaceId: 'demo', conversationId: 'branch', all: true })
      expect(tasks.map(task => task.id)).toEqual(['b1'])
    } finally { phone.close() }
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
