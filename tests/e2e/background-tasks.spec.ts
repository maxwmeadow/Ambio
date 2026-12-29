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

    // Nothing runs yet: no button beside the client.
    await expect(inbox.getByRole('button', { name: /^Running now/ })).toHaveCount(0)
    await expect(inbox.getByRole('button', { name: /^To-do/ })).toHaveCount(0)
    await send('Start the tests and the server.')
    await expect(inbox.getByText('Both are running.').first()).toBeVisible({ timeout: 30_000 })
    // The reply is over: the box sends, it does not queue, and nothing is pinned below the conversation.
    await expect(inbox.getByRole('button', { name: 'Queue next message' })).toHaveCount(0)
    // The turn that started them folds shut but keeps moving, and says what still runs.
    const started = inbox.locator('.ambio-turn').first()
    const still = started.locator('.ambio-turn__working-summary[data-live="true"]')
    await expect(still).toHaveText('2 background tasks running')
    await started.locator('summary').click()
    await expect(started.locator('.ambio-turn__steps-toggle[data-running="true"]')).toBeVisible()
    await started.locator('summary').click()

    // The agent's own to-do list, beside the client: how far it came, opening to the steps alone.
    const todo = inbox.getByRole('button', { name: 'To-do, 1 of 3 done: Move every caller over to the new session store' })
    await expect(todo).toHaveText(/1\/3/)
    await todo.click()
    const steps = inbox.getByRole('dialog', { name: 'To-do' })
    await expect(steps.getByRole('listitem')).toHaveText(['Read how sessions are saved', 'Move every caller over to the new session store', 'Run the checks'])
    await expect(steps.locator('[aria-current="step"]')).toHaveText('Move every caller over to the new session store')
    await expect.poll(() => steps.evaluate(el => el.getAnimations().length)).toBe(0)
    await page.screenshot({ path: 'test-results/agent-todos.png' })
    // An open list stays inside the panel and the buttons clear of each other, also when the panel is at its narrowest.
    const fits = (list: string) => inbox.evaluate((el, list) => {
      const box = (selector: string) => el.querySelector(selector)!.getBoundingClientRect()
      const panel = el.getBoundingClientRect(), open = box(list), row = ['.ambio-todos__toggle', '.ambio-running__toggle', '.ambio-inbox__dictate'].map(box)
      return open.left >= panel.left && open.right <= panel.right && open.bottom <= row[0].top && row.every((item, index) => item.right <= (row[index + 1]?.left ?? panel.right))
    }, list)
    await expect.poll(() => fits('.ambio-todos__panel')).toBe(true)
    const resize = inbox.getByRole('separator', { name: 'Resize the agent panel' })
    const width = await inbox.evaluate(el => el.getBoundingClientRect().width)
    await resize.focus()
    for (let step = 0; step < 12; step++) await page.keyboard.press('ArrowRight')
    await expect.poll(() => inbox.evaluate(el => el.getBoundingClientRect().width)).toBeLessThan(width)
    await expect.poll(() => fits('.ambio-todos__panel')).toBe(true)
    await expect(todo).toHaveText(/1\/3/)
    await page.screenshot({ path: 'test-results/agent-todos-narrow.png' })
    await inbox.getByRole('button', { name: /^Running now/ }).click()
    await expect.poll(() => fits('.ambio-running__panel')).toBe(true)
    await page.keyboard.press('Escape')
    await resize.dblclick()
    await page.emulateMedia({ colorScheme: 'dark' })
    await todo.click()
    await expect.poll(() => steps.evaluate(el => el.getAnimations().length)).toBe(0)
    await page.screenshot({ path: 'test-results/agent-todos-dark.png' })
    await page.emulateMedia({ colorScheme: null })
    await page.keyboard.press('Escape')
    await expect(steps).toHaveCount(0)

    // Beside the client, a button lists them, each with its output and its own Stop.
    const button = inbox.getByRole('button', { name: 'Running now, 2' })
    // It arrives with an entrance that ends: opacity and translate, once, leaving nothing behind.
    const entrance = await inbox.locator('.ambio-running').evaluate(el => el.getAnimations().map(a => ({ name: (a as CSSAnimation).animationName, iterations: a.effect?.getTiming().iterations, state: a.playState })))
    expect(entrance.every(a => a.name === 'ambioRunningIn' && a.iterations === 1)).toBe(true)
    await expect.poll(() => inbox.locator('.ambio-running').evaluate(el => el.getAnimations().length)).toBe(0)
    await button.click()
    const panel = inbox.getByRole('dialog', { name: 'Running now' })
    const build = panel.getByRole('region', { name: 'Background task: npm test' })
    const server = panel.getByRole('region', { name: 'Background task: npm run dev' })
    await expect(build).toBeVisible()
    await server.getByRole('button', { name: /npm run dev/ }).first().click()
    await expect(server).toContainText('ready on 5173')
    await page.screenshot({ path: 'test-results/background-tasks.png' })
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)

    await send('What else is there?')
    await expect(inbox.getByText('Heard you while they run.').first()).toBeVisible({ timeout: 30_000 })
    // A reply that ended without touching the list takes it away.
    await expect(inbox.getByRole('button', { name: /^To-do/ })).toHaveCount(0)
    // Still on the turn that started them, not the one after.
    await expect(still).toHaveText('2 background tasks running')
    await expect(inbox.locator('.ambio-turn').nth(1).locator('.ambio-turn__working-summary')).toHaveCount(0)

    // One ends: the agent speaks by itself, with no message of the person's in between.
    fs.writeFileSync(path.join(root, 'finish'), '')
    await expect(inbox.getByText('The tests passed.').first()).toBeVisible({ timeout: 30_000 })
    await expect(inbox.getByText('A background task has finished: npm test')).toBeVisible()
    await expect(inbox.locator('.ambio-inbox__user')).toHaveCount(2)
    await expect(still).toHaveText('1 background task running')
    await expect(inbox.getByRole('button', { name: 'Running now, 1' })).toBeVisible()

    // The other is stopped from the list. Only a note of it stays, and nothing moves any more.
    await inbox.getByRole('button', { name: 'Running now, 1' }).click()
    await panel.getByRole('button', { name: 'Stop npm run dev' }).click()
    // With nothing running the button, and its list, are gone.
    await expect(inbox.getByRole('button', { name: /^Running now/ })).toHaveCount(0)
    await expect(panel).toHaveCount(0)
    await expect(inbox.getByText('A background task was stopped: npm run dev')).toBeVisible()
    await expect(inbox.locator('.ambio-turn__working-summary[data-live="true"]')).toHaveCount(0)
    await page.screenshot({ path: 'test-results/background-tasks-done.png' })

    // Out of usage mid-turn: what it did folds away, and one line says so.
    await send('Keep going until your usage runs out.')
    const cut = inbox.locator('.ambio-turn').last()
    await expect(cut.getByText('Working out which rooms count as indoors.')).toBeVisible({ timeout: 30_000 })
    await expect(cut.getByText(/^Out of usage until .+\. Continues then\.$/)).toBeVisible({ timeout: 30_000 })
    await expect(cut.locator('summary').first()).toHaveText(/^Worked for .+, 1 step$/)
    await expect(cut.getByText('Writing the shelter finder next.')).toBeHidden()
    await expect(inbox.getByText(/hit your 5-hour limit/)).toHaveCount(0)
    await page.screenshot({ path: 'test-results/usage-limit-folded.png' })
    // It continues as a turn of its own, with nothing said for the person: nobody wrote that message.
    await cut.getByRole('button', { name: 'Continue now' }).click()
    await expect(inbox.getByText('Back to it, and done.').first()).toBeVisible({ timeout: 30_000 })
    await expect(inbox.getByText(/Continue where you left off|Continued where it left off/)).toHaveCount(0)
    await expect(inbox.getByText('Ran out of usage.')).toBeVisible()
    await expect(inbox.getByRole('button', { name: 'Continue now' })).toHaveCount(0)
    await expect(inbox.locator('.ambio-inbox__user')).toHaveCount(3)
    await expect(inbox.getByText(/finished without replying/)).toHaveCount(0)
    await page.screenshot({ path: 'test-results/usage-limit-continued.png' })
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
})
