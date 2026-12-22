import { _electron as electron, expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

const DAY = 24 * 60 * 60 * 1000

test('Ctrl+K finds what was said months ago and opens the conversation at the words', async () => {
  test.setTimeout(90_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-search-'))
  const profile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(profile)) fs.mkdirSync(dir, { recursive: true })
  const projects = ['demo', 'other'].map(id => ({ id, name: id === 'demo' ? 'Demo project' : 'Other project', rootPath: path.join(home, id), ignoredPaths: [], createdAt: 1 }))
  for (const project of projects) fs.mkdirSync(project.rootPath)
  fs.mkdirSync(path.join(home, '.ambio'))
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify(projects))

  const now = Date.now()
  const message = (id: string, threadId: string, at: number, note: string, body: string) => ({
    workspaceId: 'demo', sheetId: null, selection: '[]', changeSummary: '', deliveryMode: 'addressed',
    id, threadId, note, status: 'answered', createdAt: at, reply: { body, agent: 'codex', createdAt: at + 1000 },
  })
  const filler = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} about something else entirely.`).join('\n\n')
  const old = [
    message('old-1', 'old-1', now - 90 * DAY, 'Resume after the limit', `${filler}\n\nEnd the turn when the **usage** reset is due.`),
    message('old-2', 'old-1', now - 89 * DAY, 'And Claude Code?', `The same usage reset applies.\n\n${filler}`),
  ]
  const recent = [message('new-1', 'new-1', now - 1000, 'Something recent', 'Nothing to see.')]

  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const app = await electron.launch({ args: ['.'], env: { ...env, HOME: home, USERPROFILE: home, ...profile, AMBIO_E2E: '1', AMBIO_API_TOKEN: 'ambio-isolated-search-test-token-12345' } })
  try {
    const page = await appWindow(app)
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1440, height: 940 })
    // Main reads archd's messages itself, to index them.
    await app.evaluate((_, said) => {
      globalThis.fetch = (async (input: string) => {
        const url = new URL(String(input))
        const messages = url.pathname === '/api/canvas/said' && url.searchParams.get('after') === '0' ? said[url.searchParams.get('workspace') as 'demo' | 'other'] ?? [] : []
        return new Response(JSON.stringify({ messages }), { status: 200 })
      }) as typeof fetch
    }, {
      demo: old.map(item => ({ id: item.id, threadId: item.threadId, note: item.note, createdAt: item.createdAt, agent: 'codex', replies: [item.reply], changedAt: item.reply.createdAt })),
      other: [{ id: 'o1', threadId: 'o1', note: 'Usage reset in the other project', createdAt: now - 5 * DAY, changedAt: now - 5 * DAY }],
    })
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url())
      const body = url.pathname !== '/api/canvas/history' ? []
        // The old conversation is only read when it is asked for by itself.
        : { messages: url.searchParams.get('thread') === 'old-1' ? [...old].reverse() : url.searchParams.get('thread') ? [] : recent, nextCursor: '', availableCount: 0 }
      await route.fulfill({ json: body })
    })
    await page.reload()
    await expect(page.getByRole('button', { name: /^Message agent/ })).toBeVisible()
    await expect.poll(() => page.evaluate(async () => (await window.ambio.searchConversations(['other'], 'usage reset')).length)).toBe(1)

    await page.keyboard.press('ControlOrMeta+K')
    const search = page.getByRole('dialog', { name: 'Search the project' })
    await search.getByRole('textbox').fill('usage reset')
    const row = search.getByRole('option', { name: /Resume after the limit/ })
    await expect(row.locator('mark').first()).toHaveText(/usage/)
    await expect(search.getByRole('option')).toHaveCount(1)
    await page.screenshot({ path: 'test-results/conversation-search-results.png' })

    await search.getByRole('button', { name: 'Search all projects' }).click()
    const all = page.getByRole('dialog', { name: 'Search all projects' })
    await expect(all.getByRole('option')).toHaveCount(2)
    await expect(all.getByRole('option').first()).toContainText('Other project')
    await page.screenshot({ path: 'test-results/conversation-search-everywhere.png' })
    await all.getByRole('button', { name: 'Search this project only' }).click()

    await search.getByRole('textbox').fill('nothing says this')
    await expect(search.getByText('No matches')).toBeVisible()
    await page.screenshot({ path: 'test-results/conversation-search-none.png' })

    // Words split by markup, deep in a long answer.
    await search.getByRole('textbox').fill('end the turn when the usage')
    await expect(row).toBeVisible()
    await row.click()
    const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
    await expect(inbox.getByRole('button', { name: 'Conversation: Resume after the limit' })).toBeVisible()
    const find = inbox.getByRole('search', { name: 'Matches in this conversation' })
    await expect(find.getByRole('status')).toHaveText('1 of 1')
    await expect(inbox.getByText('End the turn when the')).toBeInViewport()

    await page.keyboard.press('ControlOrMeta+K')
    await search.getByRole('textbox').fill('usage reset')
    await row.click()
    // The newest match is the one the result showed.
    await expect(find.getByRole('status')).toHaveText('2 of 2')
    await expect(inbox.getByText('The same usage reset applies.')).toBeInViewport()
    await page.screenshot({ path: 'test-results/conversation-search-landing.png' })
    await find.getByRole('button', { name: 'Next match' }).click()
    await expect(find.getByRole('status')).toHaveText('1 of 2')
    await expect(inbox.getByText('End the turn when the')).toBeInViewport()
    const lit = () => page.evaluate(() => [...(CSS as any).highlights.get('ambio-find-current') ?? []].map(range => range.toString()))
    expect(await lit()).toEqual(['usage reset'])
    await find.getByRole('button', { name: 'Close matches' }).click()
    await expect(find).toHaveCount(0)
    expect(await lit()).toEqual([])
  } finally { await app.close() }
})
