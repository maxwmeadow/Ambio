import { _electron as electron, expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentMenu, skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

/**
 * What an agent runs in the background: its reply ends, the conversation goes
 * on with the same process, the task stays one row above the message box, and
 * its end is the agent's own new reply. Stand-in Claude Code
 * (fixtures/claude-background-agent.cjs); archd is stood in for in main.
 */
test('background tasks outlive the reply, let the conversation go on, and report back or stop on their own', async () => {
  test.setTimeout(120_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-background-ui-'))
  const root = path.join(home, 'project')
  const bin = path.join(home, 'bin')
  fs.mkdirSync(root); fs.mkdirSync(bin); fs.mkdirSync(path.join(home, '.ambio'))
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Background fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  const agent = fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-background-agent.cjs'), 'utf8')
  const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
  fs.mkdirSync(path.dirname(script), { recursive: true }); fs.writeFileSync(script, agent)
  if (process.platform !== 'win32') fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${agent}`, { mode: 0o755 })
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const launchPath = process.platform === 'win32' ? [bin, path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32')].join(path.delimiter) : bin
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, PATH: launchPath, AMBIO_E2E: '1', AMBIO_E2E_AGENTS: '1', AMBIO_API_TOKEN: 'ambio-isolated-ui-background-test-token-12345' },
  })
  try {
    // archd in main: every request a turn makes, including the ones the agent begins itself.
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

    await send('Start the tests and the server.')
    await expect(inbox.getByText('Both are running.').first()).toBeVisible({ timeout: 30_000 })
    const tasks = inbox.getByRole('group', { name: 'Background tasks' })
    const build = tasks.getByRole('region', { name: 'Background task: npm test' })
    const server = tasks.getByRole('region', { name: 'Background task: npm run dev' })
    await expect(build).toBeVisible()
    await expect(server).toBeVisible()
    // The reply is over: the box sends, it does not queue.
    await expect(inbox.getByRole('button', { name: 'Queue next message' })).toHaveCount(0)
    expect((await server.boundingBox())!.height).toBeLessThan(40)
    await server.getByRole('button', { name: /npm run dev/ }).first().click()
    await expect(server).toContainText('ready on 5173')
    await page.screenshot({ path: 'test-results/background-tasks.png' })

    await send('What else is there?')
    await expect(inbox.getByText('Heard you while they run.').first()).toBeVisible({ timeout: 30_000 })
    await expect(tasks.getByRole('region')).toHaveCount(2)

    // However far back the conversation is scrolled, the rows stay in view above the message box.
    const messages = inbox.getByLabel('Messages')
    await page.setViewportSize({ width: 1280, height: 420 })
    const scrolls = () => messages.evaluate(el => el.scrollHeight - el.clientHeight)
    await expect.poll(scrolls).toBeGreaterThan(20)
    for (const top of [0, 100_000]) {
      await messages.evaluate((el, value) => { el.scrollTop = value }, top)
      await expect(build).toBeInViewport({ ratio: 1 })
    }
    await page.setViewportSize({ width: 1280, height: 1000 })

    // One ends: the agent speaks by itself, with no message of the person's in between.
    fs.writeFileSync(path.join(root, 'finish'), '')
    await expect(inbox.getByText('The tests passed.').first()).toBeVisible({ timeout: 30_000 })
    await expect(inbox.getByText('A background task has finished: npm test')).toBeVisible()
    await expect(inbox.locator('.ambio-inbox__user')).toHaveCount(2)
    await expect(build).toHaveCount(0)

    // The other is stopped by itself, and the rows are gone.
    await server.getByRole('button', { name: 'Stop npm run dev' }).click()
    await expect(tasks).toHaveCount(0)
    // It leaves a quiet row in the conversation, which says how it ended.
    await expect(inbox.getByRole('region', { name: 'Background task: npm run dev' })).toContainText('Stopped')
    await page.screenshot({ path: 'test-results/background-tasks-done.png' })
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
})
