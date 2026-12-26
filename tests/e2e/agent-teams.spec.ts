import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentMenu, agentSetup, skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

/** Ambio with the team "Opus plans", its stand-in agents, and a journal of what they did. */
async function withTeamApp(run: (context: { app: ElectronApplication; page: Page; root: string; journal: string }) => Promise<void>) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-teams-ui-'))
  const root = path.join(home, 'project')
  const bin = path.join(home, 'bin')
  const journal = path.join(home, 'team-journey.log')
  fs.mkdirSync(root); fs.mkdirSync(bin); fs.mkdirSync(path.join(home, '.ambio'))
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Team fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  fs.writeFileSync(path.join(home, '.ambio', 'teams.json'), JSON.stringify({ teams: [{
    id: 'team-e2e', name: 'Opus plans', autoName: false, createdAt: 1, updatedAt: 1, maxChildren: 3, isolation: 'shared',
    lead: [{ client: 'claude-code', model: 'opus' }],
    roles: [{ id: 'executor', name: 'Executor', purpose: 'Builds what the lead plans.', candidates: [{ client: 'claude-code', model: 'tired' }, { client: 'claude-code', model: 'fresh' }] }],
  }] }))
  const agent = fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-team-agent.cjs'), 'utf8')
  const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
  fs.mkdirSync(path.dirname(script), { recursive: true }); fs.writeFileSync(script, agent)
  if (process.platform !== 'win32') fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${agent}`, { mode: 0o755 })
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const launchPath = process.platform === 'win32' ? [bin, path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32')].join(path.delimiter) : bin
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, PATH: launchPath, AMBIO_E2E: '1', AMBIO_E2E_AGENTS: '1', AMBIO_TEST_TEAM_LOG: journal, AMBIO_API_TOKEN: 'ambio-isolated-ui-teams-test-token-12345' },
  })
  try {
    // archd in main: every request a turn makes, including the ones the team starts itself.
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
        if (url.pathname === '/api/canvas/reply') { runtime.deliveryReplies[sent.msgId] = sent.body; return json({ message: {} }) }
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
        const { orders, replies } = await app.evaluate(() => ({ orders: Object.values((globalThis as any).deliveryOrders) as any[], replies: (globalThis as any).deliveryReplies as Record<string, string> }))
        const messages = orders.map(order => replies[order.id] ? { ...order, status: 'answered', reply: { agent: 'claude-code', body: replies[order.id], createdAt: Date.now() } } : order)
        body = { messages: messages.sort((a, b) => b.createdAt - a.createdAt), nextCursor: '', availableCount: messages.length }
      }
      if (url.pathname === '/api/agent/presence') body = { connected: false, connections: [] }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })

    await run({ app, page, root, journal })
  } catch (error) {
    // What the stand-in agents did, for a failure's report.
    if (fs.existsSync(journal)) console.log(fs.readFileSync(journal, 'utf8'))
    throw error
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

/**
 * A team in one conversation (docs/AGENT_TEAMS_PLAN.md §8, §11): the person
 * starts a conversation with a team; the lead hands a task to its executor;
 * the executor runs out of usage and its backup finishes it in the same
 * conversation; the result goes back to the lead, which answers. The person
 * sees all of it in the lead's conversation. Stand-in Claude Code
 * (fixtures/claude-team-agent.cjs) plays every part; archd is stood in for in
 * main, as in agent-delivery.spec.ts.
 */
test('a team\'s lead delegates, a backup takes over when the executor runs out, and the lead is given the result', async () => {
  test.setTimeout(150_000)
  await withTeamApp(async ({ page, root, journal }) => {
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
    const destination = agentMenu(inbox)
    // Teams are offered for a new conversation, above single agents, by name alone.
    await destination.open()
    const teamChoice = destination.group('Teams').filter({ hasText: 'Opus plans' })
    await expect(teamChoice).toBeEnabled()
    await expect(teamChoice).toHaveText('Opus plans')
    await destination.close()
    await destination.choose('team:team-e2e')
    await expect(destination.trigger).toHaveAttribute('data-value', 'team:team-e2e')
    await destination.close()

    // A team sets its own models: the menu names the team and offers its page instead.
    const setup = agentSetup(inbox)
    await expect(setup.trigger).toContainText('Opus plans')
    await setup.showRows()
    await expect(setup.panel.getByRole('button', { name: /^Model:/ })).toHaveCount(0)
    await expect(setup.panel.getByRole('group', { name: 'Thinking' })).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('composer-team.png') })
    await setup.panel.getByRole('button', { name: /Edit team/ }).click()
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await expect(settings.getByRole('textbox', { name: 'Team name' })).toHaveValue('Opus plans')
    await settings.getByRole('button', { name: 'Close' }).click()
    await expect(settings).toHaveCount(0)

    const box = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
    await box.fill('Build the widget.')
    await box.press('Enter')

    // One conversation shows the task with who did it, the handoff, and the lead's answer, with no team banner above.
    // While it works, the task is a row pinned under the conversation.
    const pinned = inbox.getByRole('group', { name: 'Team tasks in progress' })
    const working = pinned.getByRole('region', { name: 'Executor task: Build the widget' })
    await expect(working).toBeVisible({ timeout: 30_000 })
    // No state label: it says what the agent is doing, and the strip is never squeezed below its rows.
    await expect(working.locator('.ambio-team__now')).toHaveText('Building the widget.', { timeout: 30_000 })
    await expect(working.getByRole('status')).not.toContainText(/working/i)
    expect(await pinned.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && getComputedStyle(el).flexShrink === '0')).toBe(true)
    await page.screenshot({ path: 'test-results/team-task-pinned.png' })
    // Done, it takes its place in the conversation, still one row: logo, role, title and state.
    const task = inbox.getByRole('region', { name: 'Executor task: Build the widget' })
    await expect(task.getByRole('status').first()).toHaveAccessibleName('Done', { timeout: 60_000 })
    await expect(task.getByRole('status').first()).not.toContainText('Done')
    await expect(pinned).toHaveCount(0)
    const row = task.getByRole('button', { name: /Executor\s*Build the widget/ })
    await expect(row).toHaveAttribute('aria-expanded', 'false')
    await expect(task.locator('.ambio-team__logo')).toHaveCount(1)
    expect((await task.boundingBox())!.height).toBeLessThan(40)
    await expect(task).not.toContainText('Built the widget in widget.txt.')
    // Opened, it shows the handoff and the agent's work, with no card or heading of its own.
    await row.click()
    await expect(task).toContainText('ran out of usage')
    await expect(task).toContainText('continued.')
    await expect(task).toContainText('Built the widget in widget.txt.')
    await expect(task.locator('.ambio-inbox__reply-heading')).toHaveCount(0)
    // No footer of buttons: the row's own icon opens the agent's conversation.
    for (const name of ['Brief', 'Message', 'Open']) await expect(task.getByRole('button', { name, exact: true })).toHaveCount(0)
    await expect(task.getByRole('button', { name: 'Open the conversation for Build the widget' })).toHaveCount(1)
    // An agent's reply names its client by its logo.
    await expect(inbox.locator('.ambio-turn .ambio-inbox__reply-heading .ambio-turn__logo').first()).toBeVisible()
    await expect(inbox.getByText('The widget is built and checked.').first()).toBeVisible({ timeout: 30_000 })
    // The results the lead was given are the task row's; they are not shown again as its prompt.
    await expect(inbox.getByText('Results from your team.')).toHaveCount(0)
    // The task sits just above the lead's reply about it, in the same message, not under the one before.
    const withTask = inbox.locator('article.ambio-inbox__message', { has: page.getByRole('region', { name: 'Executor task: Build the widget' }) })
    await expect(withTask).toContainText('The widget is built and checked.')
    await expect(withTask).not.toContainText('I handed the widget to the executor.')
    const rowBox = (await task.boundingBox())!, replyBox = (await withTask.locator('.ambio-turn').first().boundingBox())!
    expect(rowBox.y).toBeLessThan(replyBox.y)
    expect(replyBox.y - (rowBox.y + rowBox.height)).toBeLessThan(18)
    expect(fs.readFileSync(path.join(root, 'widget.txt'), 'utf8')).toBe('widget\n')
    // A task's long reply wraps or scrolls inside its own card; the conversation never scrolls sideways.
    const history = inbox.getByLabel('Messages')
    expect(await history.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    const card = await task.boundingBox(), panel = await history.boundingBox()
    expect(card!.x + card!.width).toBeLessThanOrEqual(panel!.x + panel!.width + 0.5)
    // The conversation keeps its team: the reply box names it, not the lead's client and model.
    await expect(setup.trigger).toContainText('Opus plans')
    await setup.showRows()
    await expect(setup.panel.getByRole('button', { name: 'Client: Opus plans' })).toBeEnabled()
    await expect(setup.panel.getByRole('button', { name: /^Model:/ })).toHaveCount(0)
    await setup.close()
    await page.screenshot({ path: 'test-results/team-conversation.png' })

    // What happened, in order, in the agents' own words.
    const said = fs.readFileSync(journal, 'utf8')
    expect(said).toMatch(/opus lead delegating \(endpoint given, new session\)[\s\S]*delegate answered 200[\s\S]*tired executor out of usage[\s\S]*fresh executor building[\s\S]*lead woken with results/)
  })
})

test('a conversation with one agent is handed to a team, and stays the same conversation', async () => {
  test.setTimeout(150_000)
  await withTeamApp(async ({ app, page, journal }) => {
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
    const destination = agentMenu(inbox)
    await destination.choose('claude-code')
    await destination.close()
    const box = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
    await box.fill('Look at the widget.')
    await box.press('Enter')
    await expect(inbox.getByText('Built the widget in widget.txt.').first()).toBeVisible({ timeout: 30_000 })

    // The open conversation offers the team, whose lead can go on with it, and keeps its messages when it is chosen.
    await destination.open()
    const teamChoice = destination.group('Teams').filter({ hasText: 'Opus plans' })
    await expect(teamChoice).not.toContainText('Starts a new conversation')
    await destination.close()
    await destination.choose('team:team-e2e')
    await destination.close()
    await expect(inbox.getByText('Look at the widget.').first()).toBeVisible()
    await expect(agentSetup(inbox).trigger).toContainText('Opus plans')

    await box.fill('Now build it with the team.')
    await box.press('Enter')
    // The lead goes on with the session it had, told now that it leads a team.
    await expect(inbox.getByText('The widget is built and checked.').first()).toBeVisible({ timeout: 90_000 })
    await expect(inbox.getByText('Look at the widget.').first()).toBeVisible()
    await expect(agentSetup(inbox).trigger).toContainText('Opus plans')
    const threads = await app.evaluate(() => Object.values((globalThis as any).deliveryOrders as Record<string, any>)
      .filter(order => ['Look at the widget.', 'Now build it with the team.'].includes(order.note)).map(order => order.threadId || order.id))
    expect(threads).toHaveLength(2)
    expect(new Set(threads).size).toBe(1)
    expect(fs.readFileSync(journal, 'utf8')).toMatch(/opus lead delegating \(endpoint given, session continued\)/)

    // Editing the team from here reaches this conversation at once.
    const setup = agentSetup(inbox)
    await setup.showRows()
    await setup.panel.getByRole('button', { name: /Edit team/ }).click()
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByRole('textbox', { name: 'Team name' }).fill('Opus leads')
    await settings.getByRole('button', { name: 'Save team' }).click()
    await settings.getByRole('button', { name: 'Close' }).click()
    await expect(setup.trigger).toContainText('Opus leads')

    // One agent takes the conversation back; its messages and the team's task stay.
    await destination.open()
    await page.screenshot({ path: test.info().outputPath('team-client-menu.png') })
    await destination.choose('claude-code')
    await destination.close()
    await expect(setup.trigger).not.toContainText('Opus leads')
    await box.fill('Finish it alone.')
    await box.press('Enter')
    await expect(inbox.getByText('Finished it myself.').first()).toBeVisible({ timeout: 30_000 })
    await expect(inbox.getByText('Look at the widget.').first()).toBeVisible()
    await expect(inbox.getByText('Build the widget', { exact: true }).first()).toBeVisible()
    await expect(setup.trigger).not.toContainText('Opus leads')
    expect(fs.readFileSync(journal, 'utf8')).toMatch(/working alone \(endpoint missing, session continued\)/)
    // And the team can have it again.
    await destination.open()
    await expect(destination.group('Teams').filter({ hasText: 'Opus leads' })).toBeEnabled()
    await expect(destination.group('Teams').filter({ hasText: 'Opus leads' })).not.toContainText('Starts a new conversation')
  })
})
