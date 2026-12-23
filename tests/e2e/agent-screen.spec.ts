import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentMenu, skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

/**
 * The `screen` tool in the real app: a stand-in Claude Code calls it as its
 * Ambio MCP server would, and its reply is the tool's answer word for word.
 */
test('an agent sees what is open and selected, opens things without taking the keyboard, and reads the terminal', async () => {
  test.setTimeout(150_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-screen-'))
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
    let asked = 0
    const send = async (call: Record<string, unknown>) => { await box.fill(`SCREEN ${JSON.stringify(call)}`); await box.press('Enter'); asked++ }
    const answer = async (): Promise<Record<string, any>> => {
      const replies = inbox.locator('.ambio-turn pre code')
      await expect(replies).toHaveCount(asked, { timeout: 40_000 })
      // The reply is drawn as it arrives.
      let read: Record<string, any> | undefined, drawn = ''
      await expect.poll(async () => { drawn = await replies.last().textContent() ?? ''; try { read = JSON.parse(drawn) } catch { return drawn } return 'whole' }).toBe('whole')
      return read!
    }
    const ask = async (call: Record<string, unknown>) => { await send(call); return answer() }

    // Lines selected in Code.
    const editor = window.locator('.source-preview-panel:not([hidden]) .cm-content')
    await expect(editor).toContainText('export function total')
    await editor.locator('.cm-line').nth(1).click()
    await window.keyboard.press('Home'); await window.keyboard.press('Shift+End')
    expect(await ask({ op: 'look' })).toMatchObject({ view: 'Code', open: 'src/cart.ts', line: 2, selected: { lines: '2-2', text: 'export function total() {' }, panels: ['Message agent'] })

    // A file opens at its line while the person types, and the typing stays theirs.
    await send({ op: 'open', kind: 'file', target: path.join(root, 'src', 'pay.ts'), line: 2, after: 2500 })
    await expect(box).toHaveValue('')
    await expect(inbox.locator('.ambio-turn')).toHaveCount(asked)
    await expect(box).toBeEnabled()
    await box.focus()
    await box.pressSequentially('still typing here', { delay: 150 })
    expect(await answer()).toMatchObject({ opened: 'src/pay.ts', line: 2 })
    await expect(box).toHaveValue('still typing here')
    await expect(editor).toContainText('pay = () => total()')
    await expect(editor).not.toContainText('typing')

    // Its own change, as a diff; a file it did not change has none.
    expect(await ask({ op: 'open', kind: 'changes', target: 'src/pay.ts', write: { path: 'src/pay.ts', text: "import { total } from './cart'\nexport const pay = () => total() + 1\n" } })).toMatchObject({ opened: 'the changes to src/pay.ts' })
    expect(await ask({ op: 'look' })).toMatchObject({ open: 'changes to src/pay.ts' })

    expect(await ask({ op: 'open', kind: 'changes' })).toMatchObject({ opened: 'the changes to src/pay.ts' })
    expect((await ask({ op: 'open', kind: 'changes', target: 'src/cart.ts' })).error).toContain('no change to src/cart.ts')

    // A system made on the map is found by name, shown and selected; so is a sheet.
    await window.evaluate(async http => {
      for (const [url, body] of [['/api/systems', { workspaceId: 'shop', name: 'Checkout', actor: { kind: 'human' } }], ['/api/sheets', { workspaceId: 'shop', name: 'Refund plan', actor: { kind: 'human' } }]] as const) {
        const made = await fetch(`http://127.0.0.1:${http}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        if (!made.ok) throw new Error(`${url}: ${made.status} ${await made.text()}`)
      }
    }, http)
    await expect.poll(async () => (await ask({ op: 'open', kind: 'system', target: 'checkout' })).opened, { timeout: 40_000 }).toBe('Checkout on the map')
    expect(await ask({ op: 'look' })).toMatchObject({ view: 'Map', selectedOnMap: [{ system: 'Checkout' }] })
    await window.screenshot({ path: 'test-results/screen-system.png' })
    expect(await ask({ op: 'open', kind: 'sheet', target: 'Refund plan' })).toMatchObject({ opened: 'the sheet Refund plan' })
    expect(await ask({ op: 'look' })).toMatchObject({ view: 'Map', map: { sheet: 'Refund plan' } })
    expect((await ask({ op: 'open', kind: 'system', target: 'Nowhere' })).error).toContain('no system named')

    // The terminal, once there is one.
    expect((await ask({ op: 'terminal' })).error).toContain('no terminal open')
    await window.getByRole('button', { name: 'Terminal', exact: true }).click()
    const terminal = window.getByRole('complementary', { name: 'Terminal', exact: true })
    await expect(terminal.getByRole('tab')).toHaveCount(1, { timeout: 15_000 })
    await terminal.locator('.ambio-terminal__screen:not([hidden]) textarea').focus()
    await window.keyboard.type('echo screen-tool-was-here')
    await window.keyboard.press('Enter')
    await expect.poll(async () => String((await ask({ op: 'terminal', lines: 20 })).text).split('screen-tool-was-here').length, { timeout: 40_000 }).toBeGreaterThan(2)
    await window.screenshot({ path: 'test-results/screen-terminal.png' })
  } catch (error) {
    await page?.screenshot({ path: 'test-results/screen-failure.png' }).catch(() => {})
    throw error
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  }
})
