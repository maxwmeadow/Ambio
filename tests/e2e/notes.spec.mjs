import { _electron as electron, expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startHarness, harnessFetch } from '../../mcp/e2e/mcpHarness.mjs'
import { skipAgentGuides } from './agentGuides'
import { canvasViewportSettled } from './canvasComponentCounts'
import { appWindow } from './appWindow'

test('notes render Markdown, share editor tabs, autosave and keep their native layouts', async ({}, testInfo) => {
  test.setTimeout(120000)
  const harness = await startHarness({ workspaceId: 'demo' })
  const home = mkdtempSync(join(tmpdir(), 'ambio-notes-home-'))
  mkdirSync(join(home, '.ambio'), { recursive: true })
  mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true })
  mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
  writeFileSync(join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Notes lab', rootPath: harness.projectDir, ignoredPaths: [], languageOverrides: {}, layoutPreferences: { zoom: 1, panX: 0, panY: 0 }, openedAt: 1 }]))
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  let app
  try {
    app = await electron.launch({ args: ['.'], env: { ...env, AMBIO_E2E: '1', HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') } })
    const page = await appWindow(app)
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url())
      try {
        const response = await route.fetch({ url: `${harness.apiBase}${url.pathname}${url.search}`, headers: { ...route.request().headers(), Authorization: 'Bearer ambio-isolated-test-token-for-mcp-harness' } })
        await route.fulfill({ response })
      } catch (error) { if (!/disposed|has been closed/.test(String(error))) throw error }
    })
    const createdOwner = await harness.client.callTool('edit_systems', { op: 'create', name: 'Note owner' })
    expect(createdOwner.isError, createdOwner.text).toBe(false)
    const ownerId = createdOwner.payload.systemId ?? createdOwner.payload.id
    expect(ownerId).toBeTruthy()
    const sheet = await (await harnessFetch(`${harness.apiBase}/api/sheets`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'demo', name: 'Note sheet', kind: 'structure', elements: [{ systemId: ownerId }] }),
    })).json()
    const ownerLayout = { nodeId: ownerId, nodeType: 'system', parentNodeId: null, parentNodeType: null, containmentKind: 'root', positionX: 0, positionY: 0, width: 620, height: 420, scale: 1, interiorScale: 1 }
    const placed = await harnessFetch(`${harness.apiBase}/api/layout/batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: 'demo', layouts: [ownerLayout] }) })
    expect(placed.ok, await placed.clone().text()).toBe(true)
    const read = async surface => (await harnessFetch(`${harness.apiBase}/api/annotations?workspace=demo&sheet=${surface}`)).json()
    const nativeScene = async () => {
      const snapshot = await (await harnessFetch(`${harness.apiBase}/api/snapshot/demo`)).json()
      await page.evaluate(({ snapshot, ownerId }) => window.__ambioGraphStore.setState({ systems: snapshot.systems.filter(system => system.id === ownerId), files: [], infraNodes: [], dependencies: [], floorLayouts: snapshot.floorLayouts ?? [] }), { snapshot, ownerId })
      await expect(page.locator(`.react-flow__node[data-id="${ownerId}"]`)).toBeVisible()
      await expect.poll(() => page.evaluate(canvasViewportSettled)).toBe(true)
      return snapshot
    }
    const command = id => page.evaluate(id => window.dispatchEvent(new CustomEvent('ambio:command', { detail: id })), id)
    const publishAgentNote = async result => {
      expect(result.isError, result.text).toBe(false)
      const { noteId, revision } = result.payload
      // The write returns a receipt. Publish the saved note as the daemon's event payload.
      const response = await harnessFetch(`${harness.apiBase}/api/annotations/${noteId}?workspace=demo`)
      expect(response.ok).toBe(true)
      const note = await response.json()
      expect(note.revision).toBe(revision)
      await page.evaluate(note => window.__ambioGraphStore.getState().applyDbPatch({ type: 'annotation:upserted', payload: note }), note)
    }
    await page.reload()
    const snapshot = await nativeScene()
    const owner = page.locator(`.react-flow__node[data-id="${ownerId}"]`)
    const noteCard = id => page.locator(`.react-flow__node[data-id="note:${id}"]`)
    const dialog = page.getByRole('region', { name: 'Sticky note', exact: true })
    const canvasError = page.getByText('This view hit an error and stopped drawing.', { exact: true })
    const pane = page.locator('.react-flow__pane')
    const paneBox = await pane.boundingBox()
    const zoom = await page.locator('.react-flow__viewport').evaluate(element => new DOMMatrix(getComputedStyle(element).transform).a)
    const origin = { x: paneBox.x + 90, y: paneBox.y + 100 }
    const width = 84
    const height = 56
    await page.getByRole('group', { name: 'Canvas tool' }).getByRole('button', { name: /^Note/ }).click()
    await page.mouse.move(origin.x, origin.y)
    await page.mouse.down()
    await page.mouse.move(origin.x + Math.round(width * zoom), origin.y + Math.round(height * zoom), { steps: 8 })
    await expect(page.locator('.ambio-note-placement-preview')).toBeVisible()
    await page.mouse.up()
    await expect.poll(async () => (await read('floor')).length).toBe(1)
    const drawnNote = (await read('floor'))[0]
    expect(Math.abs(drawnNote.layout.width - width)).toBeLessThan(1 / zoom)
    expect(Math.abs(drawnNote.layout.height - height)).toBeLessThan(1 / zoom)
    const newNote = noteCard(drawnNote.id)
    const noteContent = newNote.locator('.canvas-note')
    const contentScale = () => noteContent.evaluate(element => new DOMMatrix(getComputedStyle(element).transform).a)
    expect(await contentScale()).toBeCloseTo(Math.min(drawnNote.layout.width / 260, drawnNote.layout.height / 180), 2)
    await newNote.locator('.canvas-note__body').click()
    const noteResizeHandle = page.locator(`.ambio-node-resizer[data-node-id="note:${drawnNote.id}"] [data-resize-direction="bottom-right"]`)
    await expect(noteResizeHandle).toBeVisible()
    const handleBox = await noteResizeHandle.boundingBox()
    const noteCorner = { x: handleBox.x + handleBox.width / 2, y: handleBox.y + handleBox.height / 2 }
    await page.mouse.move(noteCorner.x, noteCorner.y)
    await page.mouse.down()
    await page.mouse.move(noteCorner.x - Math.round(24 * zoom), noteCorner.y - Math.round(16 * zoom), { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await read('floor'))[0].layout.width).toBeLessThan(64)
    await expect.poll(async () => (await read('floor'))[0].layout.height).toBeLessThan(44)
    await expect.poll(contentScale).toBeLessThan(0.25)
    await page.keyboard.press('Delete')
    await expect.poll(async () => (await read('floor')).length).toBe(0)
    await expect(newNote).toHaveCount(0)
    await expect(canvasError).toHaveCount(0)
    await expect(owner).toBeVisible()

    const startEdit = async id => {
      const card = noteCard(id)
      await card.locator('.canvas-note__body').dblclick()
      await dialog.getByRole('button', { name: 'Edit Markdown' }).click()
      return dialog.getByRole('textbox', { name: 'Note Markdown' })
    }
    const edit = async (id, body, surface = 'floor') => {
      const editor = await startEdit(id)
      await editor.fill(body)
      await expect.poll(async () => (await read(surface)).find(note => note.id === id)?.body).toBe(body)
      await dialog.getByRole('button', { name: 'Preview', exact: true }).click()
      await editor.waitFor({ state: 'hidden' })
      await command('view.map')
      await expect(dialog).toBeHidden()
    }
    const dragInside = async (id, surface) => {
      const card = noteCard(id)
      const header = await card.locator('.canvas-note__header').boundingBox()
      const box = await owner.boundingBox()
      await page.mouse.move(header.x + 20, header.y + header.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * .3, box.y + box.height * .6, { steps: 16 })
      await page.mouse.up()
      await expect.poll(async () => {
        const row = (await read(surface)).find(note => note.id === id)
        return row?.layout?.parentNodeId
      }).toBe(ownerId)
      await expect.poll(() => page.evaluate(canvasViewportSettled)).toBe(true)
    }
    await command('map.addNote')
    await expect.poll(async () => (await read('floor')).length).toBe(1)
    let first = (await read('floor'))[0]
    await expect(noteCard(first.id).getByRole('button')).toHaveCount(0)
    const file = snapshot.files.find(file => file.relPath === 'api/routes.py')
    expect(file).toBeTruthy()
    await page.evaluate(file => window.__ambioSourcePreviewStore.getState().open({
      workspaceId: 'demo', fileId: file.id, name: file.relPath, lineStart: 1, wholeFile: true,
    }), file)
    const fileDialog = page.getByRole('region', { name: /in api\/routes\.py$/ })
    await expect(fileDialog.locator('.cm-content')).toContainText('def register')
    const editorBounds = await fileDialog.boundingBox()
    expect(editorBounds.x).toBe(0)
    expect(editorBounds.y).toBeGreaterThan(0)
    await command('view.map')

    const snippet = 'def register(app):\n    app.get("/tasks")(list_tasks)\n    app.post("/tasks")(create_task)\n'
    const markdown = [
      '# Request flow',
      'The router connects each endpoint to a handler. Keep the route definitions in `register()` so the public API is easy to scan.',
      '## Route registration',
      '```python\n' + snippet + '```',
      '- **GET** lists tasks.\n- **POST** validates the request and creates a task.',
      String.raw`Lookup runs in $O(1)$. \[\frac{1}{2}\]`,
    ].join('\n\n')
    const markdownEditor = await startEdit(first.id)
    await markdownEditor.fill(markdown)
    await expect(dialog.getByRole('heading', { name: 'Request flow' })).toBeVisible()
    await expect(dialog.locator('pre code')).toBeVisible()
    expect(await dialog.locator('pre code').textContent()).toBe(snippet)
    await expect(dialog.getByText('python', { exact: true })).toBeVisible()
    await expect(dialog.locator('.katex-html')).toHaveCount(2)
    await expect(dialog.locator('.katex-display')).toBeVisible()
    expect(await dialog.locator('.katex .mord').first().evaluate(async () => {
      await document.fonts.ready
      return [...document.fonts].some(font => font.status === 'loaded' && font.family.startsWith('KaTeX_'))
    })).toBe(true)
    expect(await dialog.boundingBox()).toEqual(editorBounds)
    await expect.poll(async () => (await read('floor')).find(note => note.id === first.id)?.body).toBe(markdown)
    const tabs = page.getByRole('tablist', { name: 'Open files and notes' })
    await expect(tabs.getByRole('tab')).toHaveText(['routes.py', 'Request flow'])
    await tabs.getByRole('tab', { name: 'routes.py' }).click()
    await expect(fileDialog.locator('.cm-content')).toContainText('def register')
    expect(await fileDialog.boundingBox()).toEqual(editorBounds)
    await page.keyboard.press('Control+Tab')
    await expect(markdownEditor).toHaveValue(markdown)
    expect(await dialog.boundingBox()).toEqual(editorBounds)
    await page.screenshot({ path: testInfo.outputPath('sticky-note-editor.png') })
    await dialog.getByRole('button', { name: 'Preview', exact: true }).click()
    expect(await dialog.boundingBox()).toEqual(editorBounds)
    await page.screenshot({ path: testInfo.outputPath('sticky-note-reading.png') })
    await command('view.map')
    await expect(dialog).toBeHidden()
    await expect(noteCard(first.id).getByRole('heading', { name: 'Request flow' })).toBeVisible()
    await expect(noteCard(first.id).locator('pre code')).toContainText('def register(app):')
    await expect(noteCard(first.id).locator('.katex')).toHaveCount(2)
    await noteCard(first.id).getByRole('article', { name: 'Sticky note' }).press('Enter')
    await expect(tabs.getByRole('tab')).toHaveCount(2)
    await command('view.map')
    await dragInside(first.id, 'floor')
    let secondId
    for (let index = 0; index < 2; index++) {
      await command('map.addNote')
      await expect.poll(async () => (await read('floor')).length).toBe(index + 2)
      const latest = (await read('floor')).find(note => ![first.id, ...(index ? [secondId] : [])].includes(note.id))
      if (!index) secondId = latest.id
      await dragInside(latest.id, 'floor')
    }
    const notes = await read('floor')
    expect(notes.every(note => note.layout?.parentNodeId === ownerId)).toBe(true)
    const compressed = await page.evaluate(id => window.__ambioGraphStore.getState().floorLayouts.find(row => row.nodeId === id), ownerId)
    expect(compressed.interiorScale).toBeLessThan(1)
    const boxes = await Promise.all(notes.map(note => noteCard(note.id).boundingBox()))
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j]
      expect(a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 || a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1).toBe(true)
    }
    // Pulling out restores a root frame; returning uses native collision again.
    const source = await noteCard(first.id).locator('.canvas-note__header').boundingBox()
    const canvas = await page.locator('.react-flow').boundingBox()
    await page.mouse.move(source.x + 20, source.y + source.height / 2)
    await page.mouse.down(); await page.mouse.move(canvas.x + canvas.width - 140, canvas.y + canvas.height - 130, { steps: 16 }); await page.mouse.up()
    await expect.poll(async () => (await read('floor')).find(note => note.id === first.id)?.layout?.parentNodeId).toBe(null)
    await dragInside(first.id, 'floor')

    // Parent motion carries notes through native parent-relative geometry.
    await page.evaluate(id => window.__ambioGraphStore.getState().setSelectedNode(id), ownerId)
    const before = await noteCard(first.id).boundingBox()
    const parent = await owner.boundingBox()
    await page.mouse.move(parent.x + parent.width * .65, parent.y + 18)
    await page.mouse.down(); await page.mouse.move(parent.x + parent.width * .65 + 65, parent.y + 53, { steps: 12 }); await page.mouse.up()
    await expect.poll(async () => (await noteCard(first.id).boundingBox()).x).not.toBe(before.x)
    expect((await read('floor')).find(note => note.id === first.id).layout.parentNodeId).toBe(ownerId)
    // Standard resize chrome updates the parent and every child in one layout batch.
    const handle = page.locator(`.ambio-node-resizer[data-node-id="${ownerId}"] [data-resize-direction="bottom-right"]`)
    await expect(handle).toBeVisible()
    const resize = await handle.boundingBox()
    const parentBeforeResize = await owner.boundingBox()
    await page.mouse.move(resize.x + resize.width / 2, resize.y + resize.height / 2)
    await page.mouse.down(); await page.mouse.move(resize.x + resize.width / 2 + 70, resize.y + resize.height / 2 + 50, { steps: 12 }); await page.mouse.up()
    await expect.poll(async () => (await owner.boundingBox()).width).toBeGreaterThan(parentBeforeResize.width)
    expect((await read('floor')).every(note => note.layout.parentNodeId === ownerId)).toBe(true)
    await edit(first.id, '')
    await edit(first.id, 'Text before concurrent editing')
    // Concurrent agent text cannot overwrite an unsaved human edit.
    first = (await read('floor')).find(note => note.id === first.id)
    const editor = await startEdit(first.id)
    let releaseDraft
    const agentApplied = new Promise(resolve => { releaseDraft = resolve })
    await page.route(url => url.pathname === `/api/annotations/${first.id}`, async route => {
      if (route.request().method() === 'PATCH' && route.request().postDataJSON()?.body === 'My draft') await agentApplied
      await route.fallback()
    })
    await editor.fill('My draft')
    const agent = await harness.client.callTool('edit_sheet', { op: 'note', sheet: 'floor', noteId: first.id, revision: first.revision, body: 'Agent text' })
    await publishAgentNote(agent)
    releaseDraft()
    await expect(editor).toHaveValue('My draft')
    await expect(dialog.getByRole('button', { name: 'Keep my text', exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Keep my text', exact: true }).click()
    await expect.poll(async () => (await read('floor')).find(note => note.id === first.id)?.body).toBe('My draft')
    await dialog.getByRole('button', { name: 'Preview', exact: true }).click()
    await command('view.map')
    await page.getByText('Note sheet', { exact: true }).click()
    await expect(page.locator('.ambio-sheet-palette')).toBeVisible()
    await expect(owner).toBeVisible()
    await expect(noteCard(first.id)).toHaveCount(0)
    await expect.poll(() => page.evaluate(canvasViewportSettled)).toBe(true)
    await owner.click({ position: { x: 80, y: 100 } })
    await page.locator('.ambio-sheet-palette').getByRole('button', { name: 'Add Note', exact: true }).click()
    await expect.poll(async () => (await read(sheet.id)).length).toBe(1)
    const sheetNote = (await read(sheet.id))[0]
    await expect.poll(async () => (await read(sheet.id))[0]?.layout?.parentNodeId).toBe(ownerId)
    await edit(sheetNote.id, 'Only this sheet', sheet.id)
    await noteCard(sheetNote.id).locator('.canvas-note__body').dblclick()
    const explorer = dialog.getByRole('complementary', { name: 'Editor explorer' })
    const noteOwner = explorer.getByRole('button', { name: 'Note owner', exact: true })
    await expect(noteOwner).toHaveAttribute('aria-expanded', 'false')
    await noteOwner.click()
    const sheetNoteRow = explorer.getByRole('button', { name: 'Only this sheet', exact: true })
    await expect(sheetNoteRow).toHaveAttribute('aria-current', 'true')
    await sheetNoteRow.click({ button: 'right' })
    await dialog.getByRole('menuitem', { name: 'Copy Markdown', exact: true }).click()
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('Only this sheet')
    await explorer.getByRole('button', { name: 'My draft', exact: true }).click({ button: 'right' })
    await dialog.getByRole('menuitem', { name: 'Open Note', exact: true }).click()
    await expect(dialog.getByText('Read-only')).toBeVisible()
    const floorEdit = await harness.client.callTool('edit_sheet', {
      op: 'note', sheet: 'floor', noteId: first.id, revision: (await read('floor')).find(note => note.id === first.id).revision, body: '## Agent follow-up',
    })
    await publishAgentNote(floorEdit)
    await expect(dialog.getByRole('heading', { name: 'Agent follow-up' })).toBeVisible()
    await command('view.map')
    await page.screenshot({ path: 'test-results/sticky-notes-native.png' })
    await page.reload(); await nativeScene()
    await page.getByText('Note sheet', { exact: true }).click()
    await expect(noteCard(sheetNote.id)).toHaveAttribute('data-id', `note:${sheetNote.id}`)
    await page.evaluate(id => window.__ambioGraphStore.getState().setSelectedNode(`note:${id}`), sheetNote.id)
    await command('view.fitView')
    await expect(noteCard(sheetNote.id)).toBeVisible()
    await noteCard(sheetNote.id).locator('.canvas-note__header').click()
    await page.keyboard.press('Delete')
    await expect.poll(async () => (await read(sheet.id)).length).toBe(0)
    await expect(noteCard(sheetNote.id)).toHaveCount(0)
    await expect(canvasError).toHaveCount(0)
    await expect(owner).toBeVisible()
    expect((await read('floor')).length).toBe(3)

  } finally {
    try { await app?.close() } finally { await harness.stop(); rmSync(home, { recursive: true, force: true }) }
  }
})
