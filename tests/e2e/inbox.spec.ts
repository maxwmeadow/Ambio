import { _electron as electron, expect, test } from '@playwright/test'
import { agentMenu, skipAgentGuides } from './agentGuides'
import { START_STAND_IN, standInAgentEnv } from './standInAgent'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appWindow } from './appWindow'
import { isolatedHomeEnv } from './isolatedHome'

test('canvas inbox attaches selection, retries a lost response, and restores the reply after reload', async () => {
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const app = await electron.launch({ args: ['.'], env: { ...env, ...isolatedHomeEnv(), AMBIO_E2E: '1', ...standInAgentEnv() } })
  try {
    const page = await appWindow(app)
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1400, height: 900 })
    const messages: any[] = []
    const sends: any[] = []
    let loseResponse = true
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = route.request().url()
      let body: unknown = []
      if (url.includes('/api/canvas/history')) body = { messages: [...messages].reverse(), nextCursor: '' }
      if (url.endsWith('/api/canvas/send')) {
        const sent = route.request().postDataJSON(); sends.push(sent)
        if (!messages.some(message => message.id === sent.id)) messages.push({ ...sent, status: 'queued', createdAt: Date.now() })
        if (loseResponse) { loseResponse = false; await route.abort('failed'); return }
        body = messages[0]
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    await page.evaluate(() => {
      localStorage.removeItem('ambio:inbox-draft:demo')
      localStorage.removeItem('ambio:inbox-draft:demo:pending')
      localStorage.removeItem('ambio:inbox-draft:demo:sheet')
      localStorage.removeItem('ambio:inbox-draft:demo:code')
    })
    await page.reload()
    await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().currentProject?.name)).toBe('Ambio Canvas Fixture')
    await expect(page.locator('.react-flow__node-system').first()).toBeVisible()
    await page.waitForTimeout(800)
    // Select two actual canvas systems; the composer must see both.
    const nodes = page.locator('.react-flow__node-system')
    await nodes.nth(0).click({ position: { x: 18, y: 16 } })
    await nodes.nth(1).click({ position: { x: 18, y: 16 }, modifiers: ['Shift'] })
    await page.locator('.ambio-selection-actions').getByRole('button', { name: 'Message agent', exact: true }).click()
    const panel = page.getByRole('complementary', { name: 'Agent inbox' })
    await expect(panel).toBeVisible()
    await expect(panel.locator('.ambio-inbox__compose .ambio-inbox__chip')).toHaveCount(2)
    const textbox = panel.getByRole('textbox', { name: 'Instruction for your agent' })
    await agentMenu(panel).choose('claude-code')
    await textbox.fill('Explain how these systems communicate.')
    await panel.locator('form').getByRole('button', { name: START_STAND_IN }).click()
    await expect(panel.getByRole('alert')).toBeVisible()
    await expect(textbox).toHaveValue('Explain how these systems communicate.')
    // Reload with an uncertain send: retain its original ID and attachments.
    await page.reload()
    await page.getByRole('button', { name: /^Message agent/ }).click()
    await expect(textbox).toHaveValue('Explain how these systems communicate.')
    await expect(panel.locator('.ambio-inbox__compose .ambio-inbox__chip')).toHaveCount(2)
    await panel.locator('form').getByRole('button', { name: START_STAND_IN }).click()
    await expect(textbox).toHaveValue('')
    // Readiness is said only when something needs the user; a found agent needs nothing.
    await expect(panel.getByRole('region', { name: 'Agent readiness' })).toHaveCount(0)
    // This request lives only in the stand-in archd, so the agent cannot start on it:
    // the turn says no agent took it and offers to start the chosen one. There is no handoff to copy.
    await expect(panel.locator('.ambio-inbox__turn-status')).toContainText('No agent has taken this turn.')
    await expect(panel.locator('.ambio-inbox__turn-status').getByRole('button', { name: START_STAND_IN })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Copy handoff' })).toHaveCount(0)
    await expect(textbox).toBeEnabled()
    await expect(panel.locator('.ambio-inbox__work-order')).toHaveCount(0)
    expect(sends).toHaveLength(2)
    expect(sends[0].id).toBe(sends[1].id)
    expect(sends[0].deliveryMode).toBe('addressed')
    expect(JSON.parse(sends[0].selection)).toHaveLength(2)
    expect(messages).toHaveLength(1)
    messages[0].status = 'delivered'
    messages[0].sessions = [{ id: 'session-a', messageId: sends[0].id, agent: 'Test agent', goal: 'Trace both systems', notes: [{ ts: Date.now(), text: 'Mapped their shared API boundary.' }], startedAt: Date.now(), endedAt: 0 }]
    await expect(panel.getByRole('region', { name: 'Work progress: Trace both systems' })).toContainText('Mapped their shared API boundary.', { timeout: 10000 })
    messages[0].status = 'answered'
    messages[0].sessions[0].endedAt = Date.now()
    messages[0].sessions[0].summary = 'Explained the API boundary.'
    messages[0].reply = { body: String.raw`They communicate through the project API. Lookup changes from $O(\text{hash})$ to \(O(1)\).`, agent: 'Test agent', createdAt: Date.now(), result: { changedFiles: ['src/project-api.ts'], checks: [{ command: 'npm test', outcome: 'passed' }], remaining: ['Confirm timeout behavior'] } }
    messages[0].changes = [{ kind: 'file.updated', subjectLabel: 'project-api.ts', count: 1, at: Date.now() }]
    messages[0].review = { id: 'saved-feedback', decision: 'reopened', note: 'Include the timeout path.', createdAt: Date.now() }
    messages[0].priorReplies = [{ agent: 'Test agent', body: 'Earlier explanation.', createdAt: Date.now() }]
    await expect(panel.getByText('They communicate through the project API.')).toBeVisible({ timeout: 10000 })
    await expect(panel.locator('.ambio-inbox__prose .katex-html')).toHaveCount(2)
    await expect(page.getByRole('button', { name: 'Message agent', exact: true })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'View changes' })).toHaveCount(0)
    await panel.locator('.ambio-turn__fold > summary').click()
    await panel.getByRole('button', { name: 'Turn details', exact: true }).click()
    await expect(panel.getByText('Explained the API boundary.')).toBeVisible()
    await expect(panel.getByText('Map changes', { exact: true })).toHaveCount(0)
    await expect(panel.getByText('Agent report')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Accept result' })).toHaveCount(0)
    await expect(panel.getByRole('button', { name: 'Request changes' })).toHaveCount(0)
    await expect(panel.getByText('Include the timeout path.')).toBeVisible()
    await expect(panel.getByText('Earlier submissions')).toBeVisible()
    await page.reload()
    await page.getByRole('button', { name: 'Message agent', exact: true }).click()
    await expect(panel.getByText('They communicate through the project API.')).toBeVisible()
    await page.screenshot({ path: 'test-results/inbox-complete.png' })
    // A remembered sheet can disappear between sessions. Show it clearly and
    // require the user to remove it before creating a new request.
    await page.evaluate(() => localStorage.setItem('ambio:inbox-draft:demo:sheet', JSON.stringify('deleted_sheet')))
    await page.reload()
    await page.getByRole('button', { name: 'Message agent', exact: true }).click()
    await expect(panel.locator('.ambio-inbox__attachment')).toContainText('Sheet unavailable')
    await panel.getByRole('textbox', { name: 'Instruction for your agent' }).fill('Another task')
    await panel.locator('form').getByRole('button', { name: START_STAND_IN }).click()
    await expect(panel.getByRole('alert')).toContainText('no longer available')
    expect(sends).toHaveLength(2)
    await panel.getByRole('button', { name: 'Remove attached sheet' }).click()
    await expect(panel.locator('.ambio-inbox__attachment')).toHaveCount(0)
  } finally { await app.close() }
})

test('what an agent outside Ambio does shows in Message agent: a turn it took, and work in no conversation', async () => {
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const app = await electron.launch({ args: ['.'], env: { ...env, ...isolatedHomeEnv(), AMBIO_E2E: '1' } })
  try {
    const page = await appWindow(app)
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1400, height: 900 })
    const now = Date.now()
    const call = (id: number, ts: number, extra: Record<string, unknown>) => ({ id, workspaceId: 'demo', ts, tool: 'get_architecture', kind: 'read', summary: 'overview', targets: [], durationMs: 3, status: 'ok', ...extra })
    // Cursor took a handoff and answered; Codex, in a terminal, used Ambio with no conversation.
    const message = { id: 'outside-1', workspaceId: 'demo', sheetId: null, note: 'How is the canvas drawn?', selection: '[]', changeSummary: '', sheetContext: '', buildSpec: '',
      status: 'answered', threadId: 'outside-1', createdAt: now - 600_000, deliveredTo: null, answerAnnotationId: null,
      reply: { agent: 'cursor', body: 'The canvas is drawn by **Canvas Renderer**.', createdAt: now - 400_000 },
      sessions: [{ id: 'sess-cursor', workspaceId: 'demo', agent: 'cursor', goal: 'Explain the canvas', notes: [], focusSystemIds: [], focusFileIds: [], startedAt: now - 590_000, endedAt: now - 400_000 }] }
    const actions = [
      call(3, now - 30_000, { agent: 'codex', tool: 'edit_systems', kind: 'write', summary: 'Put 2 files in Canvas Renderer', targets: ['sys_canvas'],
        detail: JSON.stringify({ input: '{\n  "op": "assign"\n}', output: '{\n  "assigned": 2\n}' }) }),
      call(2, now - 450_000, { agent: 'cursor', sessionId: 'sess-cursor', detail: JSON.stringify({ input: '{\n  "scope": "overview"\n}', output: '3 systems' }) }),
      call(1, now - 500_000, { agent: 'cursor', sessionId: 'sess-cursor', tool: 'get_inbox', kind: 'plan', summary: 'Read a request' }),
    ]
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url())
      const body = url.pathname === '/api/canvas/history' ? { messages: [message], nextCursor: '' }
        : url.pathname === '/api/agent/actions' ? actions
        : url.pathname === '/api/agent/presence' ? { connections: [] } : []
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    await page.reload()
    await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().currentProject?.name)).toBe('Ambio Canvas Fixture')
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const panel = page.getByRole('complementary', { name: 'Agent inbox' })

    // The turn Cursor took shows its Ambio calls as its steps, above its answer.
    const turn = panel.locator('.ambio-turn').filter({ hasText: 'The canvas is drawn by' })
    await expect(turn).toContainText('Cursor')
    await turn.getByText(/Worked for/).click()
    await turn.getByRole('button', { name: /2 Ambio calls/, expanded: false }).click()
    await expect(turn.locator('.ambio-turn__step-list > li')).toHaveCount(2)
    await expect(turn.locator('.ambio-turn__step-list > li').last()).toContainText('Get architecture')

    // Codex's work outside any conversation is one line at the top, opening to its steps.
    const outside = panel.getByRole('region', { name: 'Agents working outside Ambio' })
    const line = outside.getByRole('button', { expanded: false })
    await expect(line).toContainText(/Codex.*is working outside Ambio/)
    await expect(line).toContainText('1 step')
    await line.click()
    const step = outside.locator('.ambio-turn__work > li[data-kind="tool"]')
    await expect(step).toContainText('Edit systems')
    await expect(step).toContainText('Put 2 files in Canvas Renderer')
    await step.getByRole('button', { expanded: false }).click()
    await expect(step).toContainText('"assigned": 2')
    await page.screenshot({ path: 'test-results/outside-agents.png' })
    await expect(panel.getByRole('button', { name: /Show .*on map/ })).toHaveCount(0)

    // The old log is gone from the menus.
    expect(await page.evaluate(() => document.body.innerText.includes('Agent Log'))).toBe(false)
  } finally { await app.close() }
})

test('images, videos and pages the agent links in its reply show there, and missing ones say so', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-reply-image-'))
  const chart = path.join(dir, 'bundle sizes.png')
  fs.copyFileSync(path.resolve('docs/design-explorations/branding/comparison.png'), chart)
  // Named the way the computer writes it: backslashes on Windows, one before a dot, and spaces.
  const shot = path.join(dir, '.my shots', 'rain front.png')
  fs.mkdirSync(path.dirname(shot))
  fs.copyFileSync(chart, shot)
  const clip = path.join(dir, 'repro run.webm')
  fs.copyFileSync(path.resolve('tests/e2e/fixtures/reply-video.webm'), clip)
  const mockup = path.join(dir, 'mockup.html')
  fs.writeFileSync(mockup, '<title>Checkout mockup</title><h1>Checkout</h1>')
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const app = await electron.launch({ args: ['.'], env: { ...env, ...isolatedHomeEnv(), AMBIO_E2E: '1' } })
  try {
    const page = await appWindow(app)
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1400, height: 900 })
    const now = Date.now()
    const body = `Here are the bundle sizes.\n\n![Bundle sizes](<${chart.replace(/\\/g, '/')}>)\n\n![Old chart](<${path.join(dir, 'gone.png').replace(/\\/g, '/')}>)\n\n![The repro](<${clip.replace(/\\/g, '/')}>)\n\n![Old run](<${path.join(dir, 'gone.mp4').replace(/\\/g, '/')}>)\n\n![Size badge](https://example.com/badge.png)\n\n![Checkout mockup](<${mockup.replace(/\\/g, '/')}>)\n\n![Rain front](${shot})\n\n![Layered plan](out/plan.psd)\n\nWatch the [two second clip](<${clip.replace(/\\/g, '/')}>), the [lost clip](<${path.join(dir, 'lost clip.mp4').replace(/\\/g, '/')}>) or [the site](https://example.com/demo).`
    const message = { id: 'image-1', workspaceId: 'demo', sheetId: null, note: 'Chart the bundle sizes', selection: '[]', changeSummary: '', sheetContext: '', buildSpec: '',
      status: 'answered', threadId: 'image-1', createdAt: now - 60_000, deliveredTo: null, answerAnnotationId: null,
      reply: { agent: 'codex', body, createdAt: now - 30_000 } }
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url())
      const reply = url.pathname === '/api/canvas/history' ? { messages: [message], nextCursor: '' } : url.pathname === '/api/agent/presence' ? { connections: [] } : []
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(reply) })
    })
    await page.reload()
    await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().currentProject?.name)).toBe('Ambio Canvas Fixture')
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const panel = page.getByRole('complementary', { name: 'Agent inbox' })
    const image = panel.getByRole('button', { name: 'Show Bundle sizes large' })
    await expect(image.locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
    await expect.poll(() => image.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await expect(panel.getByText('gone.png is not on this computer.')).toBeVisible()
    await expect.poll(() => panel.getByRole('button', { name: 'Show Rain front large' }).locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await expect(panel.getByText('Image not shown: Layered plan (plan.psd)')).toBeVisible()
    // The picture itself can be copied. The clipboard is the person's, so the test only takes what would go on it.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('clipboard:write-image')
      ipcMain.handle('clipboard:write-image', (_event, png: Uint8Array) => { (globalThis as any).copied = Buffer.from(png).subarray(1, 4).toString() })
    })
    await image.click({ button: 'right' })
    const imageMenu = page.getByRole('menu', { name: 'bundle sizes.png' })
    await expect(imageMenu.getByRole('menuitem')).toHaveText(['Open', 'Add to message', /./, 'Copy image', 'Copy path'])
    await expect.poll(() => imageMenu.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
    await page.screenshot({ path: 'test-results/reply-image-menu.png' })
    await imageMenu.getByRole('menuitem', { name: 'Copy image' }).click()
    await expect.poll(() => app.evaluate(() => (globalThis as any).copied)).toBe('PNG')
    // It goes with the next message from its menu, or dragged into the message box.
    await image.click({ button: 'right' })
    await imageMenu.getByRole('menuitem', { name: 'Add to message' }).click()
    const composer = panel.locator('.ambio-inbox__compose')
    const waiting = composer.locator('.ambio-inbox__chip[data-kind="image"]')
    await expect(waiting).toHaveText(['bundle sizes.png'])
    // One already in the message box offers everything but adding it again.
    await waiting.click({ button: 'right' })
    await expect(imageMenu.getByRole('menuitem', { name: 'Copy image' })).toBeVisible()
    await expect(imageMenu.getByRole('menuitem', { name: 'Add to message' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await panel.getByRole('button', { name: 'Show Rain front large' }).locator('img').dragTo(composer.getByRole('textbox', { name: 'Instruction for your agent' }))
    await expect(waiting).toHaveText(['bundle sizes.png', 'rain front.png'])
    await page.screenshot({ path: 'test-results/reply-image-attached.png' })
    // Large, it has the same menu.
    await image.click()
    await page.getByRole('dialog', { name: 'Bundle sizes' }).locator('img').click({ button: 'right' })
    await expect(page.getByRole('menu').getByRole('menuitem', { name: 'Copy image' })).toBeVisible()
    // Escape closes the menu, then the picture, and leaves the conversation open.
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: 'Bundle sizes' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Bundle sizes' })).toHaveCount(0)
    await expect(panel).toBeVisible()
    // The video plays from disk and can seek, which needs the media address's byte ranges.
    const video = panel.locator('video[aria-label="The repro"]')
    await expect.poll(() => video.evaluate(v => (v as HTMLVideoElement).duration)).toBeGreaterThan(1.5)
    expect(await video.evaluate(v => new Promise<number>(resolve => { const el = v as HTMLVideoElement; el.addEventListener('seeked', () => resolve(el.currentTime), { once: true }); el.currentTime = 1.2 }))).toBeGreaterThan(1)
    await expect(panel.getByText('gone.mp4 is not on this computer.')).toBeVisible()
    // Ambio loads nothing from the internet: a web image is a link to it.
    await expect(panel.getByRole('link', { name: 'Size badge' })).toHaveAttribute('href', 'https://example.com/badge.png')
    await expect(panel.locator('img[src^="https:"]')).toHaveCount(0)
    await video.scrollIntoViewIfNeeded()
    await page.screenshot({ path: 'test-results/reply-video.png' })
    // One set of controls, Ambio's, and every one of them works.
    const controls = panel.getByRole('group', { name: 'Controls for The repro' })
    await expect(video).not.toHaveAttribute('controls')
    await expect(controls.getByRole('button')).toHaveCount(2)
    const at = (item: typeof video) => item.evaluate(v => (v as HTMLVideoElement).currentTime)
    const paused = (item: typeof video) => item.evaluate(v => (v as HTMLVideoElement).paused)
    await controls.getByRole('slider', { name: 'Position' }).fill('0.4')
    await expect.poll(() => at(video)).toBeCloseTo(0.4, 1)
    await controls.getByRole('button', { name: 'Play' }).click()
    await expect.poll(() => paused(video)).toBe(false)
    await controls.getByRole('button', { name: 'Pause' }).click()
    await expect.poll(() => paused(video)).toBe(true)
    await controls.getByRole('slider', { name: 'Position' }).fill('1.2')
    // It opens large where an image does, from the moment it had reached.
    await controls.getByRole('button', { name: 'Open large' }).click()
    const viewer = page.getByRole('dialog', { name: 'The repro' })
    const large = viewer.locator('video')
    await expect.poll(() => at(large)).toBeCloseTo(1.2, 1)
    await expect(viewer.getByRole('group', { name: 'Controls for The repro' }).getByRole('button')).toHaveCount(2)
    expect((await large.boundingBox())!.width).toBeGreaterThan((await video.boundingBox())!.width)
    await page.screenshot({ path: 'test-results/reply-video-large.png' })
    // There the same button fills the screen, controls and all, and brings it back.
    await viewer.getByRole('button', { name: 'Full screen' }).click()
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className)).toBe('ambio-video')
    await expect(viewer.getByRole('button', { name: 'Leave full screen' })).toBeVisible()
    await page.screenshot({ path: 'test-results/reply-video-full-screen.png' })
    await viewer.getByRole('button', { name: 'Leave full screen' }).click()
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true)
    await expect(viewer).toBeVisible()
    // Escape leaves the full screen first, then the viewer, and never reaches the panel behind.
    await viewer.getByRole('button', { name: 'Full screen' }).click()
    await expect(viewer.getByRole('button', { name: 'Leave full screen' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(viewer.getByRole('button', { name: 'Full screen' })).toBeVisible()
    // The keyboard works it too, and closing goes on in the reply from where it got to.
    await large.focus()
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => at(large)).toBe(0)
    await viewer.getByRole('slider', { name: 'Position' }).fill('0.5')
    await page.keyboard.press('Escape')
    await expect(viewer).toHaveCount(0)
    await expect.poll(() => at(video)).toBeCloseTo(0.5, 1)
    await page.screenshot({ path: 'test-results/reply-image.png' })
    // An HTML file opens in the Browser panel.
    await panel.getByRole('button', { name: /Checkout mockup.*Open in the Browser panel/ }).click()
    const browser = page.getByRole('complementary', { name: 'Browser' })
    await expect(browser.getByRole('tab', { name: /Checkout mockup/ })).toBeVisible()
    await expect(browser.getByLabel('Address')).toHaveValue(/^ambio-page:\/\/[0-9a-f]+\/mockup\.html$/)
    await page.screenshot({ path: 'test-results/reply-page.png' })
    await browser.getByRole('button', { name: /^Close / }).first().click()
    await image.click()
    const lightbox = page.getByRole('dialog', { name: 'Bundle sizes' })
    const picture = lightbox.locator('img')
    const stage = (await lightbox.locator('.ambio-image-stage').boundingBox())!
    const shape = await image.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth / (img as HTMLImageElement).naturalHeight)
    const whole = async () => {
      const box = (await picture.boundingBox())!
      return Math.abs(box.width / box.height - shape) < 0.02 && box.x >= stage.x - 1 && box.y >= stage.y - 1
        && box.x + box.width <= stage.x + stage.width + 1 && box.y + box.height <= stage.y + stage.height + 1
    }
    // It opens whole, in its own shape, also in a window of another shape.
    await expect(picture).toBeVisible()
    await expect.poll(whole).toBe(true)
    await page.screenshot({ path: 'test-results/image-viewer.png' })
    // Scrolling zooms where the pointer is; dragging moves it; Fit shows it whole again.
    const before = (await picture.boundingBox())!
    const spot = { x: before.x + before.width * 0.25, y: before.y + before.height * 0.25 }
    await page.mouse.move(spot.x, spot.y)
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -120)
    await expect.poll(async () => (await picture.boundingBox())!.width).toBeGreaterThan(before.width * 2)
    const near = (await picture.boundingBox())!
    expect((spot.x - near.x) / near.width).toBeCloseTo(0.25, 1)
    expect((spot.y - near.y) / near.height).toBeCloseTo(0.25, 1)
    await page.mouse.down()
    await page.mouse.move(spot.x - 90, spot.y - 60, { steps: 4 })
    await page.mouse.up()
    const moved = (await picture.boundingBox())!
    expect(near.x - moved.x).toBeCloseTo(90, 0)
    expect(near.y - moved.y).toBeCloseTo(60, 0)
    await page.screenshot({ path: 'test-results/image-viewer-zoomed.png' })
    await lightbox.getByRole('button', { name: 'Fit', exact: true }).click()
    await expect.poll(whole).toBe(true)
    await picture.dblclick()
    await expect.poll(async () => (await picture.boundingBox())!.width).toBeGreaterThan(before.width * 1.2)
    await page.keyboard.press('0')
    await expect.poll(whole).toBe(true)
    await page.keyboard.press('Escape')
    await expect(lightbox).toHaveCount(0)
    // A link to a file outside the project, which reads like an address whose scheme is "c:".
    const link = panel.getByRole('button', { name: 'two second clip' })
    await expect(link).toHaveAttribute('title', clip.replace(/\\/g, '/'))
    await link.click()
    const linked = page.getByRole('dialog', { name: 'two second clip' })
    await expect.poll(() => linked.locator('video').evaluate(v => (v as HTMLVideoElement).currentTime)).toBeGreaterThan(0)
    await page.keyboard.press('Escape')
    await expect(linked).toHaveCount(0)
    await link.click({ button: 'right' })
    const menu = page.getByRole('menu', { name: 'repro run.webm' })
    await expect(menu.getByRole('menuitem')).toHaveText(['Open', 'Add to message', /Explorer|Finder|Folder/, 'Copy path'])
    await page.screenshot({ path: 'test-results/reply-link-menu.png' })
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(panel).toBeVisible()
    await panel.getByRole('button', { name: 'lost clip' }).click()
    await expect(page.getByText('lost clip.mp4 is not on this computer')).toBeVisible()
    await panel.getByRole('link', { name: 'the site' }).click({ button: 'right' })
    await expect(page.getByRole('menu', { name: 'Link' }).getByRole('menuitem')).toHaveText(['Open link', 'Copy link address'])
  } finally {
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the attach picker adds systems and files as context, and the Unsorted window opens above its button beside the panel', async () => {
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const app = await electron.launch({ args: ['.'], env: { ...env, ...isolatedHomeEnv(), AMBIO_E2E: '1' } })
  try {
    const page = await appWindow(app)
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1400, height: 900 })
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url())
      const body = url.pathname === '/api/canvas/history' ? { messages: [], nextCursor: '' } : url.pathname === '/api/agent/presence' ? { connections: [] } : []
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    // A draft keeps its attachments; start from none.
    await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.includes('inbox-draft')) localStorage.removeItem(key) })
    await page.reload()
    await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().currentProject?.name)).toBe('Ambio Canvas Fixture')
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const panel = page.getByRole('complementary', { name: 'Agent inbox' })
    const chips = panel.locator('.ambio-inbox__compose .ambio-inbox__chip')
    await expect(chips).toHaveCount(0)

    // Before typing it offers the map's systems, under a heading, with no extra explanations or pre-selected row.
    await panel.getByRole('button', { name: 'Attach context' }).click()
    const picker = panel.getByRole('dialog', { name: 'Attach context' })
    await expect(picker.locator('.ambio-inbox__picker-label').first()).toHaveText('Systems')
    await expect(picker.locator('[role="option"][aria-selected="true"]')).toHaveCount(0)
    await expect(picker).not.toContainText(/Snapshot|live comparison|Select a sheet/)
    const search = picker.getByRole('combobox', { name: 'Search for context to attach' })
    await search.press('ArrowDown')
    await expect(picker.getByRole('option').first()).toHaveAttribute('aria-selected', 'true')
    await search.fill('mcp')
    await page.screenshot({ path: 'test-results/attach-context.png' })
    await picker.getByRole('option', { name: /MCP Server/ }).first().click()
    await expect(picker).toHaveCount(0)
    await expect(chips).toHaveCount(1)
    await expect(chips.first()).toContainText('MCP Server')

    // A file the same way; what is attached shows as attached in the picker.
    await panel.getByRole('button', { name: 'Attach context' }).click()
    await search.fill('AmbioCanvas')
    await picker.getByRole('option', { name: /AmbioCanvas\.tsx/ }).first().click()
    await expect(chips).toHaveCount(2)
    await panel.getByRole('button', { name: 'Attach context' }).click()
    await search.fill('mcp')
    await expect(picker.getByRole('option', { name: /MCP Server/ }).first().locator('svg').last()).toBeVisible()
    await search.press('Escape')

    // With the panel open the bins sit left of it; Unsorted opens right above them.
    const bins = await page.locator('.ambio-bins__row').boundingBox()
    await page.getByRole('button', { name: 'Unsorted files' }).click()
    const window = await page.locator('[data-bin-window]').boundingBox()
    expect(bins && window).toBeTruthy()
    expect(Math.abs((window!.x + window!.width) - (bins!.x + bins!.width))).toBeLessThan(2)
    expect(window!.y + window!.height).toBeLessThanOrEqual(bins!.y)
    expect(bins!.y - (window!.y + window!.height)).toBeLessThan(20)
  } finally { await app.close() }
})

test('long pasted text, a pasted screenshot and files from this computer attach and go with the message by path', async () => {
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-attach-appdata-'))
  const picked = path.join(appData, 'design-notes.md')
  fs.writeFileSync(picked, '# Notes')
  const app = await electron.launch({ args: ['.'], env: { ...env, ...isolatedHomeEnv(), AMBIO_E2E: '1', ...standInAgentEnv() } })
  try {
    // Kept files go to a scratch folder, not the real app data.
    await app.evaluate(({ app }, folder) => app.setPath('userData', folder), appData)
    const page = await appWindow(app)
    await skipAgentGuides(page)
    await page.setViewportSize({ width: 1400, height: 900 })
    const sends: any[] = []
    await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
      const url = new URL(route.request().url())
      let body: unknown = url.pathname === '/api/canvas/history' ? { messages: [], nextCursor: '' } : url.pathname === '/api/agent/presence' ? { connections: [] } : []
      if (url.pathname === '/api/canvas/send') { const sent = route.request().postDataJSON(); sends.push(sent); body = { ...sent, status: 'queued', createdAt: Date.now() } }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    // A draft keeps its attachments; start from none.
    await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.includes('inbox-draft')) localStorage.removeItem(key) })
    await page.reload()
    await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().currentProject?.name)).toBe('Ambio Canvas Fixture')
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const panel = page.getByRole('complementary', { name: 'Agent inbox' })
    const box = panel.getByRole('textbox', { name: 'Instruction for your agent' })
    const chips = panel.locator('.ambio-inbox__compose .ambio-inbox__chip')

    // A long block of text attaches instead of filling the box; a short one is typed in.
    const log = Array.from({ length: 30 }, (_, i) => `at frame ${i} (renderer.ts:${i + 10})`).join('\n')
    const paste = (text: string | null, image?: boolean, name = 'image.png') => box.evaluate((element, { text, image, name }) => {
      const data = new DataTransfer()
      if (text) data.setData('text/plain', text)
      // A real 2x1 PNG, so its thumbnail draws.
      if (image) data.items.add(new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwHwqZYRwAU7QG/i/m3WkAAAAASUVORK5CYII='), c => c.charCodeAt(0))], name, { type: 'image/png' }))
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, { text, image, name })
    await box.fill('Why does this crash?')
    await paste(log)
    await expect(chips.filter({ hasText: 'Pasted text, 30 lines' })).toHaveCount(1)
    await expect(box).toHaveValue('Why does this crash?')

    // A screenshot on the clipboard is saved and attached, as a thumbnail that opens large.
    await paste(null, true)
    const shot = chips.filter({ hasText: /^Pasted image/ })
    await expect(shot).toHaveCount(1)
    await expect.poll(() => shot.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(2)
    // Remove shows only on hover.
    const remove = shot.getByRole('button', { name: /^Remove Pasted image/ })
    await expect.poll(() => remove.evaluate(button => getComputedStyle(button).opacity)).toBe('0')
    await shot.hover()
    await expect.poll(() => remove.evaluate(button => getComputedStyle(button).opacity)).toBe('1')
    // A second image; the large view steps between them.
    await paste(null, true, 'diagram.png')
    await expect(chips.filter({ hasText: 'diagram.png' })).toHaveCount(1)
    await shot.getByRole('button', { name: /^Pasted image/ }).click()
    const lightbox = page.locator('.ambio-lightbox__frame')
    await expect(lightbox.getByRole('img')).toBeVisible()
    await expect(lightbox).toContainText('1 of 2')
    // The viewer keeps its size from image to image; each image fits inside it.
    const frame = await lightbox.boundingBox()
    await lightbox.getByRole('button', { name: 'Next image' }).click()
    await expect(lightbox).toHaveAttribute('aria-label', 'diagram.png')
    expect(await lightbox.boundingBox()).toEqual(frame)
    await expect(lightbox).toContainText('2 of 2')
    await page.screenshot({ path: 'test-results/attachment-lightbox.png' })
    await page.keyboard.press('ArrowRight')
    await expect(lightbox).toHaveAttribute('aria-label', /^Pasted image/)
    await page.keyboard.press('ArrowLeft')
    await expect(lightbox).toHaveAttribute('aria-label', 'diagram.png')
    await page.keyboard.press('Escape')
    await expect(lightbox).toHaveCount(0)
    await expect(shot).toHaveCount(1)

    // Files from this computer, through the system dialog.
    await app.evaluate(({ dialog }, file) => { (dialog as any).showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, picked)
    await panel.getByRole('button', { name: 'Attach context' }).click()
    await panel.getByRole('dialog', { name: 'Attach context' }).getByRole('button', { name: 'Files…' }).click()
    await expect(chips.filter({ hasText: 'design-notes.md' })).toHaveCount(1)
    await page.screenshot({ path: 'test-results/attachments-from-computer.png' })
    // Beside images, chips stack in a column; the row scrolls sideways.
    const box2 = async (text: string | RegExp) => (await chips.filter({ hasText: text }).boundingBox())!
    const pastedBox = await box2('Pasted text, 30 lines'), notesBox = await box2('design-notes.md')
    expect(Math.abs(pastedBox.x - notesBox.x)).toBeLessThan(1)
    expect(notesBox.y).toBeGreaterThan(pastedBox.y + pastedBox.height - 1)
    expect(await panel.locator('.ambio-inbox__attachments').evaluate(row => getComputedStyle(row).overflowX)).toBe('auto')

    // Sent, they travel as path references; the pasted text and image are files Ambio kept.
    await agentMenu(panel).choose('claude-code')
    await panel.locator('form').getByRole('button', { name: START_STAND_IN }).click()
    await expect.poll(() => sends.length).toBe(1)
    const refs: string[] = JSON.parse(sends[0].selection)
    const paths = refs.filter(ref => ref.startsWith('ambio://path/')).map(ref => decodeURIComponent(/^ambio:\/\/path\/([^?]*)/.exec(ref)![1]))
    expect(paths).toHaveLength(4)
    expect(paths).toContain(picked)
    const pasted = paths.find(item => item.endsWith('.txt'))!
    expect(pasted.startsWith(path.join(appData))).toBe(true)
    expect(fs.readFileSync(pasted, 'utf8')).toBe(log)
    expect(fs.existsSync(paths.find(item => item.endsWith('.png'))!)).toBe(true)
  } finally { await app.close() }
})
