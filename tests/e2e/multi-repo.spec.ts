import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { appWindow } from './appWindow'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()

function repository(root: string, name: string) {
  const cwd = join(root, name)
  mkdirSync(cwd, { recursive: true })
  git(cwd, 'init', '-q', '-b', 'main')
  git(cwd, 'config', 'user.name', 'Ambio Test')
  git(cwd, 'config', 'user.email', 'ambio-test@example.com')
  git(cwd, 'config', 'commit.gpgsign', 'false')
  const file = join(cwd, 'shared.ts')
  // Distinct histories even when Git timestamps both commits in the same second.
  writeFileSync(file, `export const version = '${name}-v1'\n`)
  git(cwd, 'add', 'shared.ts')
  git(cwd, 'commit', '-qm', 'base')
  git(cwd, 'branch', 'feature')
  writeFileSync(file, `export const service = '${name}'\n`)
  return cwd
}

test('a real project keeps identically named Git changes separate across repositories', async () => {
  await exerciseProject(false)
})

test('Commit all refuses a changed file list even when the count stays the same', async () => {
  await exerciseProject(true)
})

test('Source Control requires a decision before reconnecting a replacement clone', async () => {
  await exerciseProject(false, true)
})

async function exerciseProject(replaceBeforeCommit: boolean, replaceCheckout = false) {
  test.setTimeout(100_000)
  const fixture = mkdtempSync(join(tmpdir(), 'ambio-repos-'))
  const home = join(fixture, 'profile')
  const root = join(fixture, 'Storefront')
  const web = repository(root, 'web')
  const api = repository(root, 'services/api')
  const roaming = join(home, 'AppData', 'Roaming')
  const local = join(home, 'AppData', 'Local')
  for (const dir of [roaming, local]) mkdirSync(dir, { recursive: true })
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, AMBIO_ACTIVE_PROJECT: _active, ...env } = process.env
  const launch = (path: string) => electron.launch({
    // HOME does not move Electron's profile on macOS: give this run its own.
    args: [`--user-data-dir=${join(home, 'profile')}`, '.', path],
    env: { ...env, HOME: home, USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: local, XDG_CONFIG_HOME: join(home, '.config'),
      AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_OPEN_PATHS: '1' },
  })
  let app = await launch(root)
  try {
    let page = await appWindow(app)
    await page.setViewportSize({ width: 1400, height: 900 })
    async function capture(name: string) {
      if (!process.env.AMBIO_E2E_SHOTS) return
      await page.mouse.move(700, 810)
      await page.waitForTimeout(450)
      await page.screenshot({ path: join(process.env.AMBIO_E2E_SHOTS, name + '.png') })
    }
    await expect(page.getByRole('heading', { name: 'Set up your project' })).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('2 source files will be read', { exact: true })).toBeVisible()
    await capture('setup')
    await page.getByLabel('Expand services', { exact: true }).click()
    await expect(page.getByLabel('Include api', { exact: true })).toBeVisible()
    await capture('expanded')
    // Like editor-open.spec, enter the registered project through a file.
    await app.close()
    app = await launch(join(web, 'shared.ts'))
    page = await appWindow(app)
    await page.setViewportSize({ width: 1400, height: 900 })
    await page.getByRole('group', { name: 'Workspace view' }).getByRole('button', { name: 'Map' }).click()
    const chip = page.locator('.ambio-branch-chip')
    await expect(chip).toContainText('2 repos', { timeout: 20_000 })
    await capture('canvas')
    await page.locator('.ambio-project-button').click()
    await capture('switcher')
    await page.keyboard.press('Escape')
    await chip.click()
    const panel = page.getByRole('dialog', { name: 'Branches and worktrees' })
    const pick = (name: string) => panel.getByRole('button', { name, exact: true }).click({ timeout: 8_000 })
    await expect(panel.getByRole('button', { name: 'web', exact: true })).toBeVisible()
    if (replaceCheckout) {
      await app.close()
      const saved = join(fixture, 'original')
      renameSync(web, saved)
      git(root, 'clone', '-q', saved, web)
      app = await launch(join(web, 'shared.ts'))
      page = await appWindow(app)
      await page.getByRole('group', { name: 'Workspace view' }).getByRole('button', { name: 'Map' }).click()
      const warning = page.locator('.ambio-branch-chip')
      await expect(warning).toContainText('Review checkout', { timeout: 20_000 })
      await warning.click()
      const review = page.getByRole('dialog', { name: 'Branches and worktrees' })
      await expect(review.getByText('Different checkout')).toBeVisible()
      await expect(review.getByLabel('Commit message')).toHaveCount(0)
      await review.getByRole('button', { name: 'Review web…' }).click()
      await review.getByRole('button', { name: 'Cancel' }).click()
      await review.getByRole('button', { name: 'Review web…' }).click()
      const reconnected = page.waitForResponse(response => new URL(response.url()).pathname === '/api/checkouts/reconnect' && response.request().method() === 'POST')
      await review.getByRole('button', { name: 'Reconnect map' }).click()
      expect((await reconnected).status()).toBe(200)
      await expect(warning).toContainText('2 repos')
      await expect(review.getByRole('button', { name: 'web', exact: true })).toBeVisible()
      expect(git(web, 'status', '--short')).toBe('')
      return
    }
    await capture('repositories')
    await pick('web')
    const file = panel.getByLabel('shared.ts, Modified', { exact: true })
    await expect(file).toBeVisible()
    await panel.getByLabel('Commit message').fill('Update storefront')
    await capture('web')
    if (process.env.AMBIO_E2E_SHOTS) {
      await panel.screenshot({ path: join(process.env.AMBIO_E2E_SHOTS, 'source-control.png') })
    }
    if (replaceBeforeCommit) {
      // An agent replaces the only change between review and click. Even
      // a fast refresh cannot close the race at the write boundary.
      const before = git(web, 'rev-parse', 'HEAD')
      git(web, 'restore', '--', 'shared.ts')
      writeFileSync(join(web, 'replacement.ts'), 'export const different = true\n')
      expect(git(web, 'status', '--short')).toBe('?? replacement.ts')
      const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/checkouts/commit' && r.request().method() === 'POST')
      await pick('Commit 1 file to web / main')
      const status = (await response).status()
      const actual = git(web, 'show', '--name-only', '--format=%s', 'HEAD')
      expect(git(web, 'rev-parse', 'HEAD'), `Ambio showed shared.ts. Git reported ${actual}`).toBe(before)
      expect(status).toBe(409)
      await expect(panel.getByLabel('Commit message')).toHaveValue('Update storefront')
      await expect(panel.getByText('replacement.ts', { exact: true })).toBeVisible()
      await expect(panel.getByRole('button', { name: 'I reviewed the changes' })).toBeVisible()
      expect(git(web, 'status', '--short')).toBe('?? replacement.ts')
      return
    }
    await pick('Stage all')
    await expect.poll(() => git(web, 'diff', '--cached', '--name-only')).toBe('shared.ts')
    expect(git(api, 'diff', '--cached', '--name-only')).toBe('')
    for (const name of ['Review this branch', 'Reveal folder', 'Open in editor', 'Switch branch…']) {
      await expect(panel.getByRole('button', { name, exact: true })).toBeVisible()
    }
    await pick('services/api')
    await expect(panel.getByLabel('Commit message')).toHaveValue('')
    await expect(file).toBeEnabled()
    await capture('api')
    await file.click()
    await expect(page.locator('.source-preview-panel:not([hidden]) .cm-content')).toContainText('services/api')
    await capture('code')
    const explorer = page.getByRole('complementary', { name: 'Editor explorer' })
    const files = explorer.getByRole('region', { name: 'Files' })
    for (const dir of ['services', 'api', 'web']) await files.getByText(dir, { exact: true }).click()
    await expect(files.getByText('shared.ts', { exact: true })).toHaveCount(2)
    await capture('files')
    await page.getByRole('group', { name: 'Left sidebar' }).getByRole('button', { name: /^Systems/ }).click()
    await capture('systems')
    await chip.click()
    await pick('web')
    await expect(panel.getByLabel('Commit message')).toHaveValue('Update storefront')
    await capture('staged')
    await pick('Commit 1 staged file to web / main')
    await expect.poll(() => git(web, 'log', '-1', '--format=%s')).toBe('Update storefront')
    expect(git(api, 'log', '-1', '--format=%s')).toBe('base')
    expect(git(api, 'diff', '--name-only')).toBe('shared.ts')
    await pick('Switch branch…')
    await capture('branches')
    await panel.getByRole('button', { name: /feature/ }).click()
    await expect.poll(() => git(web, 'branch', '--show-current')).toBe('feature')
    await expect(panel.getByRole('button', { name: 'Switch branch…' })).toHaveText('feature')
    expect(git(api, 'branch', '--show-current')).toBe('main')
    expect(git(api, 'diff', '--name-only')).toBe('shared.ts')
    await capture('switched')
  } finally {
    await app.close()
    rmSync(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}
