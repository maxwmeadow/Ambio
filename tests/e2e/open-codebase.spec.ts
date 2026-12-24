import { _electron as electron, expect, test, type ElectronApplication, type Locator } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appWindow } from './appWindow'

async function expectCentered(dialog: Locator) {
  await expect(dialog).toBeVisible()
  const { x, y } = await dialog.evaluate(async element => {
    // Dialogs rise into place, so measure where this one comes to rest.
    await Promise.all(element.getAnimations().map(animation => animation.finished))
    const { left, top, width, height } = element.getBoundingClientRect()
    return { x: left + width / 2 - window.innerWidth / 2, y: top + height / 2 - window.innerHeight / 2 }
  })
  expect(Math.abs(x), 'horizontal distance from the viewport center').toBeLessThanOrEqual(1)
  expect(Math.abs(y), 'vertical distance from the viewport center').toBeLessThanOrEqual(1)
}

test('opens a folder and clones a remote from Open Codebase', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ambio-open-codebase-'))
  const source = join(home, 'source')
  const parent = join(home, 'cloned projects')
  const appData = join(home, 'AppData', 'Roaming')
  const localData = join(home, 'AppData', 'Local')
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  const gitEnv = { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'gitconfig') }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: source, env: gitEnv, stdio: 'pipe' })
  let releaseClone = () => {}
  const allowClone = new Promise<void>(resolve => { releaseClone = resolve })
  let finishDownload = () => {}
  const allowDownload = new Promise<void>(resolve => { finishDownload = resolve })
  let objectsServed = 0
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    if (path === '/checkout.git/info/refs') await allowClone
    const file = /^\/checkout\.git\/(info\/refs|HEAD|objects\/[a-z0-9/]+)$/.exec(path)?.[1]
    const data = file && await readFile(join(source, '.git', file)).catch(() => null)
    // Hold a later loose object so Git is still downloading after receiving one.
    if (data && file && /^objects\/[a-f0-9]{2}\//.test(file) && ++objectsServed > 1) await allowDownload
    if (!data) response.writeHead(404)
    response.end(data || undefined)
  })
  let app: ElectronApplication | undefined
  try {
    for (const dir of [source, parent, appData, localData]) mkdirSync(dir, { recursive: true })
    const contents = 'export const fixture = true\n'
    writeFileSync(join(source, 'main.ts'), contents)
    git('init')
    git('add', 'main.ts')
    git('-c', 'user.name=Ambio Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Fixture')
    git('update-server-info')
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const remote = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    app = await electron.launch({ args: ['.'], env: { ...gitEnv, HOME: home, USERPROFILE: home,
      APPDATA: appData, LOCALAPPDATA: localData, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1' } })
    const page = await appWindow(app)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.route(/\/api\/workspace$/, route => route.fulfill({ json: { ok: true } }))
    await page.route(/\/api\/workspace-scope\//, route => route.fulfill({ json: { indexed: false } }))
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async (_window, options?: Electron.OpenDialogOptions) => ({
        canceled: false,
        filePaths: [options?.title === 'Open Project' ? paths.source : paths.parent],
      })
    }, { source, parent })

    const openCodebase = page.getByRole('button', { name: 'Open Codebase' })
    const choices = page.getByRole('dialog', { name: 'Open Codebase' })
    const folder = choices.getByRole('button', { name: 'Open Folder…' })
    // Opening from home goes through mapping, starting with the project's scope.
    const projectName = page.getByRole('textbox', { name: 'Project name' })
    await openCodebase.click()
    await expectCentered(choices)
    await expect(folder).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(choices).toBeHidden()
    await expect(openCodebase).toBeFocused()
    await openCodebase.click()
    await folder.click()
    await expect(projectName).toHaveValue('source')

    await page.reload()
    await openCodebase.click()
    await choices.getByRole('button', { name: 'Clone from Git' }).click()
    const clone = page.getByRole('dialog', { name: 'Clone from Git' })
    const url = clone.getByRole('textbox', { name: 'Git clone URL' })
    const submit = clone.getByRole('button', { name: 'Clone & Open' })
    const progress = clone.getByRole('progressbar', { name: 'Git clone progress' })
    await expectCentered(clone)
    await expect(url).toBeFocused()
    await expect(submit).toBeDisabled()
    await url.fill(`${remote}/missing/checkout.git`)
    await clone.getByRole('button', { name: 'Choose Parent Folder…' }).click()
    const destination = join(parent, 'checkout')
    await expect(clone.getByText(destination, { exact: true })).toBeVisible()
    await submit.click()
    await expect(clone.getByRole('alert')).toContainText('Git could not find the repository')
    await expect(progress).toBeHidden()
    expect(existsSync(destination)).toBe(false)

    await url.fill(`${remote}/checkout.git`)
    await submit.click()
    await expect(clone.getByRole('status')).toHaveText('Contacting repository…')
    await expect(progress).toBeVisible()
    await expect(progress).toHaveCSS('animation-name', 'ambio-clone-progress')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(progress).toHaveCSS('animation-name', 'none')
    await expect(submit).toBeDisabled()
    releaseClone()
    await expect(clone.getByRole('status')).toHaveText('Downloading repository…')
    await expect(progress).toBeVisible()
    finishDownload()
    await expect(projectName).toHaveValue('checkout')
    expect(readFileSync(join(destination, 'main.ts'), 'utf8')).toBe(contents)
    expect(existsSync(join(destination, '.git'))).toBe(true)
    const recent = await page.evaluate(() => window.ambio.listRecentProjects())
    expect(recent).toEqual(expect.arrayContaining([expect.objectContaining({ rootPath: destination, creationSource: 'open-codebase' })]))
  } finally {
    releaseClone()
    finishDownload()
    await app?.close()
    server.close()
    rmSync(home, { recursive: true, force: true })
  }
})
