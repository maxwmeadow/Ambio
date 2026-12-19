import { _electron as electron, expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

test('a phone handoff selects its thread and source range before confirming', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-handoff-'))
  const profile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(profile)) fs.mkdirSync(dir, { recursive: true })
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const app = await electron.launch({ args: ['.'], env: { ...env, HOME: home, USERPROFILE: home, ...profile, AMBIO_E2E: '1' } })
  try {
    const page = await appWindow(app)
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1440, height: 940 })
    const messages = ['Inspect drafts', 'Unrelated thread'].map((note, i) => ({
      workspaceId: 'demo', sheetId: null, selection: '[]', changeSummary: '', deliveryMode: 'addressed',
      id: 'draft-' + i, threadId: 'draft-' + i, note, status: 'answered', createdAt: Date.now() - 3000 + i,
      reply: { body: 'Answer for ' + note, agent: 'Codex', createdAt: Date.now() - 2000 + i },
    }))
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url())
      const body = url.pathname === '/api/canvas/history' ? { messages, nextCursor: '', availableCount: 1 }
        : url.pathname.endsWith('/source') ? { content: 'one\ntwo\nthree\nfour', relPath: 'draft.ts', language: 'typescript' } : []
      await route.fulfill({ json: body })
    })
    await page.reload()
    await expect(page.getByRole('button', { name: /^Message agent/ })).toBeVisible()
    const result = await app.evaluate(({ BrowserWindow, ipcMain }) => new Promise<string>(resolve => {
      ipcMain.once('app:conversation-opened', (_event, ticket) => resolve(ticket))
      BrowserWindow.getAllWindows()[0].webContents.send('app:open-conversation', {
        workspaceId: 'demo', threadId: 'draft-0', ticket: 'handoff-ticket',
        file: { fileId: 'draft', relPath: 'draft.ts', lineStart: 2, lineEnd: 3 },
      })
    }))
    expect(result).toBe('handoff-ticket')
    await expect(page.getByRole('button', { name: 'Conversation: Inspect drafts' })).toBeVisible()
    const request = await page.evaluate(() => {
      const state = (window as any).__ambioSourcePreviewStore.getState()
      return state.tabs.find((tab: { id: string }) => tab.id === state.active)?.request
    })
    expect(request).toMatchObject({ workspaceId: 'demo', fileId: 'draft', lineStart: 2, lineEnd: 3, wholeFile: false })
  } finally { await app.close() }
})
