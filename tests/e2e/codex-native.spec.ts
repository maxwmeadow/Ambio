import { _electron as electron, expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentMenu, agentSetup, setAgentAccess, skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'
import { newConversation } from './drawers'

test('native Codex streams, accepts corrections, stops, resumes, asks permission and runs review', async () => {
  test.setTimeout(90000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-codex-ui-'))
  const root = path.join(home, 'project'), bin = path.join(home, 'bin')
  fs.mkdirSync(root); fs.mkdirSync(bin); fs.mkdirSync(path.join(home, '.ambio'))
  fs.writeFileSync(path.join(root, 'app.ts'), 'export const app = true\n')
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Codex fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  const peer = fs.readFileSync(path.join(__dirname, 'fixtures', 'codex-app-server.cjs'), 'utf8')
  const entry = path.join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
  fs.mkdirSync(path.dirname(entry), { recursive: true }); fs.writeFileSync(entry, peer)
  if (process.platform !== 'win32') fs.writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}\n${peer}`, { mode: 0o755 })
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const app = await electron.launch({ args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])], env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, PATH: [bin, ...(process.platform === 'win32' ? [path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32')] : [])].join(path.delimiter), AMBIO_E2E: '1', AMBIO_E2E_AGENTS: '1', AMBIO_API_TOKEN: 'ambio-codex-ui-isolated-token-12345678' } })
  const setMode = (mode: string) => fs.writeFileSync(path.join(root, 'codex-fixture-mode.json'), JSON.stringify({ mode }))
  const captured = () => { try { return JSON.parse(fs.readFileSync(path.join(root, 'captured-codex.json'), 'utf8')) } catch { return {} } }
  try {
    const page = await appWindow(app)
    await page.setViewportSize({ width: 1280, height: 1000 }); await skipAgentGuides(page)
    const orders: any[] = []
    let releaseFirstSave!: () => void
    const firstSave = new Promise<void>(resolve => { releaseFirstSave = resolve })
    await app.evaluate(() => {
      const runtime = globalThis as any
      runtime.codexOrders = {}
      runtime.codexReplies = {}
      runtime.fetch = async (input: string, init?: RequestInit) => {
        const url = new URL(String(input))
        // Ambio holds the turn for the agent and records its answer (DECISIONS 2026-11-16).
        const held = url.pathname === '/api/canvas/claim' ? runtime.codexOrders[JSON.parse(String(init?.body)).messageId] : undefined
        if (url.pathname === '/api/canvas/claim') return new Response(JSON.stringify(held ? { messages: [{ ...held, leaseToken: 'held' }] } : { error: 'not found' }), { status: held ? 200 : 409 })
        if (url.pathname === '/api/canvas/context') return new Response(JSON.stringify({ text: '', nextOffset: -1 }))
        if (url.pathname === '/api/canvas/reply') {
          const reply = JSON.parse(String(init?.body))
          if (reply.body === 'Fixture native review found no issues.' || reply.body === 'Conversation context compacted.') {
            runtime.codexReplies[reply.msgId] = { body: reply.body, agent: 'codex', createdAt: Date.now() }
          }
          return new Response('{}')
        }
        if (url.pathname === '/api/canvas/release') return new Response('{}')
        if (url.pathname === '/api/agent/permission' && init?.method === 'POST') {
          runtime.codexPermission = JSON.parse(String(init.body))
          return new Promise(resolve => { runtime.codexDecide = (answer: object) => resolve(new Response(JSON.stringify(answer))) })
        }
        const order = runtime.codexOrders[url.searchParams.get('messageId') ?? '']
        if (order && !runtime.firstLaunchSeen) {
          runtime.firstLaunchSeen = true
          await new Promise<void>(resolve => { runtime.releaseFirstLaunch = resolve })
        }
        return new Response(JSON.stringify(order ?? { error: 'not found' }), { status: order ? 200 : 404 })
      }
    })
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url()); let body: any = []
      if (url.pathname === '/api/canvas/send') {
        if (!orders.length) await firstSave
        body = { ...route.request().postDataJSON(), status: 'queued', createdAt: Date.now() }; orders.push(body)
        await app.evaluate((_, order) => { (globalThis as any).codexOrders[order.id] = order }, body)
      }
      if (url.pathname === '/api/canvas/cancel') { const order = orders.find(item => item.id === route.request().postDataJSON().msgId); if (order) order.status = 'cancelled' }
      if (url.pathname === '/api/canvas/history') {
        const replies = await app.evaluate(() => (globalThis as any).codexReplies)
        body = { messages: [...orders].reverse().map(order => replies[order.id] ? { ...order, status: 'answered', reply: replies[order.id] } : order), nextCursor: '', availableCount: orders.length }
      }
      if (url.pathname === '/api/agent/presence') body = { connections: [] }
      if (url.pathname === '/api/agent/permission/decide') await app.evaluate((_, answer) => { (globalThis as any).codexDecide(answer) }, route.request().postDataJSON())
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
    await agentMenu(inbox).choose('codex')
    // A model's reasoning efforts come from Codex's own list; the choice rides on the turn.
    const setup = agentSetup(inbox)
    await setup.chooseModel('Fixture model')
    await setup.showRows()
    await expect(setup.panel.getByRole('menuitemradio', { name: 'Thinking: Medium' })).toHaveAttribute('aria-checked', 'true')
    await page.screenshot({ path: 'test-results/agent-setup-codex.png' })
    await setup.chooseThinking('High')
    await expect(setup.trigger).toHaveAccessibleName('Client and model: Codex CLI, Fixture model, High thinking')
    const composer = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
    const send = inbox.locator('form').getByRole('button', { name: 'Start Codex CLI', exact: true })
    await page.evaluate(filePath => {
      const store = (window as any).__ambioGraphStore.getState()
      const file = store.files.find((entry: { systemId?: string }) => entry.systemId)
      store.applyDbPatch({ type: 'file:updated', payload: { ...file, path: filePath, relPath: 'app.ts' } })
    }, path.join(fs.realpathSync(root), 'app.ts'))
    setMode('hold')
    await composer.fill('Read the project'); await send.click()
    const startingCard = inbox.getByRole('region', { name: 'Codex CLI working' })
    await expect(inbox.getByText('Read the project', { exact: true }).last()).toBeVisible()
    await expect(startingCard.getByText('Starting…')).toBeVisible()
    expect(orders).toHaveLength(0)
    releaseFirstSave()
    await expect.poll(() => app.evaluate(() => !!(globalThis as any).releaseFirstLaunch)).toBe(true)
    await expect(startingCard.getByText('Starting…')).toBeVisible()
    await expect(inbox.getByText('No agent has taken this turn.')).toHaveCount(0)
    await app.evaluate(() => (globalThis as any).releaseFirstLaunch())
    await expect(composer).toBeEnabled()
    await expect(composer).toHaveAttribute('placeholder', 'Write a follow-up…')
    const primary = inbox.locator('.ambio-inbox__compose .ambio-inbox__send')
    await expect(primary).toHaveCount(1)
    await expect(primary).toHaveAccessibleName('Stop')
    await expect(inbox.getByRole('list', { name: 'What the agent is doing' })).toContainText('Fixture is reading the project.')
    const activity = inbox.locator('.ambio-turn').last().getByRole('button', { name: /2 tool calls/ })
    const liveLabel = activity.locator('[data-live]')
    const command = inbox.locator('.ambio-turn__tool').filter({ hasText: 'fixture check' })
    await expect(activity).toHaveAttribute('aria-expanded', 'false')
    await expect(liveLabel).toContainText('Read app.ts')
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' })
    await expect(liveLabel).toHaveCSS('animation-name', 'ambio-turn-shimmer')
    await expect(liveLabel).toHaveCSS('background-clip', 'text')
    await expect(command).toBeHidden()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(liveLabel).toHaveCSS('animation-name', 'none')
    await expect(liveLabel).toHaveCSS('background-image', 'none')
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' })
    await expect(liveLabel).toHaveCSS('animation-name', 'none')
    await page.emulateMedia({ forcedColors: 'none' })
    await activity.click()
    await expect(command).toBeVisible()
    await expect(command).toContainText('running')
    // A command is cut to one line inside the panel; the conversation never scrolls sideways.
    // The one-line activity rule is applied last, as the development server
    // loads it, so the result cannot depend on stylesheet order.
    await page.addStyleTag({ content: ".ambio-inbox__activity li[data-kind='tool'] { white-space: nowrap; }" })
    await expect(command.locator('xpath=ancestor::li[1]')).toHaveCSS('white-space', 'normal')
    expect(await inbox.getByLabel('Messages').evaluate(list => list.scrollWidth <= list.clientWidth + 1)).toBe(true)
    await activity.click()
    await expect(command).toBeHidden()
    // Codex's pointer goes to the closed system app.ts is in, and names the file.
    const reading = page.getByRole('button', { name: /^Codex(, .+)?: Reading app\.ts$/ })
    await expect(reading).toBeVisible()
    await expect(reading).toHaveText(/Reading app\.ts/)
    await inbox.getByRole('button', { name: 'Close agent inbox' }).click()
    await expect(inbox).not.toBeVisible()
    await page.screenshot({ path: 'test-results/codex-native-reading-on-floor.png' })
    fs.writeFileSync(path.join(root, 'finish-read.flag'), '')
    await page.getByRole('button', { name: /^Codex(, .+)?: / }).first().click()
    await expect(inbox.locator('.ambio-turn__tool').filter({ hasText: 'app.ts' })).toBeFocused()
    await expect(inbox.getByRole('button', { name: /Show .*on map/ })).toHaveCount(0)
    await composer.fill('Keep the public API')
    await expect(primary).toHaveAccessibleName('Queue next message')
    await primary.click()
    const queue = inbox.getByLabel('Messages').getByRole('list', { name: 'Queued messages' })
    await expect(queue).toContainText('Keep the public API')
    expect(captured().corrections).toHaveLength(0)
    await queue.getByRole('button', { name: 'Steer now', exact: true }).click()
    await expect.poll(() => captured().corrections?.length).toBe(1)
    expect(captured().effort).toBe('high')
    await expect(composer).toHaveValue('')
    expect(orders).toHaveLength(1)
    // Now it only thinks, and the map and the chat time that alike, second by second.
    const times = () => page.evaluate(() => ['.ambio-agent-cursor__face > span', '.ambio-turn__starting'].map(where => /^Thinking\W*(\d+s)$/.exec(document.querySelector(where)?.textContent?.trim() ?? '')?.[1]))
    await expect.poll(async () => (await times())[1], { timeout: 12_000 }).toBeTruthy()
    for (let i = 0; i < 12; i++) {
      const [map, chat] = await times()
      expect(map, `the chat says ${chat}`).toBe(chat)
      await page.waitForTimeout(230)
    }
    await page.screenshot({ path: 'test-results/codex-native-streaming.png' })
    await inbox.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect.poll(() => captured().interrupted).toBe(true)
    await expect(send).toBeVisible()
    const stopped = inbox.locator('.ambio-turn[data-state="stopped"]')
    await expect(stopped.getByRole('status')).toHaveText('Stopped')
    await expect(stopped.getByText('Fixture is reading the project.')).toBeVisible()
    await expect(stopped.locator('.ambio-turn__work .ambio-turn__tool').filter({ hasText: 'fixture check' })).toHaveCount(1)
    await expect(stopped.locator('[data-live]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Ran a command', exact: true })).toHaveCount(0)
    // Host-list IPC returned before discovery. Reopening refreshes from its cache.
    await expect.poll(async () => page.evaluate(async () => (await window.ambio.listDeliveryHosts()).find(host => host.id === 'codex')?.access)).toContain('auto')
    await inbox.getByRole('button', { name: 'Close agent inbox' }).click()
    await page.getByRole('button', { name: /^Message agent/ }).click()
    // A follow-up resumes the provider thread and stays on the same connection.
    setMode('approval')
    // The message box offers no Codex-only options.
    await expect(inbox.locator('.ambio-inbox__codex-options')).toHaveCount(0)
    // The qualified fixture version adds Auto to the shared access levels.
    expect(await setAgentAccess(inbox, 'Codex CLI', 'Ask me')).toEqual(['confirm', 'auto', 'full'])
    await composer.fill('Run the check'); await send.click()
    await expect.poll(() => captured().resumed).toBe(true)
    await expect.poll(async () => app.evaluate(() => !!(globalThis as any).codexPermission)).toBe(true)
    const permission = await app.evaluate(() => (globalThis as any).codexPermission)
    expect(permission.messageId).toBe(orders.at(-1).id)
    await page.evaluate(request => { (window as any).__ambioGraphStore.getState().applyDbPatch({ type: 'agent:permission', payload: { ...request, id: 'native-approval', askedAt: Date.now(), expiresAt: Date.now() + 100000 } }) }, permission)
    const card = inbox.getByRole('group', { name: 'Permission request: Codex wants to run a command' })
    await expect(card).toContainText('fixture check')
    const orderCount = orders.length
    await composer.fill('Queued draft')
    await inbox.getByRole('button', { name: 'Queue next message' }).click()
    await expect(queue).toContainText('Queued draft')
    await queue.getByRole('button', { name: 'Edit', exact: true }).click()
    await queue.getByRole('textbox', { name: 'Edit queued message' }).fill('Run the queued fixture')
    await queue.getByRole('button', { name: 'Save' }).click()
    await composer.fill('/compact ')
    await inbox.getByRole('button', { name: 'Queue next message' }).click()
    await queue.getByRole('listitem').filter({ hasText: '/compact' }).getByRole('button', { name: 'Send next' }).click()
    await expect(queue.getByRole('listitem').first()).toContainText('/compact')
    await composer.fill('Discard this queued draft')
    await inbox.getByRole('button', { name: 'Queue next message' }).click()
    await queue.getByRole('listitem').filter({ hasText: 'Discard this queued draft' }).getByRole('button', { name: 'Remove queued message' }).click()
    expect(orders).toHaveLength(orderCount)
    setMode('complete')
    await card.getByRole('button', { name: 'Allow', exact: true }).click()
    await inbox.getByRole('button', { name: 'Close agent inbox' }).click()
    await expect.poll(() => orders.length).toBe(orderCount + 2)
    expect(orders[orderCount].note).toBe('/compact')
    expect(orders.at(-1).note).toBe('Run the queued fixture')
    expect(orders.at(-1).threadId).toBe(orders[0].id)
    await page.getByRole('button', { name: /^Message agent/ }).click()
    await expect(queue).toHaveCount(0)
    await expect(inbox.locator('.ambio-turn').last()).toContainText('finished without replying')
    await expect(inbox).not.toContainText('output tokens')
    await expect(stopped.getByText('Fixture is reading the project.')).toBeVisible()
    setMode('complete')
    // /review runs Codex's native reviewer on the current changes.
    await composer.fill('/review'); await send.click()
    await expect.poll(() => captured().review?.target.type).toBe('uncommittedChanges')
    await expect(inbox.locator('.ambio-turn').last()).toContainText('Fixture native review found no issues')
    expect(captured().prompt).toBeUndefined()
    await page.screenshot({ path: 'test-results/codex-native-review.png' })
    // Auto uses the native reviewer, retaining a /plan turn's read-only sandbox.
    await setAgentAccess(inbox, 'Codex CLI', 'Auto')
    await composer.fill('/plan'); await composer.press('Enter')
    await composer.fill('Use automatic review for this check'); await send.click()
    await expect.poll(() => captured().setup.approvalsReviewer).toBe('auto_review')
    expect(captured().setup.sandbox).toBe('read-only')
    expect(captured().setup.approvalPolicy).toBe('on-request')
    await expect(inbox.locator('.ambio-turn').last().locator('.ambio-turn__tool', { hasText: 'Auto review' })).toContainText('approved')
    await expect(inbox.locator('.ambio-turn').last()).toContainText('finished without replying')
    setMode('subagent')
    await composer.fill('Inspect using a child agent'); await send.click()
    const subagentCall = inbox.locator('.ambio-turn').last().locator('.ambio-turn__tool', { hasText: 'spawnAgent → Reviewer' })
    await expect(subagentCall.locator('.ambio-turn__subagent')).toHaveText('Main agent')
    await expect(subagentCall).toContainText('explorer')
    await expect(inbox.locator('.ambio-turn').last()).toContainText('finished without replying')
    await page.screenshot({ path: 'test-results/codex-native-auto-subagent.png' })
    // The steps between messages are one line; opened, every step shows whole.
    const steps = inbox.locator('.ambio-turn').last().locator('.ambio-turn__steps-toggle').last()
    await expect(steps).toContainText('3 tool calls')
    await steps.click()
    await expect(inbox.locator('.ambio-turn').last().locator('.ambio-turn__step-list').last()).toBeVisible()
    await inbox.locator('.ambio-turn').last().screenshot({ path: 'test-results/codex-native-steps.png' })
    // Structured questions use the shared card for choices and the user's own words.
    // A question it does not wait for is a card with its choices, never a list in the text, and the answer goes back into the turn.
    setMode('async-question')
    await composer.fill('Add the trees'); await send.click()
    const play = inbox.getByRole('group', { name: 'Question: May I stop Play mode?' })
    await expect(play).toBeVisible({ timeout: 15_000 })
    await expect(play.getByRole('button', { name: 'Keep playing' })).toBeVisible()
    await expect(inbox.getByText('May I stop Play mode?')).toHaveCount(1)
    // The conversation follows it, instead of leaving it below what is on screen.
    await expect(play.getByRole('button', { name: 'You decide' })).toBeInViewport()
    await page.screenshot({ path: 'test-results/codex-native-async-question.png' })
    await play.getByRole('button', { name: 'Yes, stop it' }).click()
    await expect.poll(() => JSON.stringify(captured().corrections ?? [])).toContain('Yes, stop it')
    await expect(play).toHaveCount(0)
    await expect(inbox.locator('.ambio-pinned-answer')).toContainText('Yes, stop it')
    await expect(inbox.getByText('Stopping it now.')).toBeVisible()
    await page.screenshot({ path: 'test-results/codex-native-async-answered.png' })
    setMode('question')
    await composer.fill('Ask me which color to use'); await send.click()
    await expect.poll(async () => app.evaluate(() => (globalThis as any).codexPermission?.kind)).toBe('question')
    const question = await app.evaluate(() => (globalThis as any).codexPermission)
    expect(question.waitMs).toBeUndefined()
    expect(question.messageId).toBe(orders.at(-1).id)
    await page.evaluate(request => { (window as any).__ambioGraphStore.getState().applyDbPatch({ type: 'agent:permission', payload: { ...request, id: 'native-question', askedAt: Date.now(), expiresAt: Date.now() + 600000 } }) }, question)
    const questionCard = inbox.getByRole('form', { name: 'Question: Which color should the fixture use?' })
    await questionCard.getByRole('radio', { name: /Blue/ }).check()
    await questionCard.getByRole('textbox', { name: 'Answer: Why this color?' }).fill('It suits the fixture, and stays readable.')
    await page.screenshot({ path: 'test-results/codex-native-question.png' })
    await questionCard.getByRole('button', { name: 'Answer', exact: true }).click()
    await expect.poll(() => captured().questionReply).toEqual({ answers: { color: { answers: ['Blue'] }, reason: { answers: ['It suits the fixture, and stays readable.'] } } })
    await expect(inbox.locator('.ambio-turn').last()).toContainText('finished without replying')
    // Declining is a protocol refusal, with no invented successful answer.
    const beforeDecline = orders.length
    await composer.fill('Ask again so I can decline'); await send.click()
    await expect.poll(() => orders.length).toBe(beforeDecline + 1)
    await expect.poll(async () => app.evaluate(() => (globalThis as any).codexPermission?.messageId)).toBe(orders.at(-1).id)
    const declinedQuestion = await app.evaluate(() => (globalThis as any).codexPermission)
    await page.evaluate(request => { (window as any).__ambioGraphStore.getState().applyDbPatch({ type: 'agent:permission', payload: { ...request, id: 'declined-question', askedAt: Date.now(), expiresAt: Date.now() + 600000 } }) }, declinedQuestion)
    await inbox.getByRole('button', { name: 'Don’t answer' }).click()
    await expect.poll(() => captured().questionReply?.message).toContain('declined')
    await expect(inbox.locator('.ambio-turn').last()).toContainText('finished without replying')
    // An installed version losing qualification must not widen a saved Auto choice.
    await newConversation(page)
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('agent:delivery-hosts')
      ipcMain.handle('agent:delivery-hosts', () => [{ id: 'codex', label: 'Codex CLI', route: 'run', available: true, detail: '', access: ['confirm', 'full'] }])
    })
    // Reload models the app reopening after its installed CLI was replaced.
    await page.reload()
    if (!(await inbox.isVisible())) await page.getByRole('button', { name: /^Message agent/ }).click()
    // Its guide asks again, saying why, and nothing is sent until a level is chosen.
    const intro = page.getByRole('dialog', { name: 'Before you use Codex CLI' })
    await expect(intro).toContainText('Auto is not available in this version of Codex CLI')
    const levels = intro.getByRole('group', { name: 'What Codex CLI may do without asking' })
    await expect(levels.getByRole('radio')).toHaveCount(2)
    await expect(levels.getByRole('radio', { checked: true })).toHaveCount(0)
    await expect(intro.getByRole('button', { name: 'Got it' })).toBeDisabled()
    await levels.getByRole('radio', { name: /^Ask me/ }).check()
    await intro.getByRole('button', { name: 'Got it' }).click()
    await expect(intro).toBeHidden()
  } finally { await app.close(); fs.rmSync(home, { recursive: true, force: true }) }
})
