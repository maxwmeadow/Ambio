import { _electron as electron, expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentMenu, skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'
import { newConversation } from './drawers'

/**
 * How full the agent's context is: the gauge in the conversation's top bar,
 * what it opens to, and the note a compaction leaves. Stand-in Claude Code
 * (fixtures/claude-context-agent.cjs); archd is stood in for in main.
 */
test('the top bar shows how full the context is, and a compaction leaves a note', async () => {
  test.setTimeout(120_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-context-ui-'))
  const root = path.join(home, 'project')
  const bin = path.join(home, 'bin')
  fs.mkdirSync(root); fs.mkdirSync(bin); fs.mkdirSync(path.join(home, '.ambio'))
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Context fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  const agent = fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-context-agent.cjs'), 'utf8')
  const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
  fs.mkdirSync(path.dirname(script), { recursive: true }); fs.writeFileSync(script, agent)
  if (process.platform !== 'win32') fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${agent}`, { mode: 0o755 })
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const launchPath = process.platform === 'win32' ? [bin, path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32')].join(path.delimiter) : bin
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, PATH: launchPath, AMBIO_E2E: '1', AMBIO_E2E_AGENTS: '1', AMBIO_API_TOKEN: 'ambio-isolated-ui-context-test-token-12345' },
  })
  try {
    // archd in main: every request a turn makes.
    await app.evaluate(() => {
      const runtime = globalThis as any
      runtime.deliveryOrders = {}; runtime.deliveryReplies = {}
      runtime.fetch = async (input: string, init?: RequestInit) => {
        const url = new URL(String(input))
        const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
        const sent = init?.body ? JSON.parse(String(init.body)) : {}
        if (url.pathname === '/api/canvas/send') {
          // As archd: a turn continues a thread only if that thread already has one.
          const thread = sent.threadId || sent.id
          if (thread !== sent.id && !Object.values(runtime.deliveryOrders).some((order: any) => (order.threadId || order.id) === thread)) {
            return json({ error: 'message changed, claim expired, or another agent owns it; check the inbox again' }, 409)
          }
          runtime.deliveryOrders[sent.id] = { ...sent, status: 'queued', createdAt: Date.now() }
          return json(runtime.deliveryOrders[sent.id], 201)
        }
        if (url.pathname === '/api/canvas/claim') {
          const held = runtime.deliveryOrders[sent.messageId]
          return held ? json({ messages: [{ ...held, leaseToken: `held:${held.id}` }] }) : json({ error: 'not found' }, 409)
        }
        if (url.pathname === '/api/canvas/context') return json({ text: '', nextOffset: -1 })
        if (url.pathname === '/api/canvas/reply') { runtime.deliveryReplies[sent.msgId] = { body: sent.body, createdAt: Date.now() }; return json({ message: {} }) }
        if (url.pathname === '/api/canvas/release') return json({})
        const found = runtime.deliveryOrders[url.searchParams.get('messageId') ?? '']
        return json(found ?? { error: 'not found' }, found ? 200 : 404)
      }
    })
    const page = await appWindow(app)
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1280, height: 1000 })
    // The renderer's archd: the person's turns go to main's stand-in; history shows every turn main knows.
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url())
      let body: any = []
      if (url.pathname === '/api/canvas/send') {
        const sent = route.request().postDataJSON()
        body = await app.evaluate((_, order) => {
          const runtime = globalThis as any
          runtime.deliveryOrders[order.id] = { ...order, status: 'queued', createdAt: Date.now() }
          return runtime.deliveryOrders[order.id]
        }, sent)
      }
      if (url.pathname === '/api/canvas/history') {
        const { orders, replies } = await app.evaluate(() => ({ orders: Object.values((globalThis as any).deliveryOrders) as any[], replies: (globalThis as any).deliveryReplies as Record<string, { body: string; createdAt: number }> }))
        const messages = orders.map(order => replies[order.id] ? { ...order, status: 'answered', reply: { agent: 'claude-code', ...replies[order.id] } } : order)
        body = { messages: messages.sort((a, b) => b.createdAt - a.createdAt), nextCursor: '', availableCount: messages.length }
      }
      if (url.pathname === '/api/agent/presence') body = { connected: false, connections: [] }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })

    await page.getByRole('button', { name: /^Message agent/ }).click()
    const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
    const destination = agentMenu(inbox)
    await destination.choose('claude-code')
    await destination.close()
    const box = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
    const send = async (text: string) => { await box.fill(text); await box.press('Enter') }

    const gauge = inbox.getByRole('button', { name: /^Context/ })
    await expect(gauge).toHaveCount(0)
    await send('Port the retry to the download path.')
    await expect(inbox.getByText('Ported.').first()).toBeVisible({ timeout: 30_000 })
    await expect(gauge).toHaveAccessibleName('Context 78% full')
    await expect(inbox.locator('.ambio-context')).toHaveAttribute('data-level', 'high')

    // Hover opens it; a click keeps it; Escape closes it and nothing else.
    await gauge.hover()
    const panel = inbox.getByRole('dialog', { name: 'Context' })
    await expect(panel).toContainText('156K of 200K tokens')
    await expect(panel).toContainText('Compacts by itself at 167K.')
    await expect(panel.locator('dl > div')).toHaveText(['System prompt6.1K', 'Tools16.4K', 'Messages134K', 'Free44K'])
    // Measured before the pointer goes there: Playwright would scroll a cut-off panel into view.
    const inside = async () => {
      const [bar, details] = [await inbox.boundingBox(), await panel.boundingBox()]
      return details!.x >= bar!.x && details!.x + details!.width <= bar!.x + bar!.width
    }
    await expect.poll(inside).toBe(true)
    // From the gauge down to its panel without losing it.
    await panel.hover()
    await expect(panel).toBeVisible()
    await page.screenshot({ path: 'test-results/context-meter.png' })
    await gauge.click()
    await box.hover()
    await expect(panel).toBeVisible()
    // Even in an agent panel narrower than the details.
    await inbox.evaluate(element => { element.style.width = '240px' })
    await expect.poll(inside).toBe(true)
    await inbox.evaluate(element => { element.style.width = '' })
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(inbox).toBeVisible()

    // The next turn starts from what the last one left, compacts, and says so.
    await send('Keep going.')
    await expect(inbox.getByText('Compacting the conversation…')).toBeVisible({ timeout: 30_000 })
    await expect(gauge).toHaveAccessibleName('Context 78% full')
    fs.writeFileSync(path.join(root, 'compact'), '')
    const note = 'Claude Code compacted the conversation: 171K to 22K tokens'
    await expect(inbox.getByText(note)).toBeVisible({ timeout: 30_000 })
    // It stays where it happened: between the step before it and the one after.
    const work = inbox.locator('.ambio-turn__work').last().locator(':scope > li')
    await expect(work).toHaveText([/before\.ts/, note, /after\.ts/])
    await page.screenshot({ path: 'test-results/context-meter-compacting-turn.png' })
    fs.writeFileSync(path.join(root, 'finish'), '')
    await expect(gauge).toHaveAccessibleName('Context 11% full')
    await expect(inbox.getByText('Compacting the conversation…')).toHaveCount(0)
    await expect(inbox.getByText('Shared the backoff helper.').first()).toBeVisible()
    await expect(inbox.getByRole('button', { name: 'Try again' })).toHaveCount(0)
    // Answered, it folds away with the work and is still in its place there.
    await expect(inbox.getByText(note)).toBeHidden()
    await inbox.locator('.ambio-turn__fold > summary').last().click()
    await expect(work).toHaveText([/before\.ts/, note, /after\.ts/])
    await page.screenshot({ path: 'test-results/context-meter-compacted.png' })

    // Every tool line is one row of the same height and type, alone or in a
    // run, and a run's rows start under its title with their words lined up.
    await send('Tidy up.')
    await expect(inbox.getByText('Tidied.').first()).toBeVisible({ timeout: 30_000 })
    const turn = inbox.locator('.ambio-turn').last()
    await turn.locator('.ambio-turn__fold > summary').click()
    const run = turn.locator('.ambio-turn__steps-toggle')
    await expect(run).toHaveText('4 tool calls1 read, 1 command, 1 search, 1 other')
    await run.click()
    const alone = turn.locator('.ambio-turn__work > li[data-kind="tool"] .ambio-turn__tool')
    const listed = turn.locator('.ambio-turn__step-list .ambio-turn__tool')
    await expect(listed).toHaveCount(4)
    const lefts = (selector: string) => turn.locator(selector).evaluateAll(all => all.map(one => Math.round(one.getBoundingClientRect().left)))
    const heights = await turn.locator('.ambio-turn__steps-toggle, .ambio-turn__tool').evaluateAll(all => all.map(one => Math.round(one.getBoundingClientRect().height)))
    expect(new Set(heights).size, `row heights ${heights}`).toBe(1)
    expect(new Set(await lefts('.ambio-turn__step-list .ambio-turn__what')).size).toBe(1)
    expect(new Set([...await lefts('.ambio-turn__step-list .ambio-turn__tool > svg, .ambio-turn__step-list .ambio-turn__chevron-space'), ...await lefts('.ambio-turn__steps-title'), ...await lefts('.ambio-turn__work > li[data-kind="tool"] .ambio-turn__verb')]).size).toBe(1)
    await page.screenshot({ path: 'test-results/tool-lines.png' })
    // Cut to fit, a command opens to all of its words.
    await alone.click()
    await expect(alone).toHaveAttribute('aria-expanded', 'true')
    expect(await alone.locator('.ambio-turn__tool-name').evaluate(name => name.scrollWidth <= name.clientWidth)).toBe(true)
    expect(await inbox.getByLabel('Messages').evaluate(list => list.scrollWidth <= list.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: 'test-results/tool-lines-open.png' })

    // A new conversation has nothing in it.
    await newConversation(page)
    await expect(gauge).toHaveCount(0)
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
})
