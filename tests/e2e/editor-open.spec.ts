import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'

let app: ElectronApplication | undefined
let fixture: string
let env: NodeJS.ProcessEnv
const executablePath = process.env.AMBIO_TEST_PACKAGED_EXE
const appArgs = executablePath ? [] : ['.']

test.beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'ambio editor launch '))
  const profile = join(fixture, 'profile')
  const appData = join(profile, 'AppData', 'Roaming')
  const localData = join(profile, 'AppData', 'Local')
  for (const dir of [appData, localData]) mkdirSync(dir, { recursive: true })
  const { ELECTRON_RUN_AS_NODE: _electronRunAsNode, ...inherited } = process.env
  env = { ...inherited, HOME: profile, USERPROFILE: profile, APPDATA: appData, LOCALAPPDATA: localData,
    AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_OPEN_PATHS: '1' }
})

test.afterEach(async () => {
  await app?.close()
  app = undefined
  rmSync(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

async function launch(...paths: string[]) {
  app = await electron.launch({ executablePath, args: [...appArgs, ...paths], env })
  return app.firstWindow()
}

test('opens an unmapped folder in Files, places source in Unsorted, and keeps edits through mapping setup', async () => {
  const project = join(fixture, 'small project')
  mkdirSync(join(project, 'config'), { recursive: true })
  writeFileSync(join(project, 'index.ts'), 'export const answer = 42\n')
  const config = join(project, 'config', 'options.json')
  writeFileSync(config, '{ "mode": "casual" }\n')
  const page = await launch(project)
  const workspace = page.getByRole('group', { name: 'Workspace view' })
  const code = workspace.getByRole('button', { name: 'Code' })
  const map = workspace.getByRole('button', { name: 'Map' })
  await expect(code).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: 'config', exact: true }).click()
  await page.getByRole('button', { name: 'options.json', exact: true }).click()
  const editor = page.locator('.source-preview-panel:not([hidden]) .cm-content')
  await expect(editor).toContainText('casual')
  await editor.press('ControlOrMeta+a')
  await page.keyboard.insertText('{ "mode": "edited" }\n')

  await map.click()
  await expect(page.getByText('This project is unmapped')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Unsorted files' })).toContainText('1', { timeout: 20_000 })
  await page.getByRole('button', { name: 'Map Project', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Set up your project' })).toBeVisible()
  await page.getByRole('button', { name: /Index this project/ }).click()
  await expect(page.getByRole('heading', { name: 'Bring an agent into Ambio' })).toBeVisible()
  await page.getByRole('button', { name: /Canvas/ }).click()
  await code.click()
  await expect(editor).toContainText('edited')
  await editor.press('ControlOrMeta+s')
  await expect.poll(() => readFileSync(config, 'utf8')).toBe('{ "mode": "edited" }\n')

  await app!.close()
  app = undefined
  const reopened = await launch()
  await expect(reopened.getByRole('group', { name: 'Workspace view' }).getByRole('button', { name: 'Code' })).toHaveAttribute('aria-pressed', 'true')
  await expect(reopened.getByRole('tab', { name: 'options.json' })).toBeVisible()
})

test('opens exact standalone files on cold and warm launches and detects a conflicting save', async () => {
  const first = join(fixture, 'notes one.txt')
  const second = join(fixture, 'settings two.json')
  const warm = join(fixture, 'third file.ts')
  const picked = join(fixture, 'fourth file.yml')
  writeFileSync(first, 'first file\n')
  writeFileSync(second, '{ "second": true }\n')
  writeFileSync(warm, 'export const third = true\n')
  writeFileSync(picked, 'fourth: true\n')
  const page = await launch(first, second)
  const tabs = page.getByRole('tablist', { name: 'Open files', exact: true })
  await expect(tabs.getByRole('tab', { name: 'notes one.txt' })).toBeVisible()
  await expect(tabs.getByRole('tab', { name: 'settings two.json' })).toHaveAttribute('aria-selected', 'true')
  const executable = await app!.evaluate(() => process.execPath)
  const flags = process.platform === 'linux' ? ['--no-sandbox'] : []
  const secondary = spawn(executable, [...flags, ...appArgs, warm], { env, windowsHide: true, stdio: 'ignore' })
  try {
    await expect(tabs.getByRole('tab', { name: 'third file.ts' })).toHaveAttribute('aria-selected', 'true')
  } finally {
    if (secondary.exitCode === null) secondary.kill()
  }
  const editor = page.locator('.source-preview-panel:not([hidden]) .cm-content')
  await expect(editor).toContainText('export const third')
  await editor.press('ControlOrMeta+a')
  await page.keyboard.insertText('export const third = "my edit"\n')
  writeFileSync(warm, 'export const third = "disk edit"\n')
  await editor.press('ControlOrMeta+s')
  await expect(page.getByRole('alert').filter({ hasText: 'changed on disk while you were editing' })).toBeVisible()
  expect(readFileSync(warm, 'utf8')).toContain('disk edit')
  await page.getByRole('button', { name: 'Keep mine' }).click()
  await expect.poll(() => readFileSync(warm, 'utf8')).toContain('my edit')

  await app!.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, picked)
  await page.getByRole('button', { name: 'Open File…', exact: true }).click()
  await expect(tabs.getByRole('tab', { name: 'fourth file.yml' })).toHaveAttribute('aria-selected', 'true')
  await expect(editor).toContainText('fourth: true')
  await expect(page.getByText('This project is unmapped')).toHaveCount(0)
})
