import { _electron as electron, expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentMenu, agentSetup, setAgentAccess, skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

// /usage-all must only reach the fixture, including on machines with real agents on PATH.
const fixtureEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ELECTRON_RUN_AS_NODE|PATH)$/i.test(name)))

test('Antigravity uses its reported model route, asks permission and finishes steered work', async () => {
  test.setTimeout(120000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-agy-ui-'))
  const root = path.join(home, 'project'), capture = path.join(home, 'capture.jsonl')
  const activityGate = path.join(home, 'activity')
  fs.mkdirSync(root); fs.mkdirSync(path.join(home, '.ambio'))
  const fixture = path.resolve(__dirname, 'fixtures', 'antigravity-agent.cjs')
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Antigravity fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  fs.writeFileSync(path.join(home, '.ambio', 'agent-executable-overrides.json'), JSON.stringify({ 'antigravity-cli': fixture }))
  const config = path.join(home, '.gemini', 'config')
  const mcpConfig = path.join(config, 'mcp_config.json')
  const existing = { command: 'fixture' }
  fs.mkdirSync(config, { recursive: true }); fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { existing } }))
  const cliConfig = path.join(home, '.gemini', 'antigravity-cli')
  fs.mkdirSync(cliConfig, { recursive: true })
  fs.writeFileSync(path.join(cliConfig, 'settings.json'), JSON.stringify({ permissions: { allow: ['mcp(existing/*)'] } }))
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({ args: ['.'], env: { ...fixtureEnv, PATH: path.dirname(process.execPath), HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, AMBIO_E2E: '1', AMBIO_E2E_ROOT: root, AMBIO_E2E_AGENTS: '1', AMBIO_AGY_CAPTURE: capture, AMBIO_AGY_ACTIVITY_GATE: activityGate, AMBIO_AGY_FIXTURE_SCOPED_MODELS: '1', AMBIO_API_TOKEN: 'ambio-antigravity-isolated-ui-token-123456' } })
  const captured = () => fs.existsSync(capture) ? fs.readFileSync(capture, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  try {
    const page = await appWindow(app)
    await page.setViewportSize({ width: 1400, height: 1000 }); await skipAgentGuides(page)
    const orders: any[] = []
    await app.evaluate(() => {
      const runtime = globalThis as any
      runtime.agyOrders = {}; runtime.agyPermission = null
      runtime.fetch = async (input: string, init?: RequestInit) => {
        const url = new URL(String(input))
        // Ambio holds the turn for the agent and records its answer (DECISIONS 2026-11-16).
        const held = url.pathname === '/api/canvas/claim' ? runtime.agyOrders[JSON.parse(String(init?.body)).messageId] : undefined
        if (url.pathname === '/api/canvas/claim') return new Response(JSON.stringify(held ? { messages: [{ ...held, leaseToken: 'held' }] } : { error: 'not found' }), { status: held ? 200 : 409 })
        if (url.pathname === '/api/canvas/context') return new Response(JSON.stringify({ text: '', nextOffset: -1 }))
        if (url.pathname === '/api/canvas/reply') { runtime.agyReply = JSON.parse(String(init?.body)).body; return new Response('{}') }
        if (url.pathname === '/api/canvas/release') return new Response('{}')
        if (url.pathname === '/api/agent/permission') {
          const body = JSON.parse(String(init?.body))
          runtime.agyPermission = { ...body, id: 'permission-1', askedAt: Date.now(), expiresAt: Date.now() + 110000 }
          return new Promise(resolve => { runtime.agyDecide = (decision: string) => { runtime.agyPermission = null; resolve(new Response(JSON.stringify({ decision, answered: true }), { status: 200 })) } })
        }
        const found = runtime.agyOrders[url.searchParams.get('messageId') ?? '']
        return new Response(JSON.stringify(found ?? { error: 'not found' }), { status: found ? 200 : 404 })
      }
    })
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url()); let body: any = []
      if (url.pathname === '/api/canvas/send') {
        const sent = route.request().postDataJSON()
        body = { ...sent, workspaceId: 'demo', status: 'queued', deliveryMode: 'addressed', createdAt: Date.now() }; orders.push(body)
        await app.evaluate((_, order) => { (globalThis as any).agyOrders[order.id] = order }, body)
      }
      if (url.pathname === '/api/canvas/history') body = { messages: [...orders].reverse(), nextCursor: '' }
      if (url.pathname === '/api/agent/presence') body = { connections: [] }
      if (url.pathname === '/api/agent/permission') body = { requests: await app.evaluate(() => { const permission = (globalThis as any).agyPermission; return permission ? [permission] : [] }) }
      if (url.pathname === '/api/agent/permission/decide') await app.evaluate((_, decision) => (globalThis as any).agyDecide(decision), route.request().postDataJSON().decision)
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const panel = page.getByRole('complementary', { name: 'Agent inbox' })
    await agentMenu(panel).choose('antigravity-cli')
    const setup = agentSetup(panel)
    await setup.close()
    const readiness = panel.getByRole('region', { name: 'Agent readiness' })
    const setUpAntigravity = readiness.getByRole('button', { name: 'Set up Antigravity' })
    await expect(setUpAntigravity).toBeVisible()
    // A registration written by another process has no same-window IPC event.
    const projectConfig = path.join(root, '.agents', 'mcp_config.json')
    fs.mkdirSync(path.dirname(projectConfig), { recursive: true })
    fs.writeFileSync(projectConfig, JSON.stringify({ mcpServers: { ambio: { command: 'fixture' } } }))
    await expect(setUpAntigravity).toBeHidden()
    fs.writeFileSync(projectConfig, '{"mcpServers":{}}')
    await expect(setUpAntigravity).toBeVisible()
    // A hot-reloaded preload may expose the new read before main has picked it up.
    await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('agent:required-tool-setup') })
    await setUpAntigravity.click()
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    const client = settings.getByRole('button', { name: /^Antigravity CLI.*Ambio not added/ })
    await expect(client).toHaveAttribute('aria-pressed', 'true')
    await expect(client).toHaveAttribute('data-tone', 'attention')
    await settings.getByRole('button', { name: 'Add Ambio', exact: true }).click()
    await expect(settings.getByRole('button', { name: 'Repair Ambio', exact: true })).toBeVisible()
    const servers = JSON.parse(fs.readFileSync(mcpConfig, 'utf8')).mcpServers
    expect(servers.ambio?.command).toBeTruthy()
    expect(servers.existing).toEqual(existing)
    const cliSettings = JSON.parse(fs.readFileSync(path.join(cliConfig, 'settings.json'), 'utf8'))
    expect(cliSettings.permissions.allow).toEqual(['mcp(existing/*)', 'mcp(ambio/*)'])
    await settings.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(settings).toBeHidden()
    await expect(setUpAntigravity).toBeHidden()
    // Selecting the client should load the cold catalog without a manual refresh.
    // Cold means starting the ACP route too, which can take longer than 8s after other journeys.
    await expect.poll(() => captured().flatMap(item => item.catalog ?? []).sort(), { timeout: 20000 }).toEqual(['acp', 'print'])
    await setup.chooseModel('Gemini Fixture')
    // The thinking level is chosen in the same control, back on its rows.
    await setup.chooseThinking('Low')
    await expect(setup.trigger).toHaveAccessibleName('Client and model: Antigravity CLI, Gemini Fixture, Low thinking')
    // The ACP connection offers the shared access levels; Ask me sends requests to the conversation.
    expect(await setAgentAccess(panel, 'Antigravity CLI', 'Ask me')).toEqual(['confirm', 'full'])
    // The message box says nothing about the connection or its access.
    await expect(panel.locator('.ambio-inbox__transport')).toHaveCount(0)
    // An attached image goes to Antigravity with its turn: it says it takes images.
    const shot = path.join(home, 'shot.png')
    fs.writeFileSync(shot, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwHwqZYRwAU7QG/i/m3WkAAAAASUVORK5CYII=', 'base64'))
    await app.evaluate(({ dialog }, file) => { (dialog as any).showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, shot)
    await panel.getByRole('button', { name: 'Attach context' }).click()
    await panel.getByRole('dialog', { name: 'Attach context' }).getByRole('button', { name: 'Files…' }).click()
    await expect(panel.locator('.ambio-inbox__compose .ambio-inbox__chip', { hasText: 'shot.png' })).toHaveCount(1)
    const textbox = panel.getByRole('textbox', { name: 'Instruction for your agent' })
    // The / menu: Ambio's own commands, then Antigravity's, as it advertises them.
    await textbox.fill('/')
    const commands = panel.getByRole('listbox', { name: 'Commands' })
    await expect(commands.locator('.ambio-inbox__picker-label')).toHaveText(['Ambio', 'Antigravity CLI'])
    // Ambio's /plan and Antigravity's own command have distinct names.
    await expect(commands.getByRole('option', { name: /^\/plan/ })).toHaveCount(1)
    await expect(commands.getByRole('option', { name: /^\/agent:plan/ })).toHaveCount(1)
    await expect(commands.getByRole('button', { name: 'Refresh commands' })).toBeEnabled()
    expect(captured().flatMap(item => item.catalog ?? []).sort()).toEqual(['acp', 'print'])
    await commands.getByRole('button', { name: 'Refresh commands' }).click()
    await expect.poll(() => captured().filter(item => item.catalog === 'acp').length).toBe(2)
    await expect(commands.getByRole('option', { name: /^\/goal/ })).toBeVisible()
    await page.screenshot({ path: 'test-results/slash-commands.png' })
    // Ambio's commands act at once and are not sent.
    await expect(commands.getByRole('option', { name: /^\/(ask|propose|build)\b/ })).toHaveCount(0)
    // /plan asks for a plan first, for the next message only; its chip takes it back.
    await textbox.fill('/plan')
    await textbox.press('Enter')
    await expect(textbox).toHaveValue('')
    const plan = panel.getByRole('button', { name: 'Plan first. Remove' })
    await expect(plan).toBeVisible()
    await plan.click()
    await expect(plan).toHaveCount(0)
    // /mcp opens Settings at the MCP servers every agent gets.
    await textbox.fill('/mcp')
    await textbox.press('Enter')
    await expect(settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'MCP servers', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(settings.getByText('Add a server', { exact: true })).toBeVisible()
    await expect(textbox).toHaveValue('')
    await settings.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(settings).toHaveCount(0)
    // /usage asks only the agent in use (each look starts the client); a window past 80% is called out.
    await textbox.fill('/usage')
    await textbox.press('Enter')
    const usage = page.getByRole('dialog', { name: 'Usage limits' })
    const agy = usage.locator('.ambio-usage__client', { hasText: 'Antigravity CLI' })
    await expect(agy.getByRole('meter', { name: 'Antigravity CLI, Weekly (Gemini Models)' })).toHaveAttribute('aria-valuenow', '88')
    await expect(agy).toHaveAttribute('data-warning', 'true')
    await expect(agy).toContainText('40% used')
    await expect(usage.locator('.ambio-usage__client')).toHaveCount(1)
    await page.screenshot({ path: 'test-results/usage-panel.png' })
    await page.keyboard.press('Escape')
    await expect(usage).toHaveCount(0)
    // /usage-all asks every agent Ambio can start.
    await textbox.fill('/usage-all')
    await textbox.press('Enter')
    await expect(usage.locator('.ambio-usage__client', { hasText: 'Antigravity CLI' }).getByRole('meter').first()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(usage).toHaveCount(0)
    // The agent's command goes with the message and runs before the request.
    await textbox.fill('/go')
    await textbox.press('Enter')
    await expect(textbox).toHaveValue('/goal ')
    await textbox.pressSequentially('Fix the fixture')
    await textbox.press('Shift+Enter')
    await textbox.pressSequentially('Check the attached image first.')
    await panel.getByRole('button', { name: 'Start Antigravity CLI', exact: true }).click()
    await expect.poll(() => captured().some(item => item.transport === 'acp')).toBe(true)
    await expect.poll(() => captured().find(item => item.blocks)?.blocks).toEqual(['text', 'image'])
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' })
    const activeTurn = panel.getByRole('region', { name: 'Antigravity CLI working' })
    const work = activeTurn.locator('.ambio-turn__fold')
    await expect(work.locator(':scope > summary')).toHaveText('Working…')
    await expect(work).toHaveJSProperty('open', true)
    const thinking = work.locator('.ambio-turn__thinking').first()
    await expect(thinking).toContainText('The fixture needs one approved line')
    await expect(thinking.locator('[data-live]')).toHaveCSS('animation-name', 'ambio-turn-shimmer')
    fs.writeFileSync(`${activityGate}-think`, '')
    const command = activeTurn.locator('.ambio-turn__tool-name').filter({ hasText: 'fixture check' })
    await expect(command).toBeVisible()
    await expect(thinking.locator('[data-live]')).toHaveCount(0)
    await expect(command).toHaveCSS('animation-name', 'ambio-turn-shimmer')
    await page.clock.setFixedTime(new Date(Date.now() + 120000))
    await expect(activeTurn.getByRole('status')).toHaveText(/Working for 2 min/)
    await expect(command).toHaveCSS('animation-name', 'ambio-turn-shimmer')
    fs.writeFileSync(`${activityGate}-tool`, '')
    await expect(command).toHaveCSS('animation-name', 'none')
    await expect(activeTurn.getByRole('status')).toHaveText('Waiting for an update')
    await page.clock.setFixedTime(new Date())
    fs.writeFileSync(`${activityGate}-continue`, '')
    // The command ran first, then Ambio's request in the same session.
    const order = captured().filter(item => item.command || item.blocks).map(item => item.command ?? 'request')
    expect(order).toEqual(['/goal Fix the fixture', 'request'])
    expect(captured().find(item => item.blocks)?.prompt).toContain('Check the attached image first.')
    expect(captured().find(item => item.blocks)?.prompt).not.toContain('/goal')
    await expect.poll(() => app.evaluate(() => !!(globalThis as any).agyPermission)).toBe(true)
    const liveRows = activeTurn.locator('.ambio-turn__work > li')
    await expect.poll(() => liveRows.evaluateAll(rows => rows.map(row => row.getAttribute('data-kind')))).toEqual(['thinking', 'tool', 'thinking', 'steps'])
    await expect(command).toBeVisible()
    const secondThought = liveRows.nth(2)
    await expect(secondThought.locator('details')).toHaveCount(0)
    await expect(secondThought.getByText('The first command finished.', { exact: false })).toBeVisible()
    await expect(liveRows.last().getByRole('button', { name: /4 tool calls/ })).toHaveAttribute('aria-expanded', 'false')
    expect(await app.evaluate(() => (globalThis as any).agyPermission.messageId)).toBe(orders[0].id)
    expect(fs.existsSync(path.join(root, 'fixture.txt'))).toBe(false)
    // Reload restores the daemon's pending desk even without a WebSocket.
    await page.reload()
    await page.getByRole('button', { name: /^Message agent/ }).click()
    await panel.getByRole('group', { name: 'Permission request: Edit fixture.txt' }).getByRole('button', { name: 'Allow', exact: true }).click()
    expect(captured().flatMap(item => item.catalog ?? []).sort()).toEqual(['acp', 'acp', 'print'])
    await expect.poll(() => fs.existsSync(path.join(root, 'fixture.txt'))).toBe(true)
    // The tool call's update replaced it in place, with its change behind one expandable diff.
    const activity = panel.getByRole('list', { name: 'What the agent is doing' })
    // Consecutive tools open as one group even while the turn is running.
    for (const toggle of await activity.locator('.ambio-turn__steps-toggle[aria-expanded="false"]').all()) await toggle.click()
    const edit = activity.locator('.ambio-turn__step-list > li').filter({ hasText: 'fixture.txt' })
    await expect(edit).toHaveCount(1)
    // A finished step says nothing about being done; it opens to its change.
    await expect(edit).not.toContainText('done')
    await edit.getByRole('button', { expanded: false }).click()
    await expect(edit.locator('pre')).toContainText('+approved')
    // agy's other steps: each said once, Ambio's call by name and opening to what it asked, the failed read marked.
    // A file reads by its name, its folder after it; the row wraps rather than clipping.
    const skill = activity.locator('.ambio-turn__step-list > li').filter({ has: page.locator('.ambio-turn__tool-name', { hasText: /^SKILL\.md$/ }) })
    await expect(skill).toHaveCount(1)
    await expect(skill.locator('.ambio-turn__target')).toHaveText('~/.gemini/config/skills/ambio-inbox')
    expect(await skill.evaluate(row => getComputedStyle(row).whiteSpace)).toBe('normal')
    const architecture = activity.locator('.ambio-turn__step-list > li').filter({ hasText: 'Get architecture' })
    await expect(architecture).toContainText('overview')
    await expect(activity.locator('.ambio-turn__state[data-failed]')).toHaveText('failed')
    await expect(activity).not.toContainText('·')
    await architecture.getByRole('button').click()
    await expect(architecture.locator('pre').last()).toContainText('3 systems')
    await page.screenshot({ path: 'test-results/turn-antigravity-steps.png' })
    await expect(textbox).toBeEnabled()
    await textbox.fill('Use the corrected instruction')
    await panel.getByRole('button', { name: 'Queue next message', exact: true }).click()
    await panel.getByRole('list', { name: 'Queued messages' }).getByRole('button', { name: 'Steer now', exact: true }).click()
    await expect.poll(() => captured().some(item => item.steering === 'Use the corrected instruction')).toBe(true)
    const runKey = (await page.evaluate(() => window.ambio.listDeliveryRuns('demo')))[0].key
    const runEvents = () => page.evaluate(key => window.ambio.listDeliveryEvents('demo', key), runKey)
    await expect.poll(async () => (await runEvents()).some(event => event.kind === 'text' && event.live && event.text === 'Corrected')).toBe(true)
    const turnCard = panel.locator('.ambio-turn').first()
    await turnCard.evaluate(card => {
      const fold = card.querySelector<HTMLDetailsElement>('.ambio-turn__fold')!
      const body = fold.querySelector('.ambio-turn__fold-body')!
      const presentation = { animatedClose: false, firstText: '', answeredWhileOpen: false, textInWork: false }
      Object.assign(window, { presentation })
      const observer = new MutationObserver(() => {
        presentation.textInWork ||= !!card.querySelector('.ambio-turn__work > li[data-kind="text"]')?.textContent?.includes('Corrected')
        const text = card.querySelector(':scope > .ambio-inbox__prose')?.textContent?.trim()
        if (!text) return
        presentation.firstText = text
        presentation.answeredWhileOpen = fold.open
        observer.disconnect()
      })
      observer.observe(card, { childList: true, subtree: true, characterData: true })
      const watch = () => {
        presentation.animatedClose ||= body.getAnimations().some(animation => animation.playState === 'running')
        if (card.isConnected && !presentation.firstText) requestAnimationFrame(watch)
      }
      requestAnimationFrame(watch)
    })
    // The history poll can see the saved reply before activity polling catches
    // up. Hold the last provider chunk to force those snapshots out of order.
    const savedHistory = page.waitForResponse(async response => response.url().includes('/api/canvas/history') &&
      (await response.json()).messages?.some((message: any) => message.reply?.body === 'Corrected fixture reply.'))
    orders[0].status = 'answered'
    orders[0].reply = { body: 'Corrected fixture reply.', agent: 'antigravity-cli', createdAt: Date.now() }
    await savedHistory
    await expect(turnCard.locator('.ambio-turn__fold')).toHaveJSProperty('open', true)
    await expect(turnCard.getByText('Corrected', { exact: true })).toHaveCount(0)
    fs.writeFileSync(`${activityGate}-reply`, '')
    await expect.poll(async () => (await page.evaluate(() => window.ambio.listDeliveryRuns('demo'))).at(-1)?.state).toBe('completed')
    const runs = await page.evaluate(() => window.ambio.listDeliveryRuns('demo'))
    expect(runs[0].transport).toBe('acp')
    expect(runs[0].thinking).toBe('low')
    const events = await runEvents()
    expect(events.filter(event => event.kind === 'text').map(event => [event.id?.startsWith('live:'), event.text, event.live])).toEqual([[true, 'Corrected fixture reply.', undefined]])
    expect(events.filter(event => event.id === 'edit')).toHaveLength(1)
    expect(events.some(event => 'content' in event)).toBe(false)
    // Three prompts used tokens: the /goal command, the request and the correction.
    expect(runs[0].usage).toMatchObject({ inputTokens: 300, outputTokens: 21 })
    await expect.poll(() => app.evaluate(() => (globalThis as any).agyReply)).toBe('Corrected fixture reply.')
    const finished = panel.locator('.ambio-turn[data-state="answered"]').first()
    const disclosure = finished.locator('.ambio-turn__fold > summary')
    await expect(disclosure).toHaveText(/Worked for .* steps/)
    await expect(finished.getByText('Corrected fixture reply.')).toHaveCount(1)
    await expect.poll(() => page.evaluate(() => (window as any).presentation)).toEqual({ animatedClose: true, firstText: 'Corrected', answeredWhileOpen: false, textInWork: false })
    await expect(finished.locator('.ambio-turn__thinking')).toHaveCount(2)
    await expect(finished.locator('.ambio-turn__thinking').first()).toBeHidden()
    await disclosure.click()
    await expect(finished.locator('.ambio-turn__work > li').first()).toContainText('The fixture needs one approved line')
    await expect(finished.locator('.ambio-turn__thinking').first()).toBeVisible()
    await expect(finished.getByText('fixture check', { exact: true })).toBeVisible()
    const calls = finished.getByRole('button', { name: /tool calls/ }).first()
    await expect(calls).toHaveAttribute('aria-expanded', 'true')
    await expect(finished.locator('.ambio-turn__step-list').first()).toBeVisible()
    await calls.click()
    await expect(finished.locator('.ambio-turn__step-list').first()).toBeHidden()
    await expect(finished.locator('.ambio-turn__fold')).toHaveJSProperty('open', true)
    await expect(finished.getByText('Corrected fixture reply.')).toHaveCount(1)
    await expect(panel.getByText('300 input, 21 output tokens')).toBeVisible()
    const server = captured().find(item => item.mcpServers)?.mcpServers[0]
    // The project and the conversation whose cursor its calls move; no team or mapping credentials.
    expect(server.env).toEqual([{ name: 'AMBIO_WORKSPACE_ID', value: 'demo' }, { name: 'AMBIO_THREAD_ID', value: expect.any(String) }])
    expect(server.args).toContain('--ambio-host=antigravity-cli')
    await setup.openModels()
    await expect(setup.models.getByRole('menuitemradio')).toHaveText([
      /Default/, /Gemini Fixture/, /Plain Fixture/, /Claude Fixture/,
    ])
    await setup.chooseModel('Claude Fixture')
    await setup.close()
    await textbox.fill('Switch the model')
    await panel.getByRole('button', { name: 'Start Antigravity CLI', exact: true }).click()
    await expect(panel.getByRole('alert')).toContainText('Start a new conversation')
    expect(orders).toHaveLength(1)
    expect(captured().some(item => item.transport === 'print')).toBe(false)
    await panel.getByRole('button', { name: 'New conversation', exact: true }).click()
    await setup.chooseModel('Claude Fixture')
    await textbox.fill('Use the other model')
    await panel.getByRole('button', { name: 'Start Antigravity CLI', exact: true }).click()
    await expect.poll(() => captured().some(item => item.transport === 'print')).toBe(true)
    expect(captured().find(item => item.transport === 'print').args).toEqual(expect.arrayContaining(['--model', 'claude-fixture', '--dangerously-skip-permissions']))
    await expect(panel.locator('.ambio-inbox__transport')).toHaveCount(0)
    // Full access on the ACP connection approves the agent's request without a card.
    await panel.getByRole('button', { name: 'New conversation', exact: true }).click()
    await setup.chooseModel('Gemini Fixture')
    await setAgentAccess(panel, 'Antigravity CLI', 'Full access')
    await textbox.fill('Edit without asking')
    await panel.getByRole('button', { name: 'Start Antigravity CLI', exact: true }).click()
    await expect.poll(() => captured().filter(item => item.permission?.optionId === 'yes').length).toBe(2)
    expect(await app.evaluate(() => (globalThis as any).agyPermission)).toBe(null)
    await expect.poll(async () => (await page.evaluate(() => window.ambio.listDeliveryRuns('demo'))).filter(run => run.transport === 'acp').every(run => run.state === 'completed')).toBe(true)
    await textbox.fill('/project-con')
    const liveCommand = commands.getByRole('option', { name: /\/project-context/ })
    await expect(liveCommand).toContainText('<scope>')
    await liveCommand.click()
    const promptCount = captured().filter(item => item.blocks).length
    await panel.getByRole('button', { name: 'Start Antigravity CLI', exact: true }).click()
    await expect.poll(() => captured().filter(item => item.command === '/project-context').length).toBe(1)
    await expect.poll(() => app.evaluate(() => (globalThis as any).agyReply)).toBe('Project context from the native command.')
    expect(captured().filter(item => item.blocks)).toHaveLength(promptCount)
    const orderCount = orders.length
    await panel.getByRole('button', { name: 'New conversation', exact: true }).click()
    await setup.chooseModel('Claude Fixture')
    await textbox.fill('/goal should stay in the draft')
    await panel.getByRole('button', { name: 'Start Antigravity CLI', exact: true }).click()
    await expect(panel.getByRole('alert')).toContainText('/goal is unavailable on this connection')
    expect(orders).toHaveLength(orderCount)
    await page.screenshot({ path: 'test-results/antigravity-transport.png' })
  } finally { await app.close(); fs.rmSync(home, { recursive: true, force: true }) }
})

test('Antigravity reopens without an introduction and setup replaces a partial catalog automatically', async () => {
  test.setTimeout(60000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-agy-reopen-'))
  const root = path.join(home, 'project')
  fs.mkdirSync(root); fs.mkdirSync(path.join(home, '.ambio'))
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Antigravity fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  fs.writeFileSync(path.join(home, '.ambio', 'agent-executable-overrides.json'), JSON.stringify({ 'antigravity-cli': path.resolve(__dirname, 'fixtures', 'antigravity-agent.cjs') }))
  const config = path.join(home, '.gemini', 'config')
  fs.mkdirSync(config, { recursive: true }); fs.writeFileSync(path.join(config, 'mcp_config.json'), JSON.stringify({ mcpServers: { ambio: { command: 'fixture' } } }))
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const app = await electron.launch({ args: ['.'], env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, AMBIO_E2E: '1', AMBIO_E2E_AGENTS: '1', AMBIO_API_TOKEN: 'ambio-antigravity-reopen-ui-token-1234567' } })
  try {
    const page = await appWindow(app)
    await page.setViewportSize({ width: 1400, height: 1000 })
    // Every guide read except the handoff's, and Antigravity chosen here before.
    await skipAgentGuides(page)
    await page.evaluate(() => {
      const seen = JSON.parse(localStorage.getItem('ambio:destination-guides-seen') ?? '[]') as string[]
      localStorage.setItem('ambio:destination-guides-seen', JSON.stringify(seen.filter(id => id !== '')))
      localStorage.setItem('delivery_host_demo', 'antigravity-cli')
    })
    // Which agents are connected is slow to answer, so the agents arrive before the one to start on.
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url())
      if (url.pathname === '/api/agent/presence') await new Promise(resolve => setTimeout(resolve, 2500))
      const body = url.pathname === '/api/canvas/history' ? { messages: [], nextCursor: '' } : url.pathname === '/api/agent/presence' ? { connections: [] } : []
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {})
    })
    await page.reload()
    await page.evaluate(() => {
      (window as any).__introSeen = false
      new MutationObserver(() => { const intro = document.querySelector('[role="dialog"][aria-label^="Before you use"]'); if (intro) (window as any).__introSeen = intro.getAttribute('aria-label') })
        .observe(document.body, { childList: true, subtree: true })
    })
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const panel = page.getByRole('complementary', { name: 'Agent inbox' })
    await expect(agentSetup(panel).trigger).toHaveAccessibleName(/^Client and model: Antigravity CLI/, { timeout: 15000 })
    expect(await page.evaluate(() => (window as any).__introSeen)).toBe(false)
    await expect(page.getByRole('dialog', { name: /^Before you use / })).toHaveCount(0)

    // Reopen in project setup with a saved list from an older build that
    // contains only the last conversation's model.
    const setup = agentSetup(panel)
    await setup.openModels()
    await expect(setup.models.getByRole('menuitemradio', { name: 'Plain Fixture' })).toBeVisible()
    const directory = path.join(home, '.ambio', 'antigravity-catalogs')
    const [filename] = fs.readdirSync(directory)
    const file = path.join(directory, filename)
    const { models, commands } = JSON.parse(fs.readFileSync(file, 'utf8'))
    fs.writeFileSync(file, JSON.stringify({ models: models.slice(0, 1), commands }))
    const setupUrl = new URL(page.url())
    setupUrl.searchParams.set('connect', '1')
    setupUrl.searchParams.delete('blank')
    await page.goto(setupUrl.toString())
    await page.getByRole('radiogroup', { name: 'Agents' }).getByRole('radio', { name: /Antigravity CLI/ }).click()
    const picker = page.getByRole('button', { name: 'Model and thinking: Default model' })
    await expect(picker).toBeEnabled()
    await picker.click()
    await page.getByRole('button', { name: 'Model: Default' }).click()
    await expect(page.getByRole('menu', { name: 'Model' }).getByRole('menuitemradio')).toHaveText([
      /Default/, /Gemini Fixture/, /Plain Fixture/, /Claude Fixture/,
    ])
  } finally { await app.close(); fs.rmSync(home, { recursive: true, force: true }) }
})
