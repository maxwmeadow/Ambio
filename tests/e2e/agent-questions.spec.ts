import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentMenu, skipAgentGuides } from './agentGuides'
import { openDrawer } from './drawers'
import { appWindow } from './appWindow'

/**
 * A question an agent pins and carries on from (`screen` op `ask`), in the
 * real app: a stand-in Claude Code asks, works on, and hears the answer in the
 * same turn, or after it.
 */
test('an agent pins a question on the map, carries on, and hears the answer in the same conversation', async () => {
  test.setTimeout(150_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-questions-'))
  const root = path.join(home, 'shop'), bin = path.join(home, 'bin')
  for (const dir of [path.join(root, 'src'), bin, path.join(home, '.ambio')]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'cart.ts'), 'export const cart = []\nexport function total() {\n  return 0\n}\n')
  fs.writeFileSync(path.join(root, 'src', 'pay.ts'), "import { total } from './cart'\nexport const pay = () => total()\n")
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root, windowsHide: true })
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'Start')
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'shop', name: 'Shop', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  const agent = fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-sessions-agent.cjs'), 'utf8')
  const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
  fs.mkdirSync(path.dirname(script), { recursive: true }); fs.writeFileSync(script, agent)
  if (process.platform !== 'win32') fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${agent}`, { mode: 0o755 })
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const gitDir = path.dirname(execFileSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0])
  const launchPath = process.platform === 'win32' ? [bin, gitDir, path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32')].join(path.delimiter) : [bin, gitDir, '/usr/bin', '/bin'].join(path.delimiter)
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', path.join(root, 'src', 'cart.ts'), ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, PATH: launchPath, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_OPEN_PATHS: '1', AMBIO_E2E_AGENTS: '1' },
  })
  let page: Page | undefined
  try {
    page = await appWindow(app)
    const window = page
    const http = (await window.evaluate(() => window.ambio.waitForArchdPorts()))!.api
    await skipAgentGuides(window)
    await window.setViewportSize({ width: 1500, height: 900 })
    await window.getByRole('button', { name: /^Message agent/ }).click()
    const inbox = window.getByRole('complementary', { name: 'Agent inbox' })
    await agentMenu(inbox).choose('claude-code')
    await agentMenu(inbox).close()
    const box = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
    const post = (url: string, body: unknown) => window.evaluate(async ({ http, url, body }) => {
      const made = await fetch(`http://127.0.0.1:${http}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (!made.ok) throw new Error(`${url}: ${made.status} ${await made.text()}`)
      return made.json()
    }, { http, url, body })
    const actor = { kind: 'human' }, workspaceId = 'shop'
    const checkout = await post('/api/systems', { workspaceId, name: 'Checkout', actor }), email = await post('/api/systems', { workspaceId, name: 'Email', actor })
    // A system anyone adds has a color of its own at once.
    expect([checkout.color, email.color]).toEqual(['#3b6ea5', '#3c7d76'])
    await post('/api/sheets', { workspaceId, name: 'Refund plan', actor })
    await window.getByRole('group', { name: 'Workspace view' }).getByRole('button', { name: 'Map' }).click()
    // The map places new systems itself first; that must not land on top of this.
    // One under the other: side by side, a question shrinks to its mark whenever the opening zoom leaves it no room.
    await expect(async () => {
      await post('/api/layout/batch', { workspaceId, layouts: [[email.id, 0, 300], [checkout.id, 0, 1000]].map(([nodeId, positionX, positionY]) => ({ workspaceId, nodeId, nodeType: 'system', parentNodeId: null, parentNodeType: null, containmentKind: '', positionX, positionY, width: 460, height: 300, scale: 1, interiorScale: 1 })) })
      await window.waitForTimeout(400)
      const [upper, lower] = await Promise.all([email.id, checkout.id].map(id => window.locator(`.react-flow__node[data-id="${id}"]`).boundingBox({ timeout: 2000 })))
      expect(lower!.y).toBeGreaterThan(upper!.y + upper!.height); expect(lower!.x).toBeCloseTo(upper!.x, 0)
    }).toPass({ timeout: 20_000 })
    await openDrawer(window, 'Sessions')
    await window.keyboard.press('ControlOrMeta+0')
    const ask = async (args: Record<string, unknown>) => { await box.fill(`ASK ${JSON.stringify({ meanwhile: 'Building it to keep them 30 days', ...args })}`); await box.press('Enter') }
    const shot = (name: string) => window.screenshot({ path: `test-results/question-${name}.png` })
    const system = window.locator(`.react-flow__node[data-id="${checkout.id}"]`)
    const tag = (text: string) => window.locator('.ambio-question-tag').filter({ hasText: text })
    const records = inbox.locator('.ambio-pinned-answer')

    // Mid-turn: asked on the map and in the conversation, without a card that says the agent is stopped.
    await ask({ question: 'How long should guest carts be kept?', target: 'checkout', stay: 60_000, options: [{ label: '30 days', description: 'As long as the cookie lasts' }, { label: '7 days' }] })
    const carts = tag('How long should guest carts be kept?')
    await expect(carts).toBeVisible({ timeout: 40_000 })
    await expect(inbox.getByText('I am carrying on.')).toBeVisible()
    await expect(inbox.getByRole('group', { name: 'Question on Checkout: How long should guest carts be kept?' })).toBeVisible()
    await expect(inbox.locator('.ambio-inbox__permission')).toHaveCount(0)
    await expect(window.locator('.ambio-session-row .ambio-question-mark')).toHaveCount(1)
    await expect(window.locator('.ambio-session-row__asking')).toHaveCount(0)
    await window.waitForTimeout(600)
    // It stands on its system's top edge and stays one size.
    const place = async () => { const [a, b] = await Promise.all([carts.boundingBox(), system.boundingBox()]); return { tag: a!, system: b! } }
    const at = await place()
    expect(at.tag.width).toBeCloseTo(260, 0)
    expect(at.tag.x).toBeGreaterThan(at.system.x); expect(at.tag.y).toBeLessThan(at.system.y + at.system.height * 0.2)
    await shot('asked')
    await carts.getByRole('button', { name: /asks/ }).click()
    await expect.poll(async () => (await place()).tag.height).toBeGreaterThan(180)
    await window.waitForTimeout(300)
    await shot('open')
    await window.keyboard.press('Escape')
    await expect.poll(async () => (await place()).tag.height).toBeCloseTo(50, 0)
    await carts.getByRole('button', { name: /asks/ }).click()
    await carts.getByRole('button', { name: '7 days' }).click()
    await expect(carts.getByRole('img', { name: 'Claude Code received it' })).toBeVisible()
    await window.waitForTimeout(500)
    // Pressing a choice low in the card must not leave the slip scrolled past its words.
    const [slip, words] = await Promise.all([carts.boundingBox(), carts.locator('.ambio-question-tag__answer strong').boundingBox()])
    expect(words!.y).toBeGreaterThanOrEqual(slip!.y); expect(words!.y + words!.height).toBeLessThanOrEqual(slip!.y + slip!.height)
    await shot('answered')
    // The conversation says what was answered, that the agent has it, and what it does with it; also once the work is folded.
    await expect(records).toHaveCount(1)
    await expect(records).toContainText('How long should guest carts be kept?'); await expect(records).toContainText('7 days')
    await expect(records.getByRole('img', { name: 'Claude Code received it' })).toBeVisible()
    await expect(inbox.getByText('Switching to 7 days.')).toBeVisible()
    await expect(inbox.getByText('All built.')).toBeVisible({ timeout: 20_000 })
    await expect(records).toHaveCount(1); await expect(records).toBeVisible()
    await expect(inbox.getByText('Switching to 7 days.').last()).toBeVisible()
    await expect(carts).toHaveCount(0, { timeout: 10_000 })
    await expect(window.locator('.ambio-session-row .ambio-question-mark')).toHaveCount(0)
    await window.waitForTimeout(500)
    await shot('record')

    // After the turn, in the person's own words, from the conversation: it starts the next turn.
    await ask({ question: 'Which address sends receipts?', target: 'Email' })
    await expect(inbox.getByText('All built.')).toHaveCount(2, { timeout: 40_000 })
    const receipts = inbox.getByRole('group', { name: /Which address sends receipts/ })
    await receipts.getByRole('textbox').fill('orders@ the shop')
    await receipts.getByRole('button', { name: 'Send' }).click()
    await expect(inbox.getByText('Heard afterwards: orders@ the shop.')).toBeVisible({ timeout: 40_000 })
    await expect(records).toHaveCount(2)
    await expect(inbox.getByText('ambio-answer')).toHaveCount(0)
    await window.waitForTimeout(500)
    await shot('after')

    // About a sheet: marked on its row, and shown on the map once it is open.
    await ask({ question: 'Refund to the card or as credit?', kind: 'sheet', target: 'Refund plan', options: ['Card', 'Credit'] })
    const refund = tag('Refund to the card or as credit?')
    await expect(inbox.getByRole('group', { name: /Refund to the card/ })).toBeVisible({ timeout: 40_000 })
    await expect(refund).toHaveCount(0)
    await expect(window.locator('[data-drawer="drawings"] .ambio-question-mark')).toHaveCount(1)
    await openDrawer(window, 'Drawings')
    await expect(window.locator('.ambio-sheet-rail__button--sheet .ambio-question-mark')).toHaveCount(1)
    await window.locator('.ambio-sheet-rail__button--sheet').filter({ hasText: 'Refund plan' }).click()
    await expect(refund).toBeVisible()
    await window.waitForTimeout(700)
    const [hung, depth] = await Promise.all([refund.boundingBox(), window.locator('.ambio-canvas-view').boundingBox()])
    expect(hung!.x + hung!.width).toBeLessThanOrEqual(depth!.x)
    await shot('sheet')
    await window.emulateMedia({ colorScheme: 'dark' }); await window.waitForTimeout(400)
    await shot('sheet-dark')
    await window.emulateMedia({ colorScheme: 'light' })
    await expect(inbox.getByText('All built.')).toHaveCount(3, { timeout: 40_000 })
    await inbox.getByRole('group', { name: /Refund to the card/ }).getByRole('button', { name: 'You decide' }).click()
    await expect(inbox.getByText('Heard afterwards: my choice.')).toBeVisible({ timeout: 40_000 })
    await expect(records.last()).toContainText('You decide')
  } catch (error) {
    await page?.screenshot({ path: 'test-results/question-failure.png' }).catch(() => {})
    throw error
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  }
})
