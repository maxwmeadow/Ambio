import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

test('Ambio text menus keep the composer and inline rename focused', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ambio-text-menu-'))
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const app = await electron.launch({
    args: [`--user-data-dir=${home}`, '.'], env: { ...env, AMBIO_E2E: '1', HOME: home, USERPROFILE: home },
  })
  try {
    const page = await appWindow(app)
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1400, height: 900 })

    const node = page.locator('.react-flow__node[data-id="sys_canvas"]')
    await node.locator('[data-node-editable="true"]:visible').first().dblclick()
    const rename = node.getByRole('textbox')
    const menu = page.getByRole('menu', { name: 'Text editing' })
    await rename.click({ button: 'right' })
    await expect(menu).toHaveClass('ambio-context-menu')
    await expect(rename).toBeFocused()
    await menu.getByRole('menuitem', { name: 'Select All' }).click()
    await expect(menu).toBeHidden()
    await expect(rename).toBeFocused()
    expect(await rename.evaluate(input => (input as HTMLInputElement).selectionStart)).toBe(0)
    expect(await rename.evaluate(input => (input as HTMLInputElement).selectionEnd)).toBe('Canvas Renderer'.length)
    await rename.press('Escape')

    await page.getByRole('button', { name: /^Message agent/ }).click()
    const composer = page.getByRole('textbox', { name: 'Instruction for your agent' })
    await composer.fill('')
    await page.keyboard.insertText('A draft')
    await composer.press('Shift+F10')
    await expect(menu).toBeVisible()
    await expect(composer).toBeFocused()
    await composer.press('End')
    await composer.press('Enter')
    await expect(menu).toBeHidden()
    expect(await composer.evaluate(field => (field as HTMLTextAreaElement).selectionStart)).toBe(0)
    expect(await composer.evaluate(field => (field as HTMLTextAreaElement).selectionEnd)).toBe('A draft'.length)
    await composer.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Undo' }).click()
    await expect(composer).toHaveValue('')
    await composer.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Redo' }).click()
    await expect(composer).toHaveValue('A draft')
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
})
