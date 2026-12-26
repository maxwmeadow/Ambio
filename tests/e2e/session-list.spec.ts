import { _electron as electron, expect, test } from '@playwright/test'
import { skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'
import { openDrawer } from './drawers'
import { isolatedHomeEnv } from './isolatedHome'

/**
 * Sessions lists every conversation of the project in an order of its own,
 * however few of the messages are read, and an open conversation reads only
 * its own (WORK `sessions-from-loaded-page`).
 */
test('Sessions shows every conversation in one order, and Load earlier messages loads only the open one', async () => {
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const app = await electron.launch({ args: ['.'], env: { ...env, ...isolatedHomeEnv(), AMBIO_E2E: '1' } })
  try {
    const page = await appWindow(app)
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1400, height: 900 })
    const start = Date.now() - 1_000_000
    const turn = (threadId: string, n: number, at: number, note: string) => ({ id: `${threadId}-${String(n).padStart(3, '0')}`, workspaceId: 'demo', sheetId: null, note, selection: '[]',
      changeSummary: '', sheetContext: '', buildSpec: '', status: 'answered', threadId, createdAt: start + at, deliveredTo: null, answerAnnotationId: null,
      reply: { agent: 'claude-code', body: `Answer ${n} in ${threadId}.`, createdAt: start + at + 1 } })
    // Two quiet conversations, then two busy ones that fill the newest pages between them.
    // Mining began first, but its latest page starts after Weather's.
    const messages = [
      turn('river', 0, 0, 'Recent work in radial'), turn('about', 0, 10, 'Tell me about this project'),
      turn('mining', 0, 20, 'Mining and ore feature'), turn('weather', 0, 30, 'Visible weather'),
      ...Array.from({ length: 10 }, (_, i) => turn('weather', i + 1, 1_000 + i, `Weather step ${i + 1}`)),
      ...Array.from({ length: 120 }, (_, i) => turn('mining', i + 1, 2_000 + i, `Mining step ${i + 1}`)),
      ...Array.from({ length: 10 }, (_, i) => turn('weather', i + 11, 3_000 + i, `Weather step ${i + 11}`)),
    ]
    const conversations = ['weather', 'mining', 'about', 'river'].map(id => {
      const own = messages.filter(message => message.threadId === id), last = own.at(-1)!
      return { id, note: own[0].note, turns: own.length, startedAt: own[0].createdAt, lastAt: last.createdAt, lastId: last.id, repliedAt: last.reply.createdAt, status: 'answered', agent: 'claude-code' }
    })
    const reads: string[] = []
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url())
      let body: unknown = []
      if (url.pathname === '/api/canvas/history') {
        const thread = url.searchParams.get('thread') ?? '', before = url.searchParams.get('before') ?? '', limit = Number(url.searchParams.get('limit')) || 50
        reads.push(`${thread || '*'}:${before}`)
        let all = messages.filter(message => !thread || message.threadId === thread).reverse()
        if (before) all = all.slice(all.findIndex(message => message.id === before) + 1)
        const items = all.slice(0, limit)
        if (thread) await new Promise(resolve => setTimeout(resolve, 600))
        body = { messages: items, nextCursor: items.length === limit ? items.at(-1)!.id : '', availableCount: 0, ...(!thread && !before ? { conversations } : {}) }
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    await page.reload()
    await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().currentProject?.name)).toBe('Ambio Canvas Fixture')
    await openDrawer(page, 'Sessions')
    const rows = page.locator('.ambio-session-row__title')
    const order = ['Visible weather', 'Mining and ore feature', 'Tell me about this project', 'Recent work in radial']
    await expect(rows).toHaveText(order)

    await rows.getByText('Mining and ore feature').click()
    const panel = page.getByRole('complementary', { name: 'Agent inbox' }), turns = panel.locator('.ambio-inbox__message')
    await expect(turns.last()).toContainText('Mining step 120')
    await expect(turns).toHaveCount(50)
    const earlier = panel.getByRole('button', { name: 'Load earlier messages' })
    reads.length = 0
    await earlier.click()
    await expect(turns).toHaveCount(100)
    await expect(turns.first()).toContainText('Mining step 21')
    // Only this conversation was read back, and the list did not move.
    expect(reads.filter(read => read.startsWith('*:') && read !== '*:')).toEqual([])
    await expect(rows).toHaveText(order)
    await earlier.click()
    await expect(turns).toHaveCount(121)
    await expect(turns.first()).toContainText('Mining and ore feature')
    await expect(earlier).toHaveCount(0)
    await expect(rows).toHaveText(order)

    // What was loaded stays through the refresh that runs every few seconds.
    await page.waitForTimeout(6_000)
    await expect(turns).toHaveCount(121)

    // One that no newest page reaches opens with its messages.
    await rows.getByText('Recent work in radial').click()
    await expect(panel.getByRole('heading', { name: 'Recent work in radial' })).toBeVisible()
    await expect(panel.getByText('Loading messages…')).toBeVisible()
    await expect(panel.getByRole('heading', { name: 'New conversation' })).toHaveCount(0)
    await expect(turns).toHaveCount(1)
    await expect(turns).toContainText('Answer 0 in river.')
    await expect(rows).toHaveText(order)
  } finally { await app.close() }
})
