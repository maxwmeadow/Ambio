import { _electron as electron, expect, test } from '@playwright/test'
import { createHmac, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CARD_ANSWERS, sessionMessage, sessionNews } from '../../src/shared/agentSessions'
import type { ConversationSummary } from '../../src/shared/remote/changes'
import { pairWithHost, RemoteClient } from '../../src/shared/remote/client/remoteClient'
import type { ConversationState } from '../../src/shared/remote/projection'
import { parsePairingUrl } from '../../src/shared/remote/protocol'
import { agentMenu, setAgentAccess, skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

/** Two projects, Shop open, and a stand-in Claude Code that plays every agent; archd is the real one. */
async function launchShop(extra: Record<string, string> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-sessions-ui-'))
  const root = path.join(home, 'shop'), site = path.join(home, 'site'), bin = path.join(home, 'bin')
  for (const dir of [root, site, bin, path.join(home, '.ambio')]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(root, 'index.ts'), 'export const shop = 1\n')
  fs.writeFileSync(path.join(site, 'page.ts'), 'export const page = 1\n')
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([
    { id: 'shop', name: 'Shop', rootPath: root, ignoredPaths: [], createdAt: 2 }, { id: 'site', name: 'Site', rootPath: site, ignoredPaths: [], createdAt: 1, sourceBoundariesReviewedAt: 1, agentSetupCompletedAt: 1, workbenchOpenedAt: 1 },
  ]))
  const agent = fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-sessions-agent.cjs'), 'utf8')
  const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
  fs.mkdirSync(path.dirname(script), { recursive: true }); fs.writeFileSync(script, agent)
  if (process.platform !== 'win32') fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${agent}`, { mode: 0o755 })
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const launchPath = process.platform === 'win32' ? [bin, path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32')].join(path.delimiter) : [bin, '/usr/bin', '/bin'].join(path.delimiter)
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', path.join(root, 'index.ts'), ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, PATH: launchPath, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_OPEN_PATHS: '1', AMBIO_E2E_AGENTS: '1', ...extra },
  })
  return { app, home }
}

/**
 * An agent starts a session of the person's own: at Ask me the person allows
 * it on a card, it nests under the one that started it, and its answer wakes
 * that one. Another project's sessions are read only when the person allows
 * it.
 */
test('an agent starts a session the person allows, which nests under it and answers back', async () => {
  test.setTimeout(150_000)
  const { app, home } = await launchShop()
  try {
    const page = await appWindow(app)
    await page.evaluate(() => window.ambio.waitForArchdPorts())
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1280, height: 900 })
    // Opened by one of its files, a project with no map yet starts in Code.
    await page.getByRole('group', { name: 'Workspace view' }).getByRole('button', { name: 'Map' }).click()
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
    await agentMenu(inbox).choose('claude-code')
    await setAgentAccess(inbox, 'Claude Code CLI', 'Ask me')
    await agentMenu(inbox).close()
    const box = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
    await box.fill('Build the widget and split the tests off.')
    await box.press('Enter')

    const card = inbox.getByRole('group', { name: /^Permission request: / })
    await expect(card).toContainText('Write the tests', { timeout: 40_000 })
    await expect(card).not.toContainText('full access')
    await page.screenshot({ path: 'test-results/session-card.png' })
    await card.getByRole('button', { name: 'Allow', exact: true }).click()
    await expect(card).toHaveCount(0)

    if (!(await page.getByRole('navigation', { name: 'Sessions in this project' }).isVisible())) await page.getByRole('button', { name: /^Sessions/ }).first().click()
    const list = page.getByRole('navigation', { name: 'Sessions in this project' })
    const child = list.locator('li li').getByRole('button', { name: /^Write the tests\./ })
    await expect(child).toBeVisible({ timeout: 20_000 })
    await child.click()
    const parent = inbox.getByRole('button', { name: /^Started by Build the widget/ })
    await expect(parent).toBeVisible()
    // The message is shown as the one who sent it wrote it, under its name.
    const letter = inbox.getByRole('region', { name: /^Message from Build the widget/ })
    await expect(letter).toContainText('Write the tests for the widget.')
    await expect(letter).not.toContainText('ambio-session')
    await expect(letter.getByRole('button', { name: /^From\s*Build the widget/ })).toBeVisible()
    await expect(inbox.locator('.ambio-inbox__user')).toHaveCount(0)
    // It runs, and may do no more than the session that started it.
    await expect(inbox.locator('.ambio-turn')).toBeVisible({ timeout: 2500 })
    expect(await page.evaluate(async () => (await window.ambio.listDeliveryRuns('shop')).map(run => run.access))).toEqual(['confirm', 'confirm'])
    await page.screenshot({ path: 'test-results/session-child.png' })
    await expect(inbox.getByText('Tests written.')).toBeVisible({ timeout: 30_000 })

    await parent.click()
    await expect(parent).toHaveCount(0)
    await expect(inbox.getByText('The tests are in.')).toBeVisible({ timeout: 30_000 })
    const update = inbox.locator('.ambio-session-news').getByRole('button', { name: /^Update from\s*Write the tests.*its turn ended/ })
    await expect(update).toBeVisible()
    await expect(inbox.getByText('News from other sessions.')).toHaveCount(0)
    await page.screenshot({ path: 'test-results/session-parent.png' })
    // One that reaches a working agent sits in its work under the sender's name, folded when it is long.
    const childId = (await list.locator('li li [data-session]').getAttribute('data-session'))!
    const run = (await page.evaluate(() => window.ambio.listDeliveryRuns('shop'))).find(item => !item.sessionId || item.threadId !== childId)!
    const sent = sessionMessage({ id: childId, title: 'Write the tests' }, 'Max asked me to cover the **checkout** next. Please leave these files alone:\n\n- `shop/checkout.ts`\n- `shop/cart.ts`\n- `shop/orders.ts`\n- `shop/payments.ts`\n\nI will write again when the tests pass.\n\nNo edits are needed from you.', true)
    fs.appendFileSync(path.join(home, '.ambio', 'delivery', `${run.key}.events.jsonl`), `${JSON.stringify({ at: Date.now(), kind: 'sent', text: sent })}\n`)
    // The person's own late answer to a card is theirs, and opens the session it is about.
    const allowed = sessionNews([{ id: childId, title: 'Message the session Write the tests', words: CARD_ANSWERS.allowed }])
    fs.appendFileSync(path.join(home, '.ambio', 'delivery', `${run.key}.events.jsonl`), `${JSON.stringify({ at: Date.now(), kind: 'sent', text: allowed })}\n`)
    await update.click()
    await expect(parent).toBeVisible()
    await page.reload()
    await page.evaluate(() => window.ambio.waitForArchdPorts())
    if (!(await list.isVisible())) await page.getByRole('button', { name: /^Sessions/ }).first().click()
    await list.getByRole('button', { name: /^Build the widget/ }).first().click()
    const midTurn = inbox.getByRole('region', { name: 'Message from Write the tests' })
    if (!(await midTurn.isVisible())) await inbox.locator('.ambio-turn__fold > summary').first().click()
    await expect(midTurn).toContainText('Max asked me to cover the checkout next.')
    await expect(midTurn).not.toContainText('ambio-session')
    const allowedLine = inbox.locator('.ambio-session-news').getByRole('button', { name: /^You allowed:\s*Message the session Write the tests$/ })
    await expect(allowedLine).toBeVisible()
    await page.screenshot({ path: 'test-results/session-letter.png' })
    await allowedLine.click()
    await expect(parent).toBeVisible()
    await parent.click()
    if (!(await midTurn.isVisible())) await inbox.locator('.ambio-turn__fold > summary').first().click()
    await midTurn.getByRole('button', { name: 'Show all' }).click()
    await expect(midTurn.getByRole('button', { name: 'Show less' })).toBeVisible()
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: 'test-results/session-letter-open.png' })
    await page.emulateMedia({ colorScheme: null })
    await midTurn.getByRole('button', { name: /^From\s*Write the tests/ }).click()
    await expect(parent).toBeVisible()
    await parent.click()

    // Another project is the person's to open, and a no is a no.
    await box.fill('Look in Site for me.')
    await box.press('Enter')
    await expect(card).toContainText('Read your sessions in Site', { timeout: 30_000 })
    await card.getByRole('button', { name: /Don.t allow/ }).click()
    await expect(inbox.getByText(/^No: .*said no/).first()).toBeVisible({ timeout: 30_000 })
  } catch (error) {
    if (app.windows()[0]) await app.windows()[0].screenshot({ path: 'test-results/session-failure.png' }).catch(() => {})
    throw error
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  }
})

/**
 * The same from a phone, which is where the person is when an agent has
 * stopped to wait: the card is answered after the turn that raised it ended,
 * within the phone's own limits. Loopback stands in for Tailscale.
 */
test('a phone answers a session card after the turn ended, and follows the session it allowed', async () => {
  test.setTimeout(150_000)
  const { app, home } = await launchShop({ AMBIO_E2E_REMOTE_LOOPBACK: '1' })
  let phone: RemoteClient | undefined
  try {
    const page = await appWindow(app)
    await page.evaluate(() => window.ambio.waitForArchdPorts())
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Devices', exact: true }).click()
    await settings.getByText('Other ways to connect').click()
    await settings.getByRole('button', { name: 'Use Tailscale only' }).click()
    await expect(settings).toContainText(/On, at 127\.0\.0\.1:\d+ on Tailscale\./)
    // One project, and agents that only read without asking.
    const { url } = await page.evaluate(() => window.ambio.remote.pair(['shop'], 'read-only'))
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const platform = {
      WebSocket: globalThis.WebSocket as never,
      devicePublicKey: publicKey.export({ format: 'jwk' }).x as string,
      sign: async (message: string) => sign(null, Buffer.from(message), privateKey).toString('base64url'),
      verify: async (key: string, message: string, signature: string) => verify(null, Buffer.from(message), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(signature, 'base64url')),
      hmacSha256: async (key: string, message: string) => createHmac('sha256', key).update(message).digest('base64url'),
      newId: () => randomUUID(),
    }
    phone = new RemoteClient(platform, await pairWithHost(platform, parsePairingUrl(url)!, 'Test iPhone'))
    phone.connect()
    await expect.poll(() => phone!.connection.kind).toBe('online')
    let feed: ConversationSummary[] = [], chat: ConversationState | undefined
    phone.followFeed(view => { feed = view.conversations })
    const { conversationId } = await phone.request<{ conversationId: string }>('send', { workspaceId: 'shop', client: 'claude-code', access: 'confirm', text: 'Split the tests off while I am out.' })
    phone.followConversation('shop', conversationId, view => { chat = view.state })
    const row = () => feed.find(item => item.id === conversationId)
    const decide = (allow: boolean) => phone!.request('decide', { conversationId, attentionId: chat!.attention[0].id, allow, requestHash: chat!.attention[0].requestHash })

    // The turn is over, and the card is still there for the phone.
    await expect.poll(() => row()?.status === 'idle' && row()?.waiting, { timeout: 40_000 }).toBe(1)
    await expect.poll(() => chat?.attention.map(item => item.title)).toEqual(['Start a session: Write the tests'])
    await decide(true)

    // The new session comes to the phone under the one that started it, which hears its answer.
    await expect.poll(() => feed.find(item => item.parentId === conversationId)?.title, { timeout: 30_000 }).toBe('Write the tests')
    await expect.poll(() => JSON.stringify(chat?.turns), { timeout: 40_000 }).toContain('The tests are in.')
    expect(row()?.waiting ?? 0).toBe(0)

    // A project this phone does not have is not its to open, even through an agent.
    await phone.request('send', { workspaceId: 'shop', conversationId, client: 'claude-code', access: 'confirm', text: 'Look in Site for me.' })
    await expect.poll(() => chat?.attention.map(item => item.title), { timeout: 30_000 }).toEqual(['Read your sessions in Site'])
    await expect(decide(true)).rejects.toThrow(/may not use/)
  } finally {
    phone?.close()
    await app.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  }
})

/**
 * Agents work on in a project that is not open. One that needs the person or
 * finishes says so in the project that is, marks its project in the switcher,
 * and opens there.
 */
test('an agent in another project that needs you or finishes says so, and opens there', async () => {
  test.setTimeout(150_000)
  const { app, home } = await launchShop()
  try {
    const page = await appWindow(app)
    await page.evaluate(() => window.ambio.waitForArchdPorts())
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.getByRole('group', { name: 'Workspace view' }).getByRole('button', { name: 'Map' }).click()
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
    await agentMenu(inbox).choose('claude-code')
    await setAgentAccess(inbox, 'Claude Code CLI', 'Ask me')
    await agentMenu(inbox).close()
    await inbox.getByRole('textbox', { name: 'Instruction for your agent' }).fill('Restyle the cart.\nASK {"question":"Which colour should the cart be?","options":["Red","Blue"],"stay":18000}')
    await inbox.getByRole('textbox', { name: 'Instruction for your agent' }).press('Enter')
    await expect(inbox.getByText(/pinned a question/).first()).toBeVisible({ timeout: 40_000 })

    // Off to the other project while it works.
    const switcher = page.getByRole('button', { name: /^Switch project/ })
    const goTo = async (name: string) => {
      await switcher.click()
      await page.getByRole('dialog', { name: 'Switch project' }).getByRole('button', { name: new RegExp(name) }).click()
    }
    await goTo('Site')
    await expect(switcher).toHaveAccessibleName(/^Switch project, Site/, { timeout: 30_000 })
    await expect(page.getByText('Claude Code asks: Which colour should the cart be?')).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(400)
    await page.screenshot({ path: 'test-results/project-news-needs-you.png' })
    await page.getByRole('button', { name: 'Later', exact: true }).click()
    await expect(page.getByText('Claude Code asks: Which colour should the cart be?')).toHaveCount(0)

    await expect(page.getByText('Claude Code finished.')).toBeVisible({ timeout: 40_000 })
    await expect(page.getByText('Shop: Restyle the cart.')).toBeVisible()
    await page.waitForTimeout(400)
    await page.screenshot({ path: 'test-results/project-news-finished.png' })
    await switcher.click()
    await expect(page.getByRole('dialog', { name: 'Switch project' }).getByRole('button', { name: /Shop/ })).toContainText('1 finished')
    // One line for a project, and nothing around it.
    expect((await page.getByRole('dialog', { name: 'Switch project' }).boundingBox())!.height).toBeLessThan(36)
    await page.waitForTimeout(400)
    await page.screenshot({ path: 'test-results/project-news-switcher.png' })
    await page.keyboard.press('Escape')

    // Opening it goes to that project, at that conversation, and there is nothing left to tell.
    await page.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(switcher).toHaveAccessibleName('Switch project, Shop', { timeout: 30_000 })
    await expect(inbox.getByText('All built.').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('Claude Code finished.')).toHaveCount(0)
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  }
})
