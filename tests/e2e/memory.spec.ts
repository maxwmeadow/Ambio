import { _electron as electron, expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentMenu, skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

/**
 * The Memory panel over the clients' own files: a note Claude Code saves
 * shows under its reply, opens in the panel, and can be edited, deleted and
 * undone, never over an edit made since. Stand-in clients; the agent's half
 * of archd is stood in for in main.
 */
test('what a client remembers can be read, edited and undone from Memory', async () => {
  test.setTimeout(120_000)
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-memory-ui-')))
  const root = path.join(home, 'project'), bin = path.join(home, 'bin')
  const memory = path.join(home, '.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'), 'memory')
  for (const dir of [root, bin, path.join(home, '.ambio'), memory, path.join(root, '.git')]) fs.mkdirSync(dir, { recursive: true })
  const block = '<!-- ambio:draw-first:v1 sha256=00 -->\nUse Ambio.\n<!-- /ambio:draw-first -->\n'
  fs.writeFileSync(path.join(root, 'AGENTS.md'), `# Rules\n\nRun the tests.\n\n${block}`)
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '@AGENTS.md\n')
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'Be brief.\n')
  fs.writeFileSync(path.join(memory, 'stash.md'), '---\nname: stash\nmetadata:\n  type: project\n---\n\nThe stash list belongs to the whole repository. Make a commit instead.\n')
  fs.writeFileSync(path.join(memory, 'MEMORY.md'), '- [Git stash is shared by every worktree](stash.md)\n')
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Memory fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  const install = (command: string, entry: string[], fixture: string) => {
    const source = fs.readFileSync(path.join(__dirname, 'fixtures', fixture), 'utf8')
    const script = path.join(bin, 'node_modules', ...entry)
    fs.mkdirSync(path.dirname(script), { recursive: true }); fs.writeFileSync(script, source)
    if (process.platform !== 'win32') fs.writeFileSync(path.join(bin, command), `#!${process.execPath}\n${source}`, { mode: 0o755 })
  }
  install('claude', ['@anthropic-ai', 'claude-code', 'cli.js'], 'claude-memory-agent.cjs')
  install('codex', ['@openai', 'codex', 'bin', 'codex.js'], 'codex-app-server.cjs')
  // The rest only have to be found: nothing here starts them.
  for (const name of ['copilot', 'grok', 'muse', 'cursor-agent', 'devin', 'agy']) fs.writeFileSync(path.join(bin, process.platform === 'win32' ? `${name}.exe` : name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const grok = path.join(home, '.grok', 'memory-v2')
  fs.mkdirSync(path.join(grok, 'global', 'topics'), { recursive: true }); fs.writeFileSync(path.join(grok, 'global', 'topics', 'style.md'), '# Tabs, never spaces\n\nIn every language.\n')
  fs.mkdirSync(path.join(root, '.agents', 'memory'), { recursive: true }); fs.writeFileSync(path.join(root, '.agents', 'memory', 'testing.md'), '# How to test\n\nRun make check.\n')
  fs.writeFileSync(path.join(root, '.agents', 'memory', 'MEMORY.md'), '- [How to test](testing.md)\n')
  const { ELECTRON_RUN_AS_NODE: _node, CLAUDE_CONFIG_DIR: _claude, CODEX_HOME: _codex, GROK_HOME: _grok, GROK_MEMORY: _grokMemory, ...env } = process.env
  const launchPath = process.platform === 'win32' ? [bin, path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32')].join(path.delimiter) : bin
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, PATH: launchPath, AMBIO_FIXTURE_MEMORY: memory, AMBIO_E2E: '1', AMBIO_E2E_AGENTS: '1', AMBIO_API_TOKEN: 'ambio-isolated-ui-memory-test-token-123456' },
  })
  try {
    await app.evaluate(() => {
      const runtime = globalThis as any
      runtime.deliveryOrders = {}; runtime.deliveryReplies = {}
      runtime.fetch = async (input: string, init?: RequestInit) => {
        const url = new URL(String(input))
        const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
        const sent = init?.body ? JSON.parse(String(init.body)) : {}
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
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url())
      let body: any = []
      if (url.pathname === '/api/canvas/send') {
        body = await app.evaluate((_, order) => {
          const runtime = globalThis as any
          runtime.deliveryOrders[order.id] = { ...order, status: 'queued', createdAt: Date.now() }
          return runtime.deliveryOrders[order.id]
        }, route.request().postDataJSON())
      }
      if (url.pathname === '/api/canvas/history') {
        const { orders, replies } = await app.evaluate(() => ({ orders: Object.values((globalThis as any).deliveryOrders) as any[], replies: (globalThis as any).deliveryReplies as Record<string, { body: string; createdAt: number }> }))
        const messages = orders.map(order => replies[order.id] ? { ...order, status: 'answered', reply: { agent: 'claude-code', ...replies[order.id] } } : order)
        body = { messages: messages.sort((a, b) => b.createdAt - a.createdAt), nextCursor: '', availableCount: messages.length }
      }
      if (url.pathname === '/api/agent/presence') body = { connected: false, connections: [] }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    const shot = async (name: string) => {
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme })
        await page.waitForTimeout(250)
        await page.screenshot({ path: `test-results/memory-${name}-${theme}.png` })
      }
      await page.emulateMedia({ colorScheme: 'light' })
    }
    const read = (name: string) => fs.readFileSync(path.join(memory, name), 'utf8')

    // Ambio asks for the sticky notes and saves the first layout before the
    // stand-in archd answers. Either can say so over the panel.
    await page.addLocatorHandler(page.getByRole('button', { name: /^Dismiss: (Your sticky notes|Could not save the map layout)/ }), close => close.click())
    // The panel, before anything has run.
    await page.getByRole('button', { name: 'Memory', exact: true }).click()
    const panel = page.getByRole('complementary', { name: 'Memory' })
    const closeMark = await panel.getByRole('button', { name: 'Close Memory' }).evaluate(button => {
      const text = document.createRange()
      text.selectNodeContents(button)
      const mark = text.getBoundingClientRect(), box = button.getBoundingClientRect()
      return { x: mark.x + mark.width / 2 - box.x - box.width / 2, y: mark.y + mark.height / 2 - box.y - box.height / 2 }
    })
    expect(Math.abs(closeMark.x), 'the close mark is in the middle of its box').toBeLessThan(1)
    expect(Math.abs(closeMark.y)).toBeLessThan(1)
    if (process.env.AMBIO_E2E_SHOTS) {
      await panel.getByRole('button', { name: 'Close Memory' }).hover()
      await page.screenshot({ path: path.join(process.env.AMBIO_E2E_SHOTS, 'memory-close.png') })
    }
    const claude = panel.getByRole('button', { name: /^Claude Code/ })
    await expect(claude).toContainText('1 note')
    await expect(panel.getByRole('button', { name: /^AGENTS\.md/ })).toContainText('This project')
    await expect(panel.getByRole('button', { name: /^~\/\.claude\/CLAUDE\.md/ })).toContainText('All your projects')
    // Codex's memory is on without being asked for, and has its own switch.
    const codex = panel.getByRole('button', { name: /^Codex/ })
    await expect(codex).toContainText('No notes')
    await codex.click()
    const remember = panel.getByRole('switch', { name: 'Remember across all your projects' })
    await expect(remember).toBeChecked()
    await remember.click()
    await expect(codex).toContainText('Off')
    await remember.click()
    await expect(codex).toContainText('No notes')
    await codex.click()

    // Every other client has its place: its own notes, or a link to where it keeps them.
    await expect(panel.getByRole('link', { name: /^GitHub Copilot/ })).toContainText('Kept by GitHub')
    await expect(panel.getByRole('link', { name: /^Devin/ })).toContainText('Kept by Devin')
    await expect(panel.getByRole('button', { name: /^Muse Code/ })).toContainText('1 note in the project')
    for (const name of ['Codex', 'Grok Build', 'Muse Code', 'Cursor', 'Devin', 'Antigravity']) await expect(panel.getByRole('button', { name: /^AGENTS\.md/ }).getByRole('img', { name, exact: true })).toBeVisible()
    const grokRow = panel.getByRole('button', { name: /^Grok Build/ })
    await expect(grokRow).toContainText('1 note')
    await grokRow.click()
    const between = panel.getByRole('switch', { name: 'Remember between conversations' })
    await expect(between).toBeChecked()
    await expect(panel.getByRole('button', { name: /^Tabs, never spaces/ })).toContainText('All projects, just now')
    await panel.getByRole('button', { name: 'New note' }).click()
    await panel.getByLabel('Title').fill('Ports are fixed')
    await panel.getByLabel('Note').fill('7743 and 7744.')
    await panel.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(panel.getByRole('heading', { name: 'Ports are fixed' })).toBeVisible()
    const [workspace] = fs.readdirSync(path.join(grok, 'workspaces'))
    expect(workspace).toMatch(/^project-[0-9a-f]{8}$/)
    expect(fs.readFileSync(path.join(grok, 'workspaces', workspace, 'topics', 'ports-are-fixed.md'), 'utf8')).toBe('# Ports are fixed\n\n7743 and 7744.\n')
    await panel.getByRole('button', { name: 'Back to Memory' }).click()
    await expect(grokRow).toContainText('2 notes')
    await shot('clients')
    await between.click()
    await expect(grokRow).toContainText('Off')
    await between.click()
    await expect(grokRow).toContainText('2 notes')
    await grokRow.click()

    // Edit a note: only its text changes in Claude Code's file.
    await claude.click()
    await shot('panel')
    // In a narrow window the button keeps its icon and the project's own place stays clear.
    await page.setViewportSize({ width: 1100, height: 700 })
    await shot('narrow')
    await page.setViewportSize({ width: 1440, height: 900 })
    await panel.getByRole('button', { name: /^Git stash is shared/ }).click()
    await expect(panel).toContainText('Make a commit instead.')
    await shot('note')
    await panel.getByRole('button', { name: 'Edit' }).click()
    await panel.getByLabel('Note').fill('Make a commit instead of a stash.')
    // Something else saves it meanwhile: both versions show, and neither is lost.
    const before = read('stash.md')
    fs.writeFileSync(path.join(memory, 'stash.md'), before.replace('a commit', 'a WIP commit'))
    await panel.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(panel.getByRole('alert')).toContainText('Changed while you were editing')
    await expect(panel.getByRole('alert').locator('mark')).toHaveText('WIP')
    await expect(panel.getByLabel('Your version')).toHaveValue('Make a commit instead of a stash.')
    await shot('conflict')
    await panel.getByRole('button', { name: 'Save mine' }).click()
    await expect(panel.getByRole('button', { name: 'Edit' })).toBeVisible()
    expect(read('stash.md')).toBe('---\nname: stash\nmetadata:\n  type: project\n---\n\nMake a commit instead of a stash.\n')
    await panel.getByRole('button', { name: 'Back to Memory' }).click()

    // A new note joins Claude Code's index; deleting it can be undone.
    await panel.getByRole('button', { name: 'New note' }).click()
    await panel.getByLabel('Title').fill('Ship on Friday')
    await panel.getByLabel('Note').fill('Never before noon.')
    await shot('new')
    await panel.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(panel.getByRole('heading', { name: 'Ship on Friday' })).toBeVisible()
    expect(read('MEMORY.md')).toContain('- [Ship on Friday](ship-on-friday.md)')
    await panel.getByRole('button', { name: 'Delete' }).click()
    await expect(claude).toContainText('1 note')
    expect(fs.existsSync(path.join(memory, 'ship-on-friday.md'))).toBe(false)
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(claude).toContainText('2 notes')

    // The agent saves a note: a row under its reply opens it, and Undo takes it back.
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
    const destination = agentMenu(inbox)
    await destination.choose('claude-code')
    await destination.close()
    const box = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
    await box.fill('Next time, show me a screenshot first.'); await box.press('Enter')
    const saved = inbox.getByRole('list', { name: 'Saved to memory' })
    await expect(saved).toContainText('Saved for Claude Code only', { timeout: 30_000 })
    await expect(panel.getByRole('button', { name: /^AGENTS\.md/ })).toContainText('Read in this conversation')
    await saved.getByRole('button', { name: 'Show a screenshot before calling a fix done', exact: true }).click()
    await expect(panel).toContainText('Take a screenshot before saying')
    await shot('chat')
    await saved.getByRole('button', { name: /^Undo/ }).click()
    await expect(saved).toContainText('Undone')
    expect(fs.existsSync(path.join(memory, 'screenshots.md'))).toBe(false)
    expect(read('MEMORY.md')).not.toContain('screenshots.md')
    await inbox.getByRole('button', { name: /^Close/ }).first().click()

    // An instruction file opens in the editor, where the part Ambio wrote cannot be changed.
    await panel.getByRole('button', { name: /^AGENTS\.md/ }).click()
    const editor = page.locator('.source-preview-panel:not([hidden]) .cm-content')
    await expect(editor).toContainText('Use Ambio.')
    await editor.getByText('Use Ambio.').click()
    await page.keyboard.type('x')
    await editor.getByText('Run the tests.').click()
    await page.keyboard.press('End'); await page.keyboard.type(' Twice.')
    await shot('editor')
    await page.keyboard.press('ControlOrMeta+s')
    await expect.poll(() => fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8')).toBe(`# Rules\n\nRun the tests. Twice.\n\n${block}`)
    // A file outside the project opens from the list too.
    await page.locator('.review-changes--code').getByRole('button', { name: /^~\/\.claude\/CLAUDE\.md/ }).click()
    await expect(editor).toContainText('Be brief.')
  } finally { await app.close() }
})
