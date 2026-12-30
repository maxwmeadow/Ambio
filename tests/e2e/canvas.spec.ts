import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { captureZoomedControl, paintContrast } from './appearanceContrast'
import { skipAgentGuides, agentMenu } from './agentGuides'
import { standInAgentEnv } from './standInAgent'
import { clipOrthogonalEdge } from '../../src/renderer/canvas/edges/clippedEdgeGeometry'
import { canvasComponentCounts, canvasViewportSettled } from './canvasComponentCounts'
import { canvasScaleFixture } from '../fixtures/canvasScale'
import { dictationWav } from '../../electron/dictation'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page, type Route } from '@playwright/test'
import { appWindow } from './appWindow'
import { closeDrawer, drawer, drawerButton, newConversation, openDrawer, openSession, sessionRow } from './drawers'

let app: ElectronApplication
let page: Page
let e2eHome: string

/**
 * Every run gets its own home folder: the app's project registry, settings
 * and window state are read from there, so the suite neither depends on nor
 * writes to the developer's real ~/.ambio. The fixture project is registered
 * and has a small real folder for the setup screen to browse.
 */
function isolatedHome(): { home: string; root: string } {
  const home = mkdtempSync(join(tmpdir(), 'ambio-e2e-home-'))
  mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true })
  mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
  const root = join(home, 'ambio-e2e')
  for (const dir of ['src/renderer', 'docs', 'electron']) mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, 'package.json'), '{ "name": "ambio-e2e" }\n')
  writeFileSync(join(root, 'ARCHITECTURE.md'), '# Architecture\n\nThe renderer consumes indexed source only.\n')
  writeFileSync(join(root, 'electron.vite.config.ts'), 'export default {}\n')
  writeFileSync(join(root, 'src/renderer/App.tsx'), 'export const App = () => null\n')
  const project = (id: string, name: string, openedAt: number) => ({
    id, name, rootPath: root, ignoredPaths: [], languageOverrides: {},
    layoutPreferences: { zoom: 1, panX: 0, panY: 0 }, openedAt,
  })
  mkdirSync(join(home, '.ambio'), { recursive: true })
  writeFileSync(join(home, '.ambio', 'settings.json'), JSON.stringify({ theme: 'light' }))
  writeFileSync(join(home, '.ambio', 'projects.json'), JSON.stringify([
    project('demo', 'Ambio Canvas Fixture', 2),
    project('fixture-shopfront', 'shopfront', 1),
  ], null, 2))
  return { home, root }
}

async function expectResizeChrome(nodeId: string) {
  const handles = page.locator(`.ambio-node-resizer[data-node-id="${nodeId}"] .ambio-floating-resize-handle`)
  await expect(handles).toHaveCount(8)
  for (const handle of await handles.all()) {
    const hitBox = await handle.boundingBox()
    const visualBox = await handle.locator('rect').first().boundingBox()
    expect(hitBox?.width).toBeCloseTo(18, 0)
    expect(hitBox?.height).toBeCloseTo(18, 0)
    expect(visualBox?.width).toBeCloseTo(8, 0)
    expect(visualBox?.height).toBeCloseTo(8, 0)
  }
  return handles
}

async function revealFileNode(nodeId: string) {
  const node = page.locator(`.react-flow__node[data-id="${nodeId}"]`)
  if (await node.count() === 0) {
    const relPath = await page.evaluate(id => {
      const graphStore = (window as unknown as {
        __ambioGraphStore: { getState: () => { files: Array<{ id: string; relPath: string }> } }
      }).__ambioGraphStore
      return graphStore.getState().files.find(file => file.id === id)?.relPath ?? null
    }, nodeId)
    expect(relPath, `missing E2E file ${nodeId}`).not.toBeNull()
    await page.keyboard.press('ControlOrMeta+K')
    const search = page.getByRole('textbox', { name: 'Search the project' })
    await search.fill(relPath!)
    await page.getByRole('option').first().click()
    await expect(node).toBeAttached()
  }
  const box = await node.boundingBox()
  expect(box).not.toBeNull()
  if (!box) return node
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let index = 0; index < 15; index += 1) {
    if (!await node.evaluate(element => element.classList.contains('ambio-node-hidden'))) break
    await page.mouse.wheel(0, -100)
    await page.waitForTimeout(30)
  }
  await expect(node).not.toHaveClass(/ambio-node-hidden/)
  // Wheel zoom is smoothed with requestAnimationFrame. The semantic class can
  // flip before the camera reaches its target, so interaction measurements
  // must wait for that final frame.
  await page.waitForTimeout(900)
  return node
}

// Tests that send a message need an agent Ambio runs (DECISIONS 2026-11-16).
const SENDS_A_MESSAGE = new Set([
  'a map change the code disagrees with offers the work order that makes it match',
  'the inbox is a conversation: follow-ups stay together and other conversations are a menu away',
  'a message goes as written; /plan asks for a plan first, for that message only',
  '/worktree configures an eligible new conversation',
])
const DICTATION_TEST = 'dictation opens and releases the microphone, preserving the draft on cancellation or silence'
const LIVE_DICTATION_TEST = 'dictation shows words while recording and only commits them on finish'
const INTERRUPTED_DICTATION_TEST = 'dictation outlives a hidden window and another conversation, and closing the panel keeps its words'

test.beforeEach(async ({}, testInfo) => {
  const { ELECTRON_RUN_AS_NODE: _electronRunAsNode, ...env } = process.env
  const isolated = isolatedHome()
  e2eHome = isolated.home
  const args = ['.']
  if ([DICTATION_TEST, LIVE_DICTATION_TEST, INTERRUPTED_DICTATION_TEST].includes(testInfo.title)) {
    const audio = testInfo.title !== DICTATION_TEST
      // The opening of whisper.cpp's JFK sample at the revision in build-dictation.mjs.
      ? join(__dirname, '../fixtures/dictation-jfk.wav')
      : join(isolated.home, 'silence.wav')
    if (testInfo.title === DICTATION_TEST) writeFileSync(audio, dictationWav(new Int16Array(16_000)))
    args.push('--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${audio}%noloop`)
  }
  app = await electron.launch({
    args,
    env: { ...env, ...(SENDS_A_MESSAGE.has(testInfo.title) ? standInAgentEnv() : {}), AMBIO_E2E: '1', AMBIO_E2E_ROOT: isolated.root, HOME: isolated.home, USERPROFILE: isolated.home, APPDATA: join(isolated.home, 'AppData', 'Roaming'), LOCALAPPDATA: join(isolated.home, 'AppData', 'Local') },
  })
  page = await appWindow(app)
  await skipAgentGuides(page)
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.route(/^http:\/\/127\.0\.0\.1:774[34]\//, async route => {
    const url = route.request().url()
    const method = route.request().method()
    const newSheet = {
      id: 'sheet_new', workspaceId: 'demo', name: 'New system', purpose: '', kind: 'structure',
      folder: '', createdBy: 'user', revision: 1, createdAt: 2, updatedAt: 2,
    }
    const body = method === 'POST' && /\/api\/sheets$/.test(url.split('?')[0])
      ? newSheet
      : method === 'POST' && /\/api\/sheets\/[^/]+\/removals$/.test(url.split('?')[0])
      ? {
          sheetId: url.split('/api/sheets/')[1].split('/')[0], nodeId: route.request().postDataJSON().nodeId,
          nodeType: 'file', label: route.request().postDataJSON().nodeId, createdBy: 'user', createdAt: 4, done: false,
        }
      : method === 'DELETE' && url.includes('/removals/')
      ? { restored: true }
      : method === 'POST' && url.includes('/api/sheets/sheet_new/planned-edges')
      ? { id: 'edge_new', sheetId: 'sheet_new', ...route.request().postDataJSON() }
      : url.includes('/api/sheets/sheet_new?')
      ? { sheet: newSheet, elements: [], annotations: [], planned: [], plannedEdges: [] }
      : method === 'POST' && url.includes('/api/sheets/sheet_new/planned')
      ? { ...route.request().postDataJSON(), sheetId: 'sheet_new', status: 'planned', createdAt: 3, updatedAt: 3 }
      : url.includes('/api/sheets/sheet_new/layouts/batch')
      ? { revision: 2, layouts: [] }
      : url.includes('/api/investigation/list?')
      ? {
          investigations: [{
            id: 'inv_checkout',
            name: 'Checkout timeout',
            commit: '9fc31ab4470',
            branch: 'fix/checkout',
            createdAt: 1_720_000_000_000,
            durationMs: 3_250,
            eventCount: 2,
          }],
        }
      : url.includes('/api/investigation/inv_checkout?')
        ? {
            id: 'inv_checkout',
            name: 'Checkout timeout',
            commit: '9fc31ab4470',
            branch: 'fix/checkout',
            createdAt: 1_720_000_000_000,
            durationMs: 3_250,
            events: [
              {
                type: 'investigation:note',
                offsetMs: 0,
                payload: { text: 'Checkout stalls after authorization' },
              },
              {
                type: 'runtime:call',
                offsetMs: 250,
                payload: { fileId: 'file_canvas', symbol: 'authorizePayment' },
              },
            ],
          }
      : url.includes('/api/layout/batch')
      ? { revision: 1, layouts: [] }
      : url.includes('/api/architecture/edits')
      ? { changes: [{ op: 'nest', changed: true, eventIds: [1] }] }
      : url.includes('/api/files/file_canvas/symbols?')
        ? [{
            id: 'symbol_render_canvas',
            fileId: 'file_canvas',
            name: 'renderCanvas',
            kind: 'function',
            lineStart: 3,
            lineEnd: 6,
          }]
      : url.includes('/api/files/file_canvas/source?')
        ? {
            fileId: 'file_canvas',
            relPath: 'src/renderer/canvas/AmbioCanvas.tsx',
            language: 'tsx',
            lineCount: 7,
            content: [
              "import React from 'react'",
              '',
              'export function renderCanvas() {',
              '  const ready = true',
              '  const canvas = <Canvas />',
              '  return ready ? canvas : null',
              '}',
            ].join('\n'),
          }
      : url.includes('/api/files/file_docs/source?')
        ? {
            fileId: 'file_docs',
            relPath: 'docs/ARCHITECTURE.md',
            language: 'markdown',
            lineCount: 3,
            content: '# Architecture\n\nThe renderer consumes indexed source only.',
          }
      : url.includes('/api/sheets/sheet_runtime?')
        ? {
            sheet: {
              id: 'sheet_runtime',
              workspaceId: 'demo',
              name: 'Runtime Draft',
              purpose: 'Focused runtime architecture',
              kind: 'structure',
              folder: '',
              createdBy: 'user',
              revision: 1,
              createdAt: 1,
              updatedAt: 1,
            },
            elements: [],
            annotations: [],
            planned: [],
            plannedEdges: [],
          }
      : url.includes('/api/sheets?workspace=')
        ? [{
            id: 'sheet_runtime',
            workspaceId: 'demo',
            name: 'Runtime Draft',
            purpose: 'Focused runtime architecture',
            kind: 'structure',
            folder: '',
            createdBy: 'user',
            revision: 1,
            createdAt: 1,
            updatedAt: 1,
          }]
      : url.includes('/api/registry/services')
        ? {
            categories: [],
            services: [
              {
                id: 'aws/rds',
                name: 'Amazon RDS',
                category: 'database',
                subtype: 'relational',
                provider: 'aws',
                brand: { icon: '', color: '#d58b2d' },
              },
              {
                id: 'openai/api',
                name: 'OpenAI API',
                category: 'llm',
                provider: 'openai',
                brand: { icon: '', color: '#4f8b79' },
              },
            ],
          }
      : url.includes('/api/canvas/history')
        ? { messages: [], nextCursor: '', availableCount: 0 }
        : []
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  // Reload after routing so even the fixture's initial layout persistence is
  // deterministic and cannot race a refused localhost request.
  await page.evaluate(() => {
    localStorage.removeItem('ambio:inbox-draft:demo')
    localStorage.removeItem('ambio:inbox-draft:demo:pending')
    localStorage.removeItem('ambio:inbox-draft:demo:sheet')
    localStorage.removeItem('ambio:inbox-draft:demo:investigation')
  })
  await page.reload()
  // Wait for the registered fixture before inspecting its canvas.
  await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore?.getState().currentProject?.name)).toBe('Ambio Canvas Fixture')
  await expect(page.locator('.ambio-toolbar')).toBeVisible()
  await expect(page.locator('.react-flow__node').first()).toBeVisible()
  await expect(page.locator('.ambio-canvas-minimap')).toBeVisible()
  // Initial sheet chrome and fitView animations run for 500ms and 400ms.
  // Measure interactions only after both have reached their authored frame.
  await expect(page.locator('.layout-transition')).toHaveCount(0)
  // The map rests at its starting view until the opening fit is asked for.
  await expect.poll(() => page.locator('.react-flow__viewport').first().evaluate(element => new DOMMatrix(getComputedStyle(element).transform).e)).not.toBe(0)
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
})

test.afterEach(async () => {
  await app?.close()
  if (e2eHome) rmSync(e2eHome, { recursive: true, force: true })
})

/** The canvas zoom, read from React Flow's viewport transform. */
const canvasZoom = () => page.locator('.react-flow__viewport')
  .evaluate(element => new DOMMatrix(getComputedStyle(element).transform).a)

test('renders the deterministic Floor baseline', async () => {
  // The picture is of a 1224px map: the window less a 176px rail when it was taken.
  await page.setViewportSize({ width: 1224 + 250, height: 900 })
  await page.reload()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  await expect(page.locator('.react-flow')).toHaveScreenshot('floor-baseline.png', {
    stylePath: join(__dirname, 'floor-baseline.css'),
  })
})

test('theme repaints the workbench and the Floor together and keeps the view and selection', async ({}, info) => {
  await page.emulateMedia({ colorScheme: null })
  const canvas = page.locator('.react-flow').first()
  const board = canvas.locator('.react-flow__background')
  const viewport = canvas.locator('.react-flow__viewport')
  const node = canvas.locator('.react-flow__node').filter({ visible: true }).first()
  await node.click()
  await expect(canvas.locator('.react-flow__node.selected')).toHaveCount(1)
  const selected = canvas.locator('.react-flow__node.selected')
  const id = await selected.getAttribute('data-id')
  const camera = await viewport.evaluate(element => getComputedStyle(element).transform)
  const boardPaint = () => board.evaluate(element => {
    const { backgroundColor, backgroundImage } = getComputedStyle(element)
    return { backgroundColor, backgroundImage }
  })
  const artwork = () => viewport.locator('.ambio-system-backdrop > path:first-child, .ambio-shape-backdrop-path').evaluateAll(paths =>
    paths.map(path => {
      const { fill, stroke } = getComputedStyle(path)
      return { fill, stroke }
    }))
  const oldBoard = await boardPaint()
  const oldArtwork = await artwork()
  expect(oldArtwork.length).toBeGreaterThan(0)
  const rail = page.getByRole('complementary', { name: 'Drawings' })
  const oldRail = await rail.evaluate(element => getComputedStyle(element).backgroundColor)
  const selectedElement = await selected.elementHandle()
  await page.evaluate(() => window.ambio.setSettings({ theme: 'dark' }))
  await expect(rail).not.toHaveCSS('background-color', oldRail)
  // The charcoal drafting board (global.css, Canvas material).
  await expect(board).toHaveCSS('background-color', 'rgb(28, 28, 28)')
  expect(await artwork()).not.toEqual(oldArtwork)
  await expect(selected).toHaveAttribute('data-id', id!)
  expect(await selected.evaluate((element, previous) => element === previous, selectedElement)).toBe(true)
  expect(await viewport.evaluate(element => getComputedStyle(element).transform)).toBe(camera)
  await canvas.screenshot({ path: info.outputPath('floor-dark.png'), animations: 'disabled' })
  await page.emulateMedia({ forcedColors: 'active' })
  await expect(board).toHaveCSS('background-image', 'none')
  await expect(selected).toHaveAttribute('data-id', id!)
  await page.emulateMedia({ forcedColors: null })
  await page.evaluate(() => window.ambio.setSettings({ theme: 'light' }))
  expect(await boardPaint()).toEqual(oldBoard)
  expect(await artwork()).toEqual(oldArtwork)
  await expect(rail).toHaveCSS('background-color', oldRail)
})

test('dark workbench labels, depth ruler and Fit stay legible at 150 percent interface zoom', async ({}, info) => {
  await page.emulateMedia({ colorScheme: null, reducedMotion: 'reduce' })
  await page.evaluate(() => window.ambio.setSettings({ theme: 'dark', uiZoom: 1.5 }))
  const drawings = page.getByRole('complementary', { name: 'Drawings' })
  const controls = page.getByRole('group', { name: 'Canvas view' })
  const fader = controls.locator('.ambio-canvas-view__fader')
  const track = controls.locator('.ambio-canvas-view__rail')
  const mark = controls.locator('.ambio-canvas-view__tick:visible').first()
  const fit = controls.getByRole('button', { name: 'Fit view' })
  const depth = controls.getByRole('slider', { name: 'Canvas nesting depth' })
  const infraTab = drawerButton(page, 'Infrastructure')
  await expect(controls).toHaveCSS('color-scheme', 'light dark')

  expect(await paintContrast(drawings.locator('.ambio-sheet-rail__section-label').first(), drawings)).toBeGreaterThanOrEqual(4.5)
  const floor = drawings.getByRole('button', { name: /The Floor/ })
  expect(await paintContrast(floor)).toBeGreaterThanOrEqual(4.5)
  expect(await paintContrast(fit)).toBeGreaterThanOrEqual(4.5)
  expect(await paintContrast(fader, fader, 'box-shadow')).toBeGreaterThanOrEqual(3)
  expect(await paintContrast(track, fader, 'background-color', '::before')).toBeGreaterThanOrEqual(3)
  expect(await paintContrast(mark, fader, 'background-color')).toBeGreaterThanOrEqual(3)

  await captureZoomedControl(page, drawings, info.outputPath('Drawings-150.png'))
  await closeDrawer(page)
  await captureZoomedControl(page, page.locator('.ambio-map-workspace').getByRole('group', { name: 'Left sidebar' }), info.outputPath('Drawer-closed-150.png'))
  await infraTab.click()
  const infrastructure = page.getByRole('complementary', { name: 'Infrastructure', exact: true })
  const row = infrastructure.locator('.ambio-infra-sidebar__row').first()
  await expect(row).toBeVisible()
  expect(await paintContrast(row.locator('.ambio-infra-sidebar__name'), infrastructure)).toBeGreaterThanOrEqual(4.5)
  await captureZoomedControl(page, infrastructure, info.outputPath('Infrastructure-panel-150.png'))
  await openDrawer(page, 'Drawings')

  await captureZoomedControl(page, controls, info.outputPath('Depth-and-Fit-Auto-150.png'))
  await depth.press('ArrowDown')
  await expect(depth).toHaveAttribute('aria-valuetext', 'Level 0 (top level)')
  await captureZoomedControl(page, controls, info.outputPath('Depth-and-Fit-manual-150.png'))
  await depth.press('Home')
  const file = await revealFileNode('file_canvas')
  await captureZoomedControl(page, file, info.outputPath('Floor-file-detail-150.png'))
  await page.screenshot({ path: info.outputPath('Workbench-and-map-150.png') })
})

test('the left drawer slides away with the canvas edge while its buttons stay where they are', async () => {
  const workbench = page.locator('.ambio-project-workbench')
  const canvas = page.locator('[data-ambio-canvas]').first()
  const drawings = drawerButton(page, 'Drawings')
  const infraButton = drawerButton(page, 'Infrastructure')
  const floor = page.locator('.ambio-sheet-rail').getByRole('button', { name: /The Floor/ })
  await openDrawer(page, 'Drawings')
  const canvasFrame = () => canvas.evaluate(element => {
    const { left, width } = element.getBoundingClientRect()
    const viewport = element.querySelector('.react-flow__viewport')!
    const transform = new DOMMatrixReadOnly(getComputedStyle(viewport).transform)
    return { left, width, center: (width / 2 - transform.e) / transform.a, zoom: transform.a }
  })
  const left = (await page.locator('.ambio-workspace').boundingBox())!.x
  const initial = await canvasFrame()
  expect(initial.left).toBe(left + 250)
  const places = async () => Promise.all([drawings.boundingBox(), drawerButton(page, 'Sessions').boundingBox(), infraButton.boundingBox()])
  const buttons = await places()

  await drawings.focus()
  await page.keyboard.press('Enter')
  const closing = await workbench.evaluateHandle(element => {
    const animation = element.getAnimations().find(
      animation => animation instanceof CSSTransition && animation.transitionProperty === '--drawer-inset',
    )!
    animation.pause()
    animation.currentTime = Number(animation.effect!.getComputedTiming().duration) / 2
    return animation
  })
  const middle = await canvasFrame()
  expect(middle.left).toBeGreaterThan(left + 5)
  expect(middle.left).toBeLessThan(initial.left - 5)
  expect(middle.left + middle.width).toBeCloseTo(initial.left + initial.width, 0)
  expect(await places()).toEqual(buttons)
  await expect(drawings).toBeFocused()
  await expect(drawings).toHaveAttribute('aria-expanded', 'false')
  await expect(floor).toHaveCount(0)
  await closing.evaluate(animation => animation.finish())
  await closing.dispose()
  await expect.poll(async () => (await canvasFrame()).left).toBe(left)
  await expect.poll(async () => {
    const frame = await canvasFrame()
    return Math.round(Math.abs(frame.center - initial.center) * frame.zoom)
  }).toBe(0)
  expect((await canvasFrame()).zoom).toBe(initial.zoom)
  expect(await places()).toEqual(buttons)

  // One open at a time: another button swaps what the drawer shows without moving the map.
  await infraButton.click()
  await expect(drawer(page, 'Infrastructure')).toBeVisible()
  await expect.poll(async () => (await canvasFrame()).left).toBe(initial.left)
  expect(await drawer(page, 'Infrastructure').getByRole('heading', { name: 'Infrastructure', exact: true })
    .evaluate(heading => heading.scrollWidth <= heading.clientWidth), 'the longest name fits').toBe(true)
  await drawings.click()
  await expect(drawer(page, 'Drawings')).toBeVisible()
  await expect(drawer(page, 'Infrastructure')).toHaveCount(0)
  await expect(infraButton).toHaveAttribute('aria-expanded', 'false')
  await expect(floor).toBeVisible()
  expect((await canvasFrame()).left).toBe(initial.left)
  expect(await places()).toEqual(buttons)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await drawings.click()
  expect((await canvasFrame()).left).toBe(left)
  await page.reload()
  await expect(drawings).toBeVisible()
  await expect(infraButton).toBeVisible()
  expect((await canvasFrame()).left).toBe(left)

  await drawings.click()
  await drawer(page, 'Drawings').getByRole('button', { name: 'Runtime Draft', exact: true }).click()
  await expect(canvas).toHaveAttribute('data-active-sheet', 'sheet_runtime')
  const palette = canvas.locator('.ambio-sheet-palette')
  await expect(palette).toBeVisible()
  await drawings.click()
  const plate = (await page.locator('.ambio-map-workspace').getByRole('group', { name: 'Left sidebar' }).boundingBox())!
  expect((await palette.boundingBox())!.y).toBeGreaterThan(plate.y + plate.height)
  await drawings.click()
  await expect(canvas).toHaveAttribute('data-active-sheet', 'sheet_runtime')
})

test('keeps the same map point centered as the right sidebar stack changes width', async () => {
  const canvas = page.locator('[data-ambio-canvas]').first()
  const frame = () => canvas.evaluate(element => {
    const { width, height } = element.getBoundingClientRect()
    const viewport = element.querySelector('.react-flow__viewport')!
    const transform = new DOMMatrixReadOnly(getComputedStyle(viewport).transform)
    return { width, x: (width / 2 - transform.e) / transform.a,
      y: (height / 2 - transform.f) / transform.a, zoom: transform.a }
  })
  const before = await frame()
  const expectSameView = async (widthMatches: (width: number) => boolean) => {
    await expect.poll(async () => {
      const view = await frame()
      return {
        unexpectedWidth: widthMatches(view.width) ? null : { before: before.width, now: view.width }, zoom: view.zoom,
        horizontalOffset: Math.round(Math.abs(view.x - before.x) * view.zoom),
        verticalOffset: Math.round(Math.abs(view.y - before.y) * view.zoom),
      }
    }).toEqual({ unexpectedWidth: null, zoom: before.zoom, horizontalOffset: 0, verticalOffset: 0 })
  }

  const messageAgent = page.getByRole('button', { name: 'Message agent', exact: true })
  const agent = page.getByRole('complementary', { name: 'Agent inbox' })
  const opening = await messageAgent.evaluateHandle(async button => {
    const workbench = button.closest('.ambio-project-workbench')!
    const animation = new Promise<Animation>(resolve => {
      const observer = new MutationObserver(() => {
        const transition = workbench.getAnimations().find(item => item instanceof CSSTransition &&
          item.transitionProperty === '--workbench-agent-visible-width')
        if (transition) { observer.disconnect(); transition.pause(); resolve(transition) }
      })
      observer.observe(workbench, { attributeFilter: ['style'] })
    })
    ;(button as HTMLElement).click()
    return animation
  })
  await opening.evaluate(animation => {
    animation.currentTime = Number(animation.effect!.getComputedTiming().duration) / 2
  })
  await expectSameView(width => width < before.width - 50)
  const midway = await frame()
  // Release the script-seeked fill before exercising a real closing animation.
  await opening.evaluate(animation => animation.finish())
  await opening.dispose()
  await expectSameView(width => width < midway.width - 5)

  const opened = await frame()
  const handle = (await agent.getByRole('separator', { name: 'Resize the agent panel' }).boundingBox())!
  const resizeY = handle.y + handle.height / 2
  await page.mouse.move(handle.x + handle.width / 2, resizeY)
  await page.mouse.down()
  await page.mouse.move(handle.x - 60, resizeY)
  await page.mouse.up()
  await expectSameView(width => width < opened.width)
  const resized = await frame()

  const terminal = page.getByRole('button', { name: 'Terminal', exact: true })
  await terminal.click()
  await expect(page.getByRole('complementary', { name: 'Terminal', exact: true })).toBeVisible()
  await expect(agent).toBeVisible()
  await expectSameView(width => width < resized.width)
  await expect.poll(() => page.locator('.ambio-project-workbench').evaluate(element =>
    element.getAnimations().filter(animation => animation instanceof CSSTransition).length,
  )).toBe(0)

  const drawings = page.getByRole('complementary', { name: 'Drawings' })
  const stacked = await frame()
  const rightSidebars = page.locator('.ambio-workbench-sidebars')
  // The drawer's room goes back to the panels it squeezed first, then to the
  // map, whose controls stay clear of the closed drawer's buttons.
  const squeezed = (await rightSidebars.boundingBox())!.width
  await closeDrawer(page)
  await expect.poll(async () => (await rightSidebars.boundingBox())!.width).toBeGreaterThan(squeezed)
  await expectSameView(width => width >= stacked.width)
  const plate = (await page.locator('.ambio-map-workspace').getByRole('group', { name: 'Left sidebar' }).boundingBox())!
  for (const selector of ['.ambio-canvas-minimap', '.ambio-canvas-view']) {
    const box = (await page.locator(selector).first().boundingBox())!
    expect(box.x >= plate.x + plate.width || box.y >= plate.y + plate.height, selector).toBe(true)
  }
  await openDrawer(page, 'Drawings')
  await expectSameView(width => width === stacked.width)

  await page.getByRole('button', { name: 'Code', exact: true }).click()
  await expect(canvas).toBeHidden()
  await terminal.click()
  await expect(page.getByRole('complementary', { name: 'Terminal', exact: true })).toBeHidden()
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await expectSameView(width => width === resized.width)
  await messageAgent.click()
  await expectSameView(width => width === before.width)

  // The Floor keeps its framing if the sidebar changes while a sheet is active.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await drawings.getByRole('button', { name: 'Runtime Draft', exact: true }).click()
  await expect(canvas).toHaveAttribute('data-active-sheet', /.+/)
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  await messageAgent.click()
  await expect(agent).toBeVisible()
  await expect.poll(async () => (await frame()).width).toBe(resized.width)
  await drawings.getByRole('button', { name: /The Floor/ }).click()
  await expectSameView(width => width === resized.width)
  await agent.getByRole('button', { name: 'Close agent inbox' }).click()
  await expectSameView(width => width === before.width)
})

test('infrastructure properties lead with service details and open their source', async () => {
  await openDrawer(page, 'Infrastructure')
  await page.evaluate(() => {
    const store = (window as any).__ambioGraphStore
    const state = store.getState()
    store.setState({
      infraDetailsWorkspaceId: 'demo',
      infraNodes: [...state.infraNodes, {
        id: 'dynamo', workspaceId: 'demo', name: 'Amazon DynamoDB', category: 'database', service: 'aws/dynamodb',
        provider: 'aws', status: 'confirmed', detectedBy: { evidence: [{ signal: 'import', ref: 'boto3' }] },
      }],
      infraContents: [{
        id: 'orders', workspaceId: 'demo', infraId: 'dynamo', kind: 'table', name: 'Orders', source: 'parser',
        detail: { partitionKey: 'customerId (string)', sortKey: 'placedAt (number)' },
        evidence: 'src/renderer/canvas/AmbioCanvas.tsx:3',
      }],
      infraRequirements: [{ id: 'env', infraId: 'dynamo', name: 'ORDERS_TABLE', kind: 'env', present: false }],
      dependencies: [...state.dependencies, {
        id: 'writes-orders', workspaceId: 'demo', dst: 'dynamo', dstType: 'infra', src: 'file_canvas', srcType: 'file',
        dependencyType: 'WRITES', targetItem: 'Orders', status: 'confirmed',
      }],
    })
  })
  await page.locator('[data-infra-row="dynamo"]').click()
  // The box that writes the table is outlined and the rest dims; no lines.
  await expect(page.locator('[data-ambio-canvas][data-infra-focus]')).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => {
    const styles = [...document.querySelectorAll<HTMLElement>('.react-flow__node[data-id]')].map(node => getComputedStyle(node))
    return {
      outlined: styles.filter(style => style.outlineStyle === 'solid' && style.opacity === '1').length,
      dimmed: styles.filter(style => Number(style.opacity) < 0.5).length > 0,
    }
  })).toEqual({ outlined: 1, dimmed: true })
  await expect(page.locator('.ambio-infra-links svg')).toHaveCount(0)
  const panel = page.getByRole('complementary', { name: 'Infrastructure properties' })
  await expect(panel.getByRole('heading', { name: 'Tables', exact: true })).toBeVisible()
  await expect(panel.getByText('customerId (string), placedAt (number)', { exact: true })).toBeVisible()
  await expect(panel.getByText('1 writer', { exact: true })).toBeVisible()
  await expect(panel.getByText('ORDERS_TABLE', { exact: true })).toBeHidden()
  await expect(panel.getByText('boto3', { exact: true })).toBeHidden()
  const subtitle = panel.getByRole('textbox', { name: 'Subtitle' })
  await expect(subtitle).toBeHidden()
  await panel.getByText('Resource settings', { exact: true }).click()
  await expect(subtitle).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Reads or writes its data (1)' })).toBeHidden()
  await panel.getByText('Code relationships', { exact: true }).click()
  await expect(panel.getByRole('heading', { name: 'Reads or writes its data (1)' })).toBeVisible()
  const source = panel.getByRole('button', { name: 'src/renderer/canvas/AmbioCanvas.tsx:3' })
  await expect(source).toBeHidden()
  await panel.locator('summary').getByText('Orders', { exact: true }).click()
  await expect(panel.getByText('customerId (string)', { exact: true })).toBeVisible()
  await expect(panel.getByText('placedAt (number)', { exact: true })).toBeVisible()
  await source.click()
  const editor = page.getByRole('region', { name: 'src/renderer/canvas/AmbioCanvas.tsx in src/renderer/canvas/AmbioCanvas.tsx' })
  await expect(editor.locator('.source-preview-line-highlighted')).toHaveCount(1)
})

test('a host an agent planned shows what to set up, and a developer corrects and confirms it', async () => {
  const sections = [{
    kind: 'variable', title: 'Variables to set', item: 'variable', fields: [
      { key: 'purpose', label: 'What it is for', type: 'text', layer: 'type' },
      { key: 'pointsTo', label: 'Points to', type: 'text', layer: 'type' },
      { key: 'secret', label: 'Secret', type: 'boolean', layer: 'type' },
    ],
  }]
  const fields = [
    { key: 'platform.deploys', label: 'What triggers a deploy', type: 'text', group: 'Settings', layer: 'type' },
    { key: 'platform.region', label: 'Region', type: 'text', group: 'Settings', layer: 'type' },
    { key: 'railway/platform.project', label: 'Railway project', type: 'text', group: 'Provider', layer: 'service' },
  ]
  const plan = {
    infraId: 'railway-record', field: 'platform.deploys', environment: 'staging', revision: 1, value: 'Push to main',
    state: 'planned', author: 'codex', source: 'agent', updatedAt: 1780000000000,
  }
  const entries = [plan]
  const settingWrites: unknown[] = []
  const itemWrites: unknown[] = []
  await page.route(/\/api\/infra\/railway-record\/record\?/, async route => {
    const request = route.request()
    if (request.method() === 'POST') {
      const { items } = request.postDataJSON()
      settingWrites.push(...items)
      entries.unshift({ ...plan, ...items[0], revision: 2, source: 'user', author: 'You' })
      await route.fulfill({ json: { sections, fields, entries: [entries[0]] } })
      return
    }
    const history = new URL(request.url()).searchParams.has('history')
    await route.fulfill({ json: { sections, fields, entries: history ? entries : [entries[0]] } })
  })
  await page.route(/\/api\/infra\/railway-record\/contents$/, async route => {
    itemWrites.push(route.request().postDataJSON())
    await route.fulfill({ json: { items: [] } })
  })
  await openDrawer(page, 'Infrastructure')
  await page.evaluate(() => {
    const store = (window as any).__ambioGraphStore
    const state = store.getState()
    store.setState({
      infraDetailsWorkspaceId: 'demo',
      infraNodes: [...state.infraNodes, {
        id: 'railway-record', workspaceId: 'demo', name: 'Railway', category: 'platform', provider: 'railway',
        service: 'railway/platform', status: 'confirmed',
      }],
      infraContents: [{
        id: 'mongo-uri', workspaceId: 'demo', infraId: 'railway-record', kind: 'variable', name: 'MONGODB_URI', source: 'agent',
        detail: { purpose: 'Connects the API to its database', pointsTo: 'MongoDB', _by: { purpose: 'codex', pointsTo: 'codex' } },
      }],
    })
  })
  await page.locator('[data-infra-row="railway-record"]').click()
  const panel = page.getByRole('complementary', { name: 'Infrastructure properties' })

  // What every host has: the variables to set, filled by the agent.
  const variables = panel.getByRole('region', { name: 'Variables to set' })
  await variables.locator('summary').getByText('MONGODB_URI', { exact: true }).click()
  await expect(variables.locator('dd').filter({ hasText: 'Connects the API to its database' })).toContainText('by codex')
  await variables.getByRole('button', { name: 'Edit MONGODB_URI' }).click()
  await variables.getByRole('combobox', { name: 'Secret', exact: true }).click()
  await page.getByRole('option', { name: 'Yes', exact: true }).click()
  await variables.getByRole('textbox', { name: 'Points to', exact: true }).fill('')
  await variables.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => itemWrites).toEqual([{
    workspaceId: 'demo', source: 'user',
    items: [{ kind: 'variable', name: 'MONGODB_URI', detail: { pointsTo: null, secret: true } }],
  }])

  // The type's settings: the agent's plan, and what nobody has written yet.
  const settings = panel.getByRole('region', { name: 'Settings', exact: true })
  await expect(settings.getByText('staging, planned by codex')).toBeVisible()
  await expect(settings.getByRole('button', { name: 'Record Region' })).toBeVisible()
  await settings.getByRole('button', { name: 'Edit What triggers a deploy for staging' }).click()
  await expect(settings.getByRole('textbox', { name: 'What triggers a deploy', exact: true })).toHaveValue('Push to main')
  await settings.getByRole('combobox', { name: 'Status', exact: true }).click()
  await page.getByRole('option', { name: 'Confirmed', exact: true }).click()
  await settings.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(settings.getByText('staging, confirmed by you')).toBeVisible()
  expect(settingWrites).toEqual([{
    field: 'platform.deploys', environment: 'staging', revision: 1, value: 'Push to main', state: 'confirmed',
  }])

  // What the provider adds on top of the type.
  await expect(panel.getByRole('region', { name: 'Provider', exact: true }).getByRole('button', { name: 'Record Railway project' })).toBeVisible()
  await panel.getByText('History of settings', { exact: true }).click()
  await expect(panel.getByText('staging, planned by codex')).toBeVisible()
})

test('a host holding nothing stays in the sidebar until it is shown on the map', async () => {
  const before = await page.evaluate(() => {
    const store = (window as any).__ambioGraphStore
    const state = store.getState()
    const host = (id: string, name: string, service: string) => ({
      id, workspaceId: state.currentProject.id, name, infraType: '', category: 'platform', provider: '', service, subtype: '',
      status: 'confirmed', detectedBy: {}, positionX: 0, positionY: 0,
    })
    const saved = { infraNodes: state.infraNodes, floorLayouts: state.floorLayouts, infraDetailsWorkspaceId: state.infraDetailsWorkspaceId, shownHostIds: state.shownHostIds }
    const daemon = state.floorLayouts.find((row: any) => row.nodeId === 'sys_daemon')
    store.setState({
      infraDetailsWorkspaceId: state.currentProject.id,
      infraNodes: [...state.infraNodes, host('host_full', 'Functions host', 'aws/lambda'), host('host_empty', 'Edge host', 'aws/cloudfront'),
        { ...host('host_gateway', 'Request router', 'aws/api-gateway'), subtype: 'gateway' }],
      // The daemon system runs on one host; nothing runs on the other.
      floorLayouts: [
        ...state.floorLayouts.filter((row: any) => row.nodeId !== 'sys_daemon'),
        { ...daemon, parentNodeId: 'host_full', parentNodeType: 'infra', containmentKind: 'hosted_by', positionX: 20, positionY: 60 },
        { ...daemon, nodeId: 'host_full', nodeType: 'infra', parentNodeId: null, parentNodeType: null, containmentKind: 'root', width: daemon.width + 40, height: daemon.height + 100 },
        { ...daemon, nodeId: 'host_empty', nodeType: 'infra', parentNodeId: null, parentNodeType: null, containmentKind: 'root', positionX: daemon.positionX + 60, positionY: daemon.positionY + 60 },
      ],
    })
    return saved
  })
  await openDrawer(page, 'Infrastructure')
  const sidebar = page.getByRole('complementary', { name: 'Infrastructure', exact: true })
  const full = page.locator('.react-flow__node[data-id="host_full"]')
  const empty = page.locator('.react-flow__node[data-id="host_empty"]')
  await expect(full).toBeVisible()
  await expect(empty).toHaveCount(0)
  const row = sidebar.locator('.ambio-infra-sidebar__item').filter({ hasText: 'Edge host' })
  await expect(row).toContainText('not on the map')
  // A gateway routes requests and holds nothing: it is a service, never a frame.
  const gatewayRow = sidebar.locator('.ambio-infra-sidebar__item').filter({ hasText: 'Request router' })
  await expect(gatewayRow).toContainText('Gateway, nothing connected')
  await expect(gatewayRow.getByRole('button', { name: /^Show / })).toHaveCount(0)
  await expect(page.locator('.react-flow__node[data-id="host_gateway"]')).toHaveCount(0)
  await sidebar.screenshot({ path: 'test-results/infra-sidebar-hosts.png' })
  await expect(sidebar.locator('.ambio-infra-sidebar__item').filter({ hasText: 'Functions host' })).toContainText('1 hosted item')
  // Choosing a host frames it in the canvas the sidebar leaves showing.
  await sidebar.locator('[data-infra-row="host_full"]').click()
  // Where it lands, after Properties has opened and the camera is still.
  await page.waitForTimeout(1500)
  const [frame, side, canvas] = await Promise.all([full.boundingBox(), sidebar.boundingBox(), page.locator('[data-ambio-canvas]').first().boundingBox()])
  expect(frame!.x).toBeGreaterThanOrEqual(side!.x + side!.width)
  expect(frame!.x + frame!.width).toBeLessThanOrEqual(canvas!.x + canvas!.width)
  await sidebar.locator('[data-infra-row="host_full"]').click()
  // Choosing the row also opened Properties; later tests expect it closed.
  await page.evaluate(() => (window as any).__ambioGraphStore.getState().setInspectedNode(null))
  await expect(page.locator('.ambio-detail-panel')).toHaveCount(0)
  await row.getByRole('button', { name: 'Show Edge host on map' }).click()
  await expect(row).toContainText('empty on the map')
  await expect(empty).toBeVisible()
  // Put the fixture back for the tests that follow.
  // A Set does not survive the trip through the page.
  await page.evaluate(saved => (window as any).__ambioGraphStore.setState({ ...saved, shownHostIds: new Set() }), before)
  await expect(full).toHaveCount(0)
  await openDrawer(page, 'Drawings')
})

test('systems a map saved on top of each other are moved apart and saved that way', async () => {
  const before = await page.evaluate(() => {
    const store = (window as any).__ambioGraphStore
    const rows = store.getState().floorLayouts
    const canvas = rows.find((row: any) => row.nodeId === 'sys_canvas')
    store.setState({ floorLayouts: rows.map((row: any) => row.nodeId === 'sys_daemon' ? { ...row, positionX: canvas.positionX + 40, positionY: canvas.positionY + 40, placedBy: 'auto' } : row) })
    return rows
  })
  const overlapping = () => page.evaluate(() => {
    const roots = (window as any).__ambioGraphStore.getState().floorLayouts.filter((row: any) => !row.parentNodeId && row.nodeType === 'system')
    return roots.flatMap((a: any, index: number) => roots.slice(index + 1).filter((b: any) =>
      a.positionX + a.width * a.scale > b.positionX + 0.5 && b.positionX + b.width * b.scale > a.positionX + 0.5 &&
      a.positionY + a.height * a.scale > b.positionY + 0.5 && b.positionY + b.height * b.scale > a.positionY + 0.5).map((b: any) => `${a.nodeId} ${b.nodeId}`))
  })
  await expect.poll(overlapping).toEqual([])
  await page.evaluate(floorLayouts => (window as any).__ambioGraphStore.setState({ floorLayouts }), before)
})

test('a drop on a closed system lands in it, not in a system folded away inside it', async () => {
  const parentOf = (id: string) => page.evaluate(nodeId => {
    const store = (window as any).__ambioGraphStore.getState()
    const row = store.floorLayouts.find((layout: any) => layout.nodeId === nodeId)
    return row ? row.parentNodeId : store.systems.find((system: any) => system.id === nodeId)?.parentId ?? null
  }, id)
  expect(await parentOf('sys_nodes')).toBe('sys_canvas')
  expect(await parentOf('sys_daemon')).toBeNull()
  const layoutsBefore = await page.evaluate(() => (window as any).__ambioGraphStore.getState().floorLayouts)
  const depth = page.getByRole('slider', { name: 'Canvas nesting depth' })
  const child = page.locator('.react-flow__node[data-id="sys_nodes"]')
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  // Where the folded-away system is, measured while it is shown.
  await depth.press('ArrowDown')
  await depth.press('ArrowDown')
  await expect(child).toBeVisible()
  const hiddenAt = (await child.boundingBox())!
  await depth.press('ArrowUp')
  await expect(depth).toHaveAttribute('aria-valuetext', 'Level 0 (top level)')
  await expect(child).toHaveCount(0)
  const from = (await page.locator('.react-flow__node[data-id="sys_daemon"]').boundingBox())!
  const to = { x: hiddenAt.x + hiddenAt.width / 2, y: hiddenAt.y + hiddenAt.height / 2 }
  await page.mouse.move(from.x + 14, from.y + 14)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 8 })
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.mouse.up()
  await expect.poll(() => parentOf('sys_daemon')).toBe('sys_canvas')
  // Put it back for the tests that follow, once the drop has finished
  // arriving: until then it writes where it landed.
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  await expect(async () => {
    await page.evaluate(floorLayouts => (window as any).__ambioGraphStore.setState({ floorLayouts }), layoutsBefore)
    await page.waitForTimeout(150)
    expect(await parentOf('sys_daemon')).toBeNull()
  }).toPass({ timeout: 8000 })
  await depth.press('Home')
  await expect(depth).toHaveAttribute('aria-valuetext', 'Auto (follow zoom)')
})

test('steps through canvas nesting without moving the camera', async () => {
  const depth = page.getByRole('slider', { name: 'Canvas nesting depth' })
  const viewport = page.locator('.react-flow__viewport')
  const nested = page.locator('.react-flow__node[data-id="sys_nodes"]')
  const leaf = page.locator('.react-flow__node[data-id="file_systemnode"]')
  // Read the camera once the opening fit has landed, not on its way there.
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const camera = await viewport.getAttribute('style')
  const minimap = (await page.locator('.ambio-canvas-minimap').boundingBox())!
  const slider = (await depth.boundingBox())!
  expect(slider.x + slider.width).toBeLessThan(minimap.x)
  await expect(depth).toHaveAttribute('aria-valuetext', 'Auto (follow zoom)')
  await depth.press('ArrowDown')
  await expect(depth).toHaveAttribute('aria-valuetext', 'Level 0 (top level)')
  await expect(nested).toHaveCount(0)
  await depth.press('ArrowDown')
  await expect(depth).toHaveAttribute('aria-valuetext', 'Level 1')
  await expect(nested).toBeVisible()
  await expect(leaf).toHaveCount(0)
  await expect(depth).toHaveValue('1')
  await depth.click({ position: { x: slider.width / 2, y: slider.height - 4 } })
  await expect(depth).toHaveAttribute('aria-valuetext', 'Level 2')
  await expect(leaf).toBeVisible()
  await expect(viewport).toHaveAttribute('style', camera!)
  await depth.press('Home')
  await expect(depth).toHaveAttribute('aria-valuetext', 'Auto (follow zoom)')
})

test('navigates the canvas from the minimap in lasso mode', async () => {
  const canvas = page.locator('.react-flow')
  const minimap = canvas.locator('.ambio-canvas-minimap')
  const svg = minimap.locator('svg')
  const frame = () => canvas.evaluate(element => {
    const { width, height } = element.getBoundingClientRect()
    const viewport = element.querySelector('.react-flow__viewport')!
    const transform = new DOMMatrixReadOnly(getComputedStyle(viewport).transform)
    return { width, zoom: transform.a, x: (width / 2 - transform.e) / transform.a,
      y: (height / 2 - transform.f) / transform.a }
  })
  const pointAt = (x: number, y: number, toScreen = false) => svg.evaluate((element, point) => {
    const matrix = (element as SVGSVGElement).getScreenCTM()!
    const result = new DOMPoint(point.x, point.y).matrixTransform(point.toScreen ? matrix : matrix.inverse())
    return { x: result.x, y: result.y }
  }, { x, y, toScreen })
  const expectCenter = async (point: { x: number; y: number }, zoom: number) => {
    await expect.poll(async () => {
      const view = await frame()
      return Math.hypot(view.x - point.x, view.y - point.y) * zoom
    }).toBeLessThan(0.5)
    await expect.poll(canvasZoom).toBeCloseTo(zoom, 5)
  }

  await page.getByRole('button', { name: 'Lasso Select' }).click()
  const box = (await minimap.boundingBox())!
  const click = { x: Math.round(box.x + box.width * 0.7), y: Math.round(box.y + box.height * 0.4) }
  const initialZoom = await canvasZoom()
  const clickTarget = await pointAt(click.x, click.y)
  await page.mouse.click(click.x, click.y)
  await expectCenter(clickTarget, initialZoom)

  const wheel = { x: Math.round(box.x + box.width * 0.58), y: Math.round(box.y + box.height * 0.56) }
  await page.mouse.move(wheel.x, wheel.y)
  const zoomTarget = await pointAt(wheel.x, wheel.y)
  await page.mouse.wheel(0, -100)
  await expectCenter(zoomTarget, initialZoom * 1.15)

  const zoomOut = { x: wheel.x - 20, y: wheel.y + 9 }
  const zoomOutTarget = await pointAt(zoomOut.x, zoomOut.y)
  await svg.evaluate(async (element, point) => {
    const scroll = () => element.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, deltaY: 100,
    }))
    scroll()
    await new Promise(requestAnimationFrame)
    scroll()
  }, zoomOut)
  await expectCenter(zoomOutTarget, initialZoom / 1.15)

  const before = await frame()
  const start = await pointAt(before.x + before.width / before.zoom * 0.1, before.y, true)
  const startX = Math.round(start.x), startY = Math.round(start.y)
  const grabPoint = await pointAt(startX, startY)
  const outsideX = Math.round(box.x - 24), outsideY = startY + 10
  const endPoint = await pointAt(outsideX, outsideY)
  const dragTarget = { x: before.x + endPoint.x - grabPoint.x, y: before.y + endPoint.y - grabPoint.y }
  const viewBox = await svg.getAttribute('viewBox')
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(outsideX, outsideY, { steps: 8 })
  await expect(minimap).toHaveAttribute('data-dragging', 'true')
  await expect(svg).toHaveAttribute('viewBox', viewBox!)
  await expectCenter(dragTarget, before.zoom)
  await page.mouse.up()
  await expect(minimap).not.toHaveAttribute('data-dragging', 'true')
  await expectCenter(dragTarget, before.zoom)
  await expect(canvas.locator('.react-flow__selection')).toHaveCount(0)
  await expect(canvas.locator('.react-flow__node.selected')).toHaveCount(0)

  await minimap.press('ArrowRight')
  await expectCenter({ x: dragTarget.x + before.width / before.zoom * 0.2, y: dragTarget.y }, before.zoom)
})

test('scrolls equally spaced depth ticks and commits only the destination of a fast flick', async () => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const snapshot = canvasScaleFixture({ entities: 210, visibleSystems: 30, depth: 30 })
  await page.evaluate(value => (window as any).__ambioGraphStore.getState().applySnapshot(value), snapshot)
  const controls = page.getByRole('group', { name: 'Canvas view' })
  const depth = controls.getByRole('slider', { name: 'Canvas nesting depth' })
  const thumb = controls.locator('.ambio-canvas-view__thumb')
  const ticks = controls.locator('.ambio-canvas-view__tick:not([hidden])')
  await expect(depth).toHaveAttribute('max', '30')
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const rail = (await controls.locator('.ambio-canvas-view__rail').boundingBox())!
  const y = rail.y + rail.height / 2
  const x = rail.x + rail.width / 2
  await depth.press('Home')
  await depth.press('PageDown')
  await depth.press('ArrowDown')
  await expect(thumb).toHaveText('L5')
  const tickPositions = () => ticks.evaluateAll(elements => elements.map(tick => tick.getBoundingClientRect().top))
  const centered = () => ticks.evaluateAll(elements => elements.some(tick => new DOMMatrix(getComputedStyle(tick).transform).f === 0))
  await expect.poll(centered).toBe(true)
  const initialTicks = await tickPositions()
  expect(initialTicks).toHaveLength(7)
  expect(initialTicks[1] - initialTicks[0]).toBeCloseTo(17, 1)
  const visibilityPasses = () => page.evaluate(() => (window as any).__ambioPerfMetrics.zoomVisibilityPasses)
  const before = await visibilityPasses()

  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 6)
  await expect.poll(async () => (await tickPositions())[0]).toBeCloseTo(initialTicks[0] - 6, 1)
  await expect(depth).toHaveAttribute('aria-valuetext', 'Level 5')
  expect(await visibilityPasses()).toBe(before)
  await page.mouse.up()
  await expect.poll(centered).toBe(true)
  expect(await tickPositions()).toEqual(initialTicks)

  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 17, { steps: 8 })
  await expect(depth).toHaveAttribute('aria-valuetext', 'Level 6')
  await page.mouse.up()
  await expect.poll(centered).toBe(true)
  await expect.poll(visibilityPasses).toBe(before + 1)

  await page.mouse.move(x, y + 26)
  await page.mouse.down()
  await page.mouse.move(x, y - 85)
  const duringFlick = await depth.evaluate(element => ({
    applied: (element as HTMLInputElement).value,
    preview: element.parentElement!.querySelector('.ambio-canvas-view__thumb')!.textContent,
  }))
  expect(duringFlick.applied).toBe('6')
  expect(duringFlick.preview).not.toBe('L6')
  await page.mouse.up()
  await expect.poll(async () => Number(await depth.inputValue())).toBeGreaterThanOrEqual(13)
  await expect.poll(visibilityPasses).toBe(before + 2)

  await page.mouse.move(x, y)
  const prior = Number(await depth.inputValue())
  await page.mouse.wheel(0, -100)
  await expect(depth).toHaveValue(String(prior - 1))
  for (let index = 0; index < 3; index++) {
    await depth.dispatchEvent('wheel', { deltaY: 8, bubbles: true, cancelable: true })
  }
  await expect(depth).toHaveValue(String(prior))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await depth.press('End')
  await expect(thumb).toHaveText('L30')
  expect(await centered()).toBe(true)
  const badgeY = async () => {
    const box = (await thumb.boundingBox())!
    return box.y + box.height / 2 - rail.y
  }
  expect(await badgeY()).toBeCloseTo(rail.height - 10, 1)
  await depth.press('Home')
  await expect(thumb).toHaveText('Auto')
  expect(await badgeY()).toBeCloseTo(10, 1)
  const visibleTickPositions = async () => (await tickPositions()).filter(y => y >= rail.y && y < rail.y + rail.height)
  const startTicks = await visibleTickPositions()
  await depth.click({ position: { x: rail.width / 2, y: 27 } })
  await expect(thumb).toHaveText('L0')
  expect(await badgeY()).toBeCloseTo(27, 1)
  expect(await visibleTickPositions()).toEqual(startTicks)
  const fit = controls.getByRole('button', { name: 'Fit view' })
  const minimap = (await page.locator('.ambio-canvas-minimap').boundingBox())!
  const frame = (await controls.boundingBox())!
  expect(frame.height).toBeCloseTo(minimap.height, 1)
  expect(frame.y).toBeCloseTo(minimap.y, 1)
  await expect(fit).toBeVisible()
})

test('shows a locked Auto-only depth slider on an empty map until nested items appear', async () => {
  await page.evaluate(() => (window as any).__ambioGraphStore.getState().applySnapshot({
    workspaceId: 'demo',
    systems: [],
    files: [],
    dependencies: [],
    infraNodes: [],
    floorLayouts: [],
  }))
  const controls = page.getByRole('group', { name: 'Canvas view' })
  const fader = controls.locator('.ambio-canvas-view__fader')
  const depth = controls.getByRole('slider', { name: 'Canvas nesting depth' })
  const thumb = controls.locator('.ambio-canvas-view__thumb')
  await expect(fader).toBeVisible()
  await expect(fader).toHaveAttribute('data-locked', 'true')
  await expect(depth).toBeDisabled()
  await expect(depth).toHaveAttribute('min', '-1')
  await expect(depth).toHaveAttribute('max', '-1')
  await expect(depth).toHaveValue('-1')
  await expect(depth).toHaveAttribute('aria-valuetext', 'Auto (follow zoom)')
  await expect(thumb).toHaveText('Auto')

  const box = (await fader.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 6, { steps: 4 })
  await page.mouse.up()
  await page.mouse.wheel(0, 120)
  await expect(depth).toHaveValue('-1')
  await expect(thumb).toHaveText('Auto')

  const nested = canvasScaleFixture({ entities: 12, visibleSystems: 3, depth: 2 })
  await page.evaluate(value => (window as any).__ambioGraphStore.getState().applySnapshot(value), nested)
  await expect(fader).toHaveAttribute('data-locked', 'false')
  await expect(depth).toBeEnabled()
  await expect(depth).toHaveAttribute('max', '2')
  await depth.press('ArrowDown')
  await expect(depth).toHaveAttribute('aria-valuetext', 'Level 0 (top level)')
})

test('keeps distant subtrees out of Flow when revealing loaded nesting', async () => {
  const snapshot = canvasScaleFixture({ entities: 7000, visibleSystems: 3, depth: 3 })
  await page.evaluate(value => (window as any).__ambioGraphStore.getState().applySnapshot(value), snapshot)
  const depth = page.getByRole('slider', { name: 'Canvas nesting depth' })
  await expect(depth).toHaveAttribute('max', '3')
  await page.keyboard.press('ControlOrMeta+K')
  const search = page.getByRole('textbox', { name: 'Search the project' })
  await search.fill('Scale System 0')
  await page.getByRole('option').first().click()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const viewport = page.locator('.react-flow__viewport')
  const camera = await viewport.getAttribute('style')
  await depth.press('End')
  await expect(page.locator('.react-flow__node[data-id="scale-system-2"]')).toBeVisible()
  await expect(page.locator('.react-flow__node[data-id="scale-file-12"]')).toBeVisible()
  await expect(page.locator('.react-flow__node[data-id="scale-system-99"]')).toHaveCount(0)
  await expect.poll(() => page.evaluate(canvasComponentCounts)).toMatchObject({ canonicalNodes: 7000, minimapWrappers: 0 })
  await expect.poll(async () => (await page.evaluate(canvasComponentCounts)).flowNodes).toBeLessThanOrEqual(21)
  await expect(viewport).toHaveAttribute('style', camera!)
})

test('an agent\'s pointer stays one size on screen, on the file it works on, at any zoom', async ({}, testInfo) => {
  test.setTimeout(90000)
  const snapshot = canvasScaleFixture({ entities: 21, visibleSystems: 3, depth: 3 })
  const target = snapshot.files[12]
  await page.evaluate(value => (window as any).__ambioGraphStore.getState().applySnapshot(value), snapshot)
  const depth = page.getByRole('slider', { name: 'Canvas nesting depth' })
  await expect(depth).toHaveAttribute('max', '3')
  await depth.press('End')
  await expect(depth).toHaveValue('3')
  await page.keyboard.press('ControlOrMeta+K')
  await page.getByRole('textbox', { name: 'Search the project' }).fill('module-12.ts')
  await page.getByRole('option').first().click()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })

  const file = page.locator(`.react-flow__node[data-id="${target.id}"]`)
  const tag = page.getByRole('button', { name: /^Claude(, .+)?: Reading module-12\.ts$/ })
  const viewport = page.locator('.react-flow__viewport')
  const zoom = () => viewport.evaluate(element => new DOMMatrix(getComputedStyle(element).transform).a)
  const measure = async () => (await file.boundingBox())!.width
  const read = (itemId: string) => page.evaluate(({ path, itemId }) => (window as any).__ambioGraphStore.getState().applyAgentFileStep({
    workspaceId: 'demo', threadId: 'activity-scale-test', agent: 'claude-code', at: Date.now(), itemId, phase: 'running', targets: [{ path, operation: 'read' }],
  }), { path: target.path, itemId })
  const nudge = async (key: '+' | '-') => {
    const before = await zoom()
    await page.keyboard.press(key === '+' ? 'ControlOrMeta+=' : 'ControlOrMeta+-')
    await expect.poll(zoom).not.toBe(before)
    await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  }

  await expect(file).toBeVisible()
  for (let attempt = 0; await measure() < 165 && attempt < 12; attempt++) await nudge('+')
  await read('close')
  await expect(tag).toBeVisible()
  // The card shows its own name, so the label does not say it again.
  await expect(tag).toHaveText('Reading', { useInnerText: true })
  // The pointer settles on the card it reads.
  const card = (await file.boundingBox())!
  await expect.poll(async () => {
    const dot = (await page.locator('.ambio-agent-cursor__pointer').boundingBox())!
    return dot.x > card.x && dot.x < card.x + card.width && dot.y > card.y && dot.y < card.y + card.height
  }).toBe(true)
  // A new cursor pops in where it is; measure it once it has arrived.
  await expect(page.locator('.ambio-agent-cursor')).toHaveCSS('opacity', '1')
  const close = (await tag.boundingBox())!
  expect(close.height).toBeGreaterThan(16)
  expect(close.height).toBeLessThan(26)
  await page.screenshot({ path: testInfo.outputPath('agent-cursor-close.png') })

  for (let attempt = 0; await measure() >= 72 && attempt < 12; attempt++) await nudge('-')
  await read('overview')
  await expect(tag).toBeVisible()
  expect(Math.abs((await tag.boundingBox())!.height - close.height)).toBeLessThan(1.5)
  await page.screenshot({ path: testInfo.outputPath('agent-cursor-overview.png') })

  const bounds = (await file.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  for (let attempt = 0; attempt < 35; attempt++) await page.mouse.wheel(0, 100)
  await expect.poll(zoom).toBeCloseTo(0.02, 3)
  await read('min-zoom')
  // Too small to read there: now the label says which file.
  await expect(tag).toHaveText(/^Reading module-12\.ts/, { useInnerText: true })
  await expect(tag).toBeVisible()
  expect(await measure()).toBeLessThan(10)
  await expect(depth).toHaveValue('3')

  // When the turn ends the pointer says so where it is, and leaves.
  await page.evaluate(() => (window as any).__ambioGraphStore.getState().applyAgentFileStep({
    workspaceId: 'demo', threadId: 'activity-scale-test', agent: 'claude-code', at: Date.now(), itemId: 'end', targets: [], ended: true,
  }))
  await expect(page.getByRole('button', { name: /^Claude(, .+)?: Done$/ })).toBeVisible()
  await expect(page.locator('.ambio-agent-cursor')).toHaveCount(0, { timeout: 5000 })

  await page.evaluate(id => (window as any).__ambioGraphStore.getState().applyDbPatch({ type: 'file:deleted', payload: { id } }), target.id)
  // No label on the card: the pointer says what an agent did.
  await expect(file.locator('.ambio-living-file-telemetry__badge')).toHaveCount(0)
  await expect(file.locator('.ambio-living-file-telemetry__border')).toHaveCSS('box-shadow', 'none')
})

test('work inside a closed system is pointed at there, several files are one stop, and an agent off screen waits at the edge', async ({}, testInfo) => {
  test.setTimeout(90000)
  const snapshot = canvasScaleFixture({ entities: 21, visibleSystems: 3, depth: 3 })
  await page.evaluate(value => (window as any).__ambioGraphStore.getState().applySnapshot(value), snapshot)
  const depth = page.getByRole('slider', { name: 'Canvas nesting depth' })
  await depth.fill('1')
  await expect(depth).toHaveValue('1')
  await page.keyboard.press('ControlOrMeta+0')
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const read = (indexes: number[], itemId: string) => page.evaluate(({ paths, itemId }) => (window as any).__ambioGraphStore.getState().applyAgentFileStep({
    workspaceId: 'demo', threadId: 'hidden-reads', agent: 'codex', at: Date.now(), itemId, phase: 'running', targets: paths.map(path => ({ path, operation: 'read' })),
  }), { paths: indexes.map(index => snapshot.files[index].path), itemId })
  const cursor = page.locator('.ambio-agent-cursor'), tag = page.getByRole('button', { name: /^Codex(, .+)?: / })

  // Two systems deep and closed: the label names the file the map does not show.
  await read([12], 'first')
  await expect(tag).toHaveText('Reading module-12.ts')
  await page.waitForTimeout(1200)
  // Three at once are one stop, and pointing at the label lists them.
  await read([13, 14, 15], 'second')
  await expect(tag).toHaveText(/^Reading [34] files/)
  await expect(cursor).toHaveCount(1)
  await tag.hover()
  const details = cursor.locator('.ambio-agent-cursor__more')
  await expect(details).toContainText('module-14.ts')
  await expect(details).toContainText('Reading module-12.ts')
  const box = (await details.boundingBox())!, layer = (await page.locator('.ambio-agent-cursors').boundingBox())!
  expect(box.x >= layer.x && box.y >= layer.y && box.x + box.width <= layer.x + layer.width && box.y + box.height <= layer.y + layer.height).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('agent-pointer-details.png') })
  await page.mouse.move(5, 5)
  await expect(details).toBeHidden()

  const viewport = page.locator('.react-flow__viewport')
  const camera = () => viewport.getAttribute('style')
  const canvas = (await page.locator('[data-ambio-canvas]').first().boundingBox())!
  // Drag empty canvas near an edge, clear of the systems in the middle.
  const x = canvas.x + 60, y = canvas.y + canvas.height * 0.72
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + canvas.width * 0.9, y, { steps: 8 })
  await page.mouse.up()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })

  // Off screen: its label waits at that edge. Clicking it goes there.
  await expect(cursor).toHaveAttribute('data-edge', 'right')
  await page.screenshot({ path: testInfo.outputPath('agent-pointer-edge.png') })
  const away = await camera()
  await tag.click()
  await expect.poll(camera).not.toBe(away)
  await expect(cursor).not.toHaveAttribute('data-edge', /./)
})

test('a fast agent stays at each stop long enough to read', async () => {
  const snapshot = canvasScaleFixture({ entities: 21, visibleSystems: 3, depth: 3 })
  await page.evaluate(value => (window as any).__ambioGraphStore.getState().applySnapshot(value), snapshot)
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  // Every phrase its label shows, and for how long.
  await page.evaluate(() => {
    const said: Array<[string, number]> = [];
    (window as any).__said = said
    const watch = () => {
      const now = Object.values<any>((window as any).__ambioGraphStore.getState().agentCursors)[0]
      const words = now && `${now.lead} ${now.rest}`
      if (words && said.at(-1)?.[0] !== words) said.push([words, performance.now()])
      requestAnimationFrame(watch)
    }
    watch()
  })
  for (const index of [12, 3, 5, 7, 9]) {
    await page.evaluate(({ path, index }) => (window as any).__ambioGraphStore.getState().applyAgentFileStep({
      workspaceId: 'demo', threadId: 'in-order', agent: 'codex', at: Date.now(), itemId: `s${index}`, targets: [{ path, operation: 'edit' }],
    }), { path: snapshot.files[index].path, index })
    await page.waitForTimeout(200)
  }
  await page.waitForTimeout(3000)
  const said: Array<[string, number]> = (await page.evaluate(() => (window as any).__said)).filter(([words]: [string]) => words.startsWith('Editing'))
  expect(said[0][0]).toBe('Editing module-12.ts')
  // Never more than a stop behind, and nothing it changed is left out.
  expect(said.length).toBeLessThanOrEqual(4)
  for (let index = 1; index < said.length; index++) expect(said[index][1] - said[index - 1][1]).toBeGreaterThan(850)
  expect(await page.evaluate(() => Object.values<any>((window as any).__ambioGraphStore.getState().agentCursors)[0].changed.length)).toBe(5)
})

test('panning the map never moves a pointer that has not been anywhere yet', async () => {
  await page.evaluate(() => (window as any).__ambioGraphStore.getState().applyAgentFileStep({
    workspaceId: 'demo', threadId: 'still', agent: 'codex', at: Date.now(), itemId: 'th', targets: [], thinking: true,
  }))
  const pointer = page.locator('.ambio-agent-cursor__pointer')
  await expect(page.locator('.ambio-agent-cursor')).toHaveAttribute('data-placed', 'true')
  await page.waitForTimeout(500)
  // On the screen's own pixels: between two, its words and logo are smeared over both.
  const off = await page.locator('.ambio-agent-cursor').evaluate(el => { const { left, top } = el.getBoundingClientRect(); return [left, top].map(at => Math.abs(at * devicePixelRatio - Math.round(at * devicePixelRatio))) })
  expect(Math.max(...off)).toBeLessThan(0.01)
  const before = (await pointer.boundingBox())!
  const canvas = (await page.locator('[data-ambio-canvas]').first().boundingBox())!
  // Round and round, as with WASD held.
  const x = canvas.x + 60, y = canvas.y + canvas.height * 0.8
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (const [dx, dy] of [[120, 0], [120, -80], [0, -80], [0, 0], [80, 40]]) await page.mouse.move(x + dx, y + dy, { steps: 6 })
  const during = (await pointer.boundingBox())!
  await page.mouse.up()
  expect(Math.abs(during.x - before.x) + Math.abs(during.y - before.y)).toBeLessThan(2)
})

test('arrow keys pan the focused canvas and leave focused controls alone', async () => {
  const canvas = page.getByRole('group', { name: 'Map canvas', exact: true })
  const pane = canvas.locator('.react-flow__pane')
  const camera = () => canvas.locator('.react-flow__viewport').evaluate(element => {
    const transform = new DOMMatrixReadOnly(getComputedStyle(element).transform)
    return { x: transform.e, y: transform.f, zoom: transform.a }
  })
  const empty = await pane.evaluate(element => {
    const box = element.getBoundingClientRect()
    for (const y of [box.top + 20, box.bottom - 20]) {
      for (const x of [box.left + 20, box.left + box.width / 2]) {
        if (document.elementFromPoint(x, y) === element) return { x, y }
      }
    }
    throw new Error('No exposed canvas pane to click')
  })
  await page.mouse.click(empty.x, empty.y)
  await page.getByRole('button', { name: 'Lasso Select' }).hover()
  await expect(canvas).toBeFocused()

  const before = await camera()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await camera()).x).toBeLessThan(before.x)
  expect(await camera()).toMatchObject({ y: before.y, zoom: before.zoom })
  await page.keyboard.down('ArrowUp')
  await expect.poll(async () => (await camera()).y).toBeGreaterThan(before.y + 8)
  await page.keyboard.up('ArrowUp')

  const afterPan = await camera()
  const depth = page.getByRole('slider', { name: 'Canvas nesting depth' })
  await depth.press('ArrowDown')
  await expect(depth).toHaveValue('0')
  expect(await camera()).toEqual(afterPan)
})

test('WASD follows pointer ownership through stationary overlays and ignores text editing', async () => {
  const canvas = page.locator('[data-ambio-canvas]').first()
  const viewport = canvas.locator('.react-flow__viewport')
  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  const point = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
  await page.mouse.move(point.x, point.y)
  const before = await viewport.getAttribute('style')
  await page.keyboard.down('d')
  await expect.poll(() => viewport.getAttribute('style')).not.toBe(before)
  // A nested surface appearing beneath a stationary pointer takes ownership.
  await page.evaluate(point => {
    const overlay = document.createElement('div')
    overlay.id = 'wasd-scope-probe'
    overlay.setAttribute('data-ambio-canvas', 'test-overlay')
    Object.assign(overlay.style, { position: 'fixed', left: `${point.x - 50}px`, top: `${point.y - 50}px`,
      width: '100px', height: '100px', background: '#fff', zIndex: '2147483647' })
    document.body.append(overlay)
  }, point)
  await page.waitForTimeout(100)
  const occluded = await viewport.getAttribute('style')
  await page.waitForTimeout(100)
  expect(await viewport.getAttribute('style')).toBe(occluded)
  await page.evaluate(() => document.getElementById('wasd-scope-probe')!.remove())
  await expect.poll(() => viewport.getAttribute('style')).not.toBe(occluded)
  await page.keyboard.up('d')
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.id = 'wasd-editor-probe'
    document.body.append(input)
    input.focus()
  })
  const editing = await viewport.getAttribute('style')
  await page.keyboard.down('d'); await page.waitForTimeout(100); await page.keyboard.up('d')
  expect(await viewport.getAttribute('style')).toBe(editing)
  await page.evaluate(() => document.getElementById('wasd-editor-probe')!.remove())
})

test('clipped dashed routes preserve browser rasterization at ordinary and extreme zoom', async () => {
  const cases = [0.02, 0.5, 1, 2, 100].flatMap(zoom => [true, false].map(nonScaling => {
    const points = [{ x: -157, y: 50 }, { x: 100, y: 50 }, { x: 100, y: 400 },
      { x: 200, y: 400 }, { x: 200, y: 50 }, { x: 220, y: 50 }].map(p => ({ x: p.x / zoom, y: p.y / zoom }))
    const path = points.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join('')
    const parts = clipOrthogonalEdge(points, { x: -64 / zoom, y: -64 / zoom, width: 384 / zoom, height: 256 / zoom })
    return { zoom, nonScaling, path, parts }
  }))
  for (const c of cases) {
    await page.evaluate(c => {
      const common = `fill="none" stroke="black" stroke-width="${c.nonScaling ? 2 : 2 / c.zoom}" stroke-dasharray="${c.nonScaling ? '6 4' : `${6 / c.zoom} ${4 / c.zoom}`}" ${c.nonScaling ? 'vector-effect="non-scaling-stroke"' : ''}`
      // Match React Flow's HTML camera transform and overflow-visible SVG,
      // rather than testing only an SVG-internal transform.
      const wrap = (content: string) => `<div style="width:100%;height:100%;transform:scale(${c.zoom});transform-origin:0 0"><svg width="256" height="128" style="overflow:visible">${content}</svg></div>`
      const host = document.createElement('div'); host.dataset.edgeParityHost = 'true'
      const base = 'position:fixed;top:20px;width:256px;height:128px;overflow:hidden;background:white;z-index:2147483000;pointer-events:none'
      host.innerHTML = `<div data-edge-raster="original" style="${base};left:20px">${wrap(`<path d="${c.path}" ${common}/>` )}</div>` +
        `<div data-edge-raster="clipped" style="${base};left:300px">${wrap(c.parts.map(p => `<path d="${p.path}" ${common} stroke-dashoffset="${p.startLength}"/>`).join(''))}</div>`
      document.body.append(host)
    }, c)
    try {
      const original = await page.locator('[data-edge-raster="original"]').screenshot()
      const clipped = await page.locator('[data-edge-raster="clipped"]').screenshot()
      const difference = await app.evaluate(({ nativeImage }, images) => {
        const a = nativeImage.createFromBuffer(Buffer.from(images.original, 'base64')).toBitmap()
        const b = nativeImage.createFromBuffer(Buffer.from(images.clipped, 'base64')).toBitmap()
        if (a.length !== b.length) return { maximum: 255, changed: -1 }
        let maximum = 0, changed = 0
        for (let i = 0; i < a.length; i++) {
          const difference = Math.abs(a[i] - b[i])
          // Chromium 140's Skia anti-aliases where a split path's dashes meet up to
          // 2 levels apart (of 255): not visible, and not a change in the route.
          maximum = Math.max(maximum, difference); changed += Number(difference > 2)
        }
        return { maximum, changed }
      }, { original: original.toString('base64'), clipped: clipped.toString('base64') })
      expect(difference.changed, JSON.stringify({ zoom: c.zoom, nonScaling: c.nonScaling, ...difference })).toBe(0)
    } finally {
      await page.evaluate(() => document.querySelector('[data-edge-parity-host]')?.remove())
    }
  }
})

test('autofits complete system names while their contents are covered', async () => {
  const longName = 'Longitudinal Tracking and Trend Persistence'
  const targetId = await page.evaluate(name => {
    const graphStore = (window as any).__ambioGraphStore
    const state = graphStore.getState()
    const target = state.systems.find((system: any) => system.parentId == null) ?? state.systems[0]
    graphStore.getState().applySnapshot({
      workspaceId: state.currentProject.id,
      systems: state.systems.map((system: any) => system.id === target.id
        ? { ...system, name }
        : system),
      files: state.files,
      infraNodes: state.infraNodes,
      dependencies: state.dependencies,
      floorLayouts: state.floorLayouts,
    })
    return target.id
  }, longName)
  const node = page.locator(`.react-flow__node[data-id="${targetId}"]`)
  await expect(node.getByText(longName, { exact: true }).first()).toBeVisible()
  const titles = await node.getByText(longName, { exact: true }).evaluateAll(elements =>
    elements.map(element => {
      const parent = element.parentElement!
      const elementRect = element.getBoundingClientRect()
      const parentRect = parent.getBoundingClientRect()
      const parentStyle = getComputedStyle(parent)
      return {
        parentZIndex: parentStyle.zIndex,
        textOverflow: getComputedStyle(element).textOverflow,
        textWidth: elementRect.width,
        availableWidth: parentRect.width
          - Number.parseFloat(parentStyle.paddingLeft)
          - Number.parseFloat(parentStyle.paddingRight),
      }
    }),
  )
  const covered = titles.find(title => title.parentZIndex === '15')
  expect(covered).toBeDefined()
  expect(covered!.textOverflow).not.toBe('ellipsis')
  expect(covered!.textWidth).toBeLessThanOrEqual(covered!.availableWidth + 1)
})

test('defers and virtualizes an 805-file fresh-project overview', async () => {
  const fixture = await page.evaluate(() => {
    const graphStore = (window as any).__ambioGraphStore
    const state = graphStore.getState()
    const baseProject = state.currentProject
    const fileTemplate = state.files[0]
    const systemTemplate = state.systems[0]
    const files = Array.from({ length: 805 }, (_, index) => ({
      ...fileTemplate,
      id: `perf-file-${index}`,
      rootId: 'perf-root',
      relPath: `src/group-${index % 24}/file-${index}.ts`,
      path: `src/group-${index % 24}/file-${index}.ts`,
      systemId: null,
      positionX: 0,
      positionY: 0,
    }))
    const systems = Array.from({ length: 24 }, (_, index) => ({
      ...systemTemplate,
      id: `perf-system-${index}`,
      workspaceId: 'perf-large',
      name: `Group ${index}`,
      parentId: null,
      positionX: 0,
      positionY: 0,
    }))

    state.setCurrentProject({ ...baseProject, id: 'perf-large', name: 'Large Fixture' })
    state.beginIndexing()
    state.applySnapshot({ systems: [], files, infraNodes: [], dependencies: [], floorLayouts: [] })
    return { systems, files }
  })

  // Files no one has placed wait in Unsorted, so nothing is drawn until they have systems.
  await expect(page.getByRole('button', { name: 'Unsorted files' })).toContainText('805')
  await expect(page.locator('.react-flow__node')).toHaveCount(0)

  await page.evaluate(({ systems, files }) => {
    const state = (window as any).__ambioGraphStore.getState()
    state.applyClassification({
      systems,
      files: files.map((file: any, index: number) => ({
        ...file,
        systemId: `perf-system-${index % systems.length}`,
      })),
      infraNodes: [],
      dependencies: [],
      floorLayouts: [],
    })
  }, fixture)

  await expect(page.getByRole('status')).toHaveCount(0)
  await expect(page.locator('.react-flow__node[data-id="perf-system-0"]')).toBeVisible()
  await expect.poll(() => page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    return state.files.length
  })).toBe(805)
  await expect.poll(() => page.locator('.react-flow__node').count()).toBeLessThanOrEqual(24)
  await expect.poll(canvasZoom).toBeLessThanOrEqual(0.12)

  const depth = page.getByRole('slider', { name: 'Canvas nesting depth' })
  const before = await page.evaluate(() => ({ ...(window as any).__ambioPerfMetrics }))
  if (process.env.AMBIO_PERF_PROFILE) await depth.evaluate(slider => {
    slider.addEventListener('keydown', () => {
      const frames: number[] = []
      const sampleState = { frames, running: true, start: performance.now() }
      Object.assign(window, { __depthProfile: sampleState })
      let previous = sampleState.start
      const sample = (time: number) => {
        frames.push(time - previous)
        previous = time
        if (sampleState.running) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }, { once: true })
  })
  await depth.press('End')
  await expect(depth).toHaveAttribute('aria-valuetext', 'Level 1')
  await expect(page.locator('.react-flow__node-file')).toHaveCount(805, { timeout: 15_000 })
  const revealed = await page.evaluate(() => ({ ...(window as any).__ambioPerfMetrics }))
  expect(revealed.maxBudgetBatch).toBeLessThanOrEqual(6)
  expect(revealed.maxShellBatch).toBeGreaterThan(0)
  expect(revealed.maxShellBatch).toBeLessThanOrEqual(12)
  expect(revealed.symbolFetches).toBe(before.symbolFetches)
  if (process.env.AMBIO_PERF_PROFILE) {
    const timing = await page.evaluate(() => {
      const profile = (window as any).__depthProfile
      profile.running = false
      const frames = (profile.frames as number[]).sort((a, b) => a - b)
      return { p95: frames[Math.floor(frames.length * .95)], p99: frames[Math.floor(frames.length * .99)], max: frames.at(-1), revealMs: performance.now() - profile.start }
    })
    console.log('NESTING_PROFILE', JSON.stringify({ ...timing, ...(await page.evaluate(canvasComponentCounts)) }))
  }
  await depth.press('Home')
  await expect.poll(() => page.locator('.react-flow__node-file').count()).toBe(0)
})

test('keeps repeated hidden-node flows above every canvas node without clearing the scene', async () => {
  const pageErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const baselineNodeCount = await page.locator('.react-flow__node').count()
  const visibleNodeCount = () => page.locator('.react-flow__node').evaluateAll(nodes =>
    nodes.filter(node => {
      const rect = node.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && Number(getComputedStyle(node).opacity) > 0.1
    }).length
  )
  const baselineVisibleNodeCount = await visibleNodeCount()

  // The demo graph deliberately leaves child positions at (0, 0) for the
  // layout engine. Give this same-system pair distinct authored geometry so
  // the regression exercises a real path as well as the inspection handoff.
  await page.evaluate(() => {
    const graphStore = (window as unknown as {
      __ambioGraphStore: {
        getState: () => {
          files: Array<Record<string, unknown>>
          applyDbPatch: (patch: unknown) => void
        }
      }
    }).__ambioGraphStore
    const state = graphStore.getState()
    for (const [id, positionX, positionY] of [
      ['file_systemnode', 48, 72],
      ['file_filenode', 344, 196],
    ] as const) {
      const file = state.files.find(candidate => candidate.id === id)
      if (!file) throw new Error(`missing E2E living geometry for ${id}`)
      state.applyDbPatch({
        type: 'file:updated',
        payload: {
          file: { ...file, positionX, positionY },
          change: 'updated',
          animate: false,
        },
      })
    }
  })

  const emitUpdate = async (traceId: string, lineCount: number) => {
    await page.evaluate(({ traceId, lineCount }) => {
      const graphStore = (window as unknown as {
        __ambioGraphStore: {
          getState: () => {
            files: Array<Record<string, unknown>>
            applyDbPatch: (patch: unknown) => void
          }
        }
      }).__ambioGraphStore
      const state = graphStore.getState()
      const file = state.files.find(candidate => candidate.id === 'file_systemnode')
      if (!file) throw new Error('missing E2E living target')
      state.applyDbPatch({
        type: 'file:updated',
        payload: {
          file: { ...file, lineCount },
          change: 'updated',
          animate: true,
          traceId,
        },
      })
      state.applyDbPatch({
        type: 'relationship:changed',
        payload: {
          src: 'file_filenode',
          dst: 'file_systemnode',
          originId: 'file_systemnode',
          relationship: 'IMPORTS',
          change: 'added',
        },
      })
    }, { traceId, lineCount })
  }

  const assertQuietChange = async (traceId: string) => {
    // Both files sit inside the same collapsed system. A changed connection
    // draws nothing by itself (contract, Changed connections), and no card pops off the system: cards belong to an agent's cursor. The
    // system's own edge says something inside changed.
    await expect(page.locator('.ambio-living-inspection-layer').first()).toBeVisible()
    await expect(
      page.locator('.react-flow__node[data-id="file_systemnode"] .ambio-living-file-signal'),
    ).toHaveCount(0)
    await expect.poll(() => page.locator('.react-flow__node').count()).toBeGreaterThanOrEqual(baselineNodeCount)
    await expect(page.getByText('This view hit an error and stopped drawing.')).toHaveCount(0)
    expect(pageErrors, `page errors after ${traceId}`).toEqual([])
  }

  await emitUpdate('E2E-LIVING-1', 156)
  await assertQuietChange('E2E-LIVING-1')
  const continuousInspectionLayer = page.locator('.ambio-living-inspection-layer').first()
  await expect(continuousInspectionLayer).toBeVisible()
  await continuousInspectionLayer.evaluate(element => {
    element.setAttribute('data-choreography-instance', 'origin-window')
  })
  await expect(continuousInspectionLayer).toHaveAttribute(
    'data-choreography-instance',
    'origin-window',
  )
  await expect(page.locator('.react-flow')).toBeVisible()

  await emitUpdate('E2E-LIVING-2', 155)
  await assertQuietChange('E2E-LIVING-2')
  await expect(page.locator('.react-flow')).toBeVisible()
  await expect.poll(() => page.locator('.react-flow__node').count()).toBe(baselineNodeCount)

  // Simulate a delayed JavaScript expiry timer. CSS animations may finish
  // independently, but an active signal must never go blank or leave its
  // inspection system visually empty while state is still active.
  await page.evaluate(() => {
    const graphStore = (window as unknown as {
      __ambioGraphStore: {
        setState: (state: unknown) => void
      }
    }).__ambioGraphStore
    graphStore.setState({
      nodeFx: {
        file_systemnode: {
          kind: 'edit',
          key: 99_001,
          traceId: 'E2E-DELAYED-EXPIRY',
        },
      },
    })
  })
  await page.waitForTimeout(1_700)
  await expect(page.locator('.ambio-agent-peek')).toHaveCount(0)
  await expect.poll(visibleNodeCount).toBeGreaterThanOrEqual(baselineVisibleNodeCount)
  for (const layer of await page.locator('.ambio-living-inspection-layer').all()) {
    await expect.poll(() => layer.evaluate(element =>
      Number(getComputedStyle(element).opacity)
    )).toBeGreaterThan(0.9)
    await expect.poll(() => layer.locator('xpath=..').locator(
      '.ambio-system-node__shell',
    ).evaluate(element => getComputedStyle(element).filter)).toBe('none')
  }
  await page.evaluate(() => {
    const graphStore = (window as unknown as {
      __ambioGraphStore: {
        setState: (state: unknown) => void
      }
    }).__ambioGraphStore
    graphStore.setState({ nodeFx: {} })
  })
  await expect(page.locator('.ambio-agent-peek')).toHaveCount(0)
  await expect.poll(visibleNodeCount).toBe(baselineVisibleNodeCount)
  expect(pageErrors).toEqual([])
})

test('never commits an empty canvas frame during rapid save and resync bursts', async () => {
  const pageErrors: string[] = []
  const integrityErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error' && message.text().includes('[scene-integrity]')) {
      integrityErrors.push(message.text())
    }
  })
  const baselineNodeCount = await page.locator('.react-flow__node').count()
  expect(baselineNodeCount).toBeGreaterThan(0)

  await page.evaluate(() => {
    const monitor = {
      active: true,
      frames: 0,
      blankFrames: 0,
      minimumVisibleNodeCount: Number.POSITIVE_INFINITY,
    }
    ;(window as any).__ambioSceneFrameMonitor = monitor
    const sample = () => {
      if (!monitor.active) return
      const graphStore = (window as any).__ambioGraphStore
      const state = graphStore.getState()
      const canonicalCount = state.systems.length + state.files.length + state.infraNodes.length
      if (canonicalCount > 0) {
        const visibleCount = [...document.querySelectorAll<HTMLElement>('.react-flow__node')]
          .filter(node => {
            const style = getComputedStyle(node)
            return style.visibility !== 'hidden' &&
              style.display !== 'none' &&
              Number(style.opacity) > 0.1
          })
          .length
        monitor.frames++
        monitor.minimumVisibleNodeCount = Math.min(
          monitor.minimumVisibleNodeCount,
          visibleCount,
        )
        if (visibleCount === 0) monitor.blankFrames++
      }
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })

  for (let index = 0; index < 36; index++) {
    await page.evaluate((iteration) => {
      const graphStore = (window as any).__ambioGraphStore
      const state = graphStore.getState()
      const edited = state.files.find((file: any) => file.id === 'file_systemnode')
      const dependency = state.dependencies.find((item: any) =>
        item.src === 'file_canvas' && item.dst === 'file_systemnode')
      if (!edited || !dependency) throw new Error('missing rapid-save fixture data')

      if (iteration > 0 && iteration % 9 === 0) {
        state.applySnapshot({
          systems: state.systems,
          files: state.files,
          infraNodes: state.infraNodes,
          dependencies: state.dependencies,
          floorLayouts: state.floorLayouts,
        })
        return
      }
      if (iteration > 0 && iteration % 5 === 0) {
        state.applyClassification({
          systems: state.systems,
          files: state.files,
          infraNodes: state.infraNodes,
          dependencies: state.dependencies,
          floorLayouts: state.floorLayouts,
        })
        return
      }

      const traceId = `E2E-SAVE-STRESS-${iteration}`
      state.applyDbPatch({
        type: 'file:updated',
        payload: {
          file: { ...edited, lineCount: 155 + (iteration % 2) },
          change: 'updated',
          animate: true,
          traceId,
        },
      })
      state.applyDbPatch({
        type: 'relationship:changed',
        payload: {
          src: 'file_canvas',
          dst: 'file_systemnode',
          originId: 'file_systemnode',
          relationship: 'IMPORTS',
          change: 'added',
          dependency: { ...dependency },
        },
      })
    }, index)
    await page.waitForTimeout(18)
  }

  await page.waitForTimeout(1_800)
  const monitor = await page.evaluate(() => {
    const value = (window as any).__ambioSceneFrameMonitor
    value.active = false
    return value
  })
  expect(monitor.frames).toBeGreaterThan(20)
  expect(monitor.blankFrames).toBe(0)
  expect(monitor.minimumVisibleNodeCount).toBeGreaterThan(0)
  await expect(page.locator('.react-flow__node')).toHaveCount(baselineNodeCount)
  await expect(page.locator('.react-flow')).toBeVisible()

  // React Flow is an interaction renderer, not the owner of Ambio's semantic
  // nodes. Its default deletion shortcut must never erase the controlled Floor.
  await page.locator('.react-flow__node[data-id="sys_shared"]').click({ force: true })
  await page.keyboard.press('Delete')
  await expect(page.locator('.react-flow__node')).toHaveCount(baselineNodeCount)
  expect(integrityErrors).toEqual([])
  expect(pageErrors).toEqual([])
})

test('presents project navigation as a desktop workbench launcher', async () => {
  const launcherUrl = new URL(page.url())
  launcherUrl.searchParams.set('home', '1')
  await page.goto(launcherUrl.toString())

  const launcher = page.locator('.ambio-launcher')
  const titlebar = page.locator('.ambio-launcher__titlebar')
  const body = page.locator('.ambio-launcher__body')
  const openCodebase = page.getByRole('button', { name: 'Open Codebase' })

  await expect(launcher).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Ambio', level: 1 })).toBeVisible()
  // The simplified launcher keeps one two-pane layout with or without projects:
  // large wordmark and prominent actions on the left, recent list on the right.
  await expect(openCodebase).toBeVisible()
  await expect(page.getByRole('button', { name: /New Project/ })).toBeVisible()
  await expect(page.getByText('See your entire codebase. Steer what your agents build.')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open logs' })).toHaveCount(0)
  await expect(page.locator('button button')).toHaveCount(0)

  const [titlebarBox, bodyBox] = await Promise.all([titlebar.boundingBox(), body.boundingBox()])
  expect(titlebarBox?.height).toBeCloseTo(44, 0)
  expect(bodyBox?.width).toBeGreaterThan(900)
  expect(bodyBox?.height).toBeGreaterThan(700)
  const launcherType = await page.evaluate(() => ({
    wordmarkWidth: document.querySelector('.ambio-launcher__introduction .ambio-wordmark')!.getBoundingClientRect().width,
    actionLabel: parseFloat(getComputedStyle(document.querySelector('.ambio-launcher__fork-copy strong')!).fontSize),
    actionHeight: document.querySelector('.ambio-launcher__fork')!.getBoundingClientRect().height,
  }))
  expect(launcherType.wordmarkWidth).toBeGreaterThanOrEqual(260)
  expect(launcherType.actionLabel).toBeGreaterThanOrEqual(16)
  expect(launcherType.actionHeight).toBeGreaterThanOrEqual(90)
  await expect.poll(() => openCodebase.evaluate(element => {
    const style = getComputedStyle(element)
    return {
      display: style.display,
      background: style.backgroundImage,
      border: style.borderStyle,
    }
  })).toEqual({
    display: 'grid',
    background: expect.stringContaining('linear-gradient'),
    border: 'solid',
  })
})

test('navigates recent projects via search and keyboard flow', async () => {
  const launcherUrl = new URL(page.url())
  launcherUrl.searchParams.set('home', '1')
  await page.goto(launcherUrl.toString())

  const searchBox = page.locator('.ambio-launcher__search-box input')
  await expect(page.locator('.ambio-launcher__recent-item').first()).toBeVisible()

  // Pressing '/' brings up search (hidden while there are only a few
  // projects) and focuses it
  await page.keyboard.press('/')
  await expect(searchBox).toBeFocused()

  // Read first project name dynamically from the rendered list
  const firstProjectName = (await page.locator('.ambio-launcher__project-copy strong').first().textContent())?.trim() ?? 'shopfront'

  // Typing filters recent projects
  await searchBox.fill(firstProjectName)
  await expect(page.locator('.ambio-launcher__recent-item')).toHaveCount(1)
  await expect(page.locator('.ambio-launcher__project-copy strong')).toHaveText(firstProjectName)

  // ArrowDown navigates and highlights active item
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('.ambio-launcher__recent-item--active')).toHaveCount(1)

  // Escape clears search query and restores list
  await page.keyboard.press('Escape')
  await expect(searchBox).toHaveValue('')
  const totalCount = await page.locator('.ambio-launcher__recent-item').count()
  expect(totalCount).toBeGreaterThanOrEqual(1)

  // A highlighted recent project must not steal Enter from a focused action.
  await page.keyboard.press('ArrowDown')
  await page.locator('.ambio-launcher__fork--new').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Create a model from scratch' })).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Create a model from scratch' })).toHaveCount(0)
})

test('chooses project sources in a folder-first file browser', async () => {
  const setupUrl = new URL(page.url())
  setupUrl.searchParams.set('setup', '1')
  await page.goto(setupUrl.toString())

  await expect(page.getByRole('heading', { name: 'Set up your project' })).toBeVisible()
  await expect(page.getByText(/Ambio reads what is checked below/)).toBeVisible()
  const sourceTree = page.getByRole('tree', { name: 'Project files and folders' })
  await expect(sourceTree).toBeVisible()
  // What Ambio cannot read is one line until asked for, not a row per file.
  await expect(sourceTree.getByText('package.json', { exact: true })).toHaveCount(0)
  await sourceTree.getByRole('button', { name: /skipped automatically/ }).first().click()
  await expect(sourceTree.getByText('package.json', { exact: true })).toBeVisible()

  const startIndexing = page.getByRole('button', { name: /Index this project/ })
  await expect(startIndexing).toBeEnabled()
  const projectName = page.getByRole('textbox', { name: 'Project name' })
  await expect(projectName).toHaveValue('Ambio Canvas Fixture')
  await projectName.fill('   ')
  await expect(startIndexing).toBeDisabled()
  await projectName.fill('  My architecture  ')
  await expect(startIndexing).toBeEnabled()

  const rootKinds = await sourceTree.locator(':scope > .ambio-setup-tree__branch').evaluateAll(branches =>
    branches.map(branch => branch.getAttribute('data-kind')),
  )
  const firstNonFolder = rootKinds.findIndex(kind => kind !== 'folder')
  expect(firstNonFolder).toBeGreaterThan(0)
  expect(rootKinds.slice(0, firstNonFolder).every(kind => kind === 'folder')).toBe(true)
  expect(rootKinds.slice(firstNonFolder).every(kind => kind !== 'folder')).toBe(true)

  // A file Ambio never reads has no checkbox to puzzle over.
  const packageRow = sourceTree.locator('.ambio-setup-tree__row').filter({ has: page.getByText('package.json', { exact: true }) })
  await expect(packageRow.locator('.ambio-setup-tree__detail')).toHaveText('Never read')
  await expect(page.getByLabel('Include package.json', { exact: true })).toHaveCount(0)

  const documentCheckbox = page.getByLabel('Include ARCHITECTURE.md', { exact: true })
  const documentRow = documentCheckbox.locator('xpath=ancestor::div[contains(@class, "ambio-setup-tree__row")]')
  await expect(documentRow.locator('.ambio-setup-tree__detail')).toHaveText('Document')
  await expect(documentCheckbox).toBeChecked()

  const sourceCheckbox = page.getByLabel('Include electron.vite.config.ts', { exact: true })
  const sourceRow = sourceCheckbox.locator('xpath=ancestor::div[contains(@class, "ambio-setup-tree__row")]')
  await expect(sourceRow.locator('.ambio-setup-tree__detail')).toHaveText('')
  await sourceCheckbox.click()
  await expect(sourceCheckbox).not.toBeChecked()
  await expect(sourceRow.locator('.ambio-setup-tree__detail')).toHaveText('Not read')

  const screenBox = await page.locator('.ambio-source-setup').boundingBox()
  expect(screenBox?.width).toBeGreaterThan(1200)
  expect(screenBox?.height).toBeGreaterThan(780)
  const setupScale = await page.evaluate(() => ({
    bodyCopy: parseFloat(getComputedStyle(document.querySelector('.ambio-source-setup__description')!).fontSize),
    treeLabel: parseFloat(getComputedStyle(document.querySelector('.ambio-setup-tree__name')!).fontSize),
    rowHeight: document.querySelector('.ambio-setup-tree__row')!.getBoundingClientRect().height,
    checkboxSize: document.querySelector('.ambio-setup-tree__check')!.getBoundingClientRect().width,
    primaryHeight: document.querySelector('.ambio-source-setup__submit')!.getBoundingClientRect().height,
  }))
  expect(setupScale.bodyCopy).toBeGreaterThanOrEqual(14)
  expect(setupScale.treeLabel).toBeGreaterThanOrEqual(14)
  expect(setupScale.rowHeight).toBeGreaterThanOrEqual(52)
  expect(setupScale.checkboxSize).toBeGreaterThanOrEqual(18)
  expect(setupScale.primaryHeight).toBeGreaterThanOrEqual(58)
  await expect(page.locator('button button')).toHaveCount(0)

  const rootPath = await page.locator('.ambio-source-setup__path').textContent()
  await startIndexing.click()
  await expect.poll(() => page.evaluate(async () => {
    const projects = await window.ambio.listRecentProjects()
    return projects.find(project => project.id === 'demo')?.name
  })).toBe('My architecture')
  // Opening the folder again must keep its display name and directory.
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path!] })
  }, rootPath)
  const reopened = await page.evaluate(() => window.ambio.openProjectDialog())
  expect(reopened).toMatchObject({ id: 'demo', name: 'My architecture', rootPath })
})

test('keeps documentation in its library and off the architecture canvas', async () => {
  await page.evaluate(() => {
    const graphStore = (window as any).__ambioGraphStore
    const state = graphStore.getState()
    const template = state.files[0]
    graphStore.getState().applySnapshot({
      workspaceId: state.currentProject.id,
      systems: state.systems,
      files: [
        ...state.files,
        {
          ...template,
          id: 'file_docs',
          path: '/ambio-e2e/docs/ARCHITECTURE.md',
          relPath: 'docs/ARCHITECTURE.md',
          language: 'markdown',
          systemId: null,
          lineCount: 3,
        },
      ],
      infraNodes: state.infraNodes,
      dependencies: state.dependencies,
      floorLayouts: state.floorLayouts,
    })
  })

  await expect(page.locator('.react-flow__node[data-id="file_docs"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Project documents' }).click()
  const documents = page.getByRole('region', { name: 'Documents' })
  await expect(documents).toBeVisible()

  // The reader opens on its list rather than on whatever sorts first; a
  // document is shown because it was chosen.
  await documents.getByRole('button', { name: /ARCHITECTURE\.md/ }).click()

  // Markdown is rendered, not printed: the heading is a heading, and the prose
  // is prose.
  await expect(documents.getByRole('heading', { name: 'Architecture' })).toBeVisible()
  await expect(documents.getByText('The renderer consumes indexed source only.')).toBeVisible()
})

test('a blank project sets an agent up without mapping, and a codebase can map with it', async () => {
  const connectUrl = new URL(page.url())
  connectUrl.searchParams.set('connect', '1')
  connectUrl.searchParams.set('blank', '1')
  await page.goto(connectUrl.toString())

  const card = page.locator('.ambio-connect__card')
  await expect(card).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Set up an agent' })).toBeVisible()
  const agents = page.getByRole('group', { name: 'Agents', exact: true })
  await expect(agents.getByRole('button', { name: /^Ambio chat/ })).toBeVisible()
  await expect(agents.locator('[aria-pressed=true]')).toHaveCount(1)
  await expect(page.getByText('Map this project', { exact: true })).toHaveCount(0)

  // Another app gets a request that checks this project and changes nothing.
  const readStableFrame = () => page.evaluate(() => {
    const screen = document.querySelector('.ambio-connect')!
    const card = document.querySelector('.ambio-connect__card')!.getBoundingClientRect()
    return { cardWidth: Math.round(card.width), cardHeight: Math.round(card.height), hasPageScrollbar: screen.scrollHeight > screen.clientHeight }
  })
  const firstFrame = await readStableFrame()
  expect(firstFrame.hasPageScrollbar).toBe(false)
  await page.getByRole('button', { name: 'Use it in another app' }).click()
  await expect(agents.getByRole('button', { name: /^Codex IDE extension/ })).toBeVisible()
  expect(await readStableFrame()).toEqual(firstFrame)
  await expect(page.locator('button button')).toHaveCount(0)
  const cardBox = await card.boundingBox()
  expect(cardBox?.width).toBeGreaterThan(900)
  expect(cardBox?.height).toBeLessThanOrEqual(820)
  await expect(page.getByRole('button', { name: 'Open canvas', exact: true })).toBeEnabled()

  const codebaseUrl = new URL(page.url())
  codebaseUrl.searchParams.delete('blank')
  await page.goto(codebaseUrl.toString())
  await expect(page.getByText('Map this project', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open canvas without mapping' })).toBeVisible()
})

test('reviews the proposed system hierarchy in the unified workbench workflow', async () => {
  const indexedSnapshot = await page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    return {
      workspaceId: state.currentProject.id,
      systems: state.systems,
      files: state.files,
      infraNodes: state.infraNodes,
      dependencies: state.dependencies,
      floorLayouts: state.floorLayouts,
    }
  })
  const proposalBody = {
    id: 'proposal-e2e',
    workspaceId: 'demo',
    currentRevision: 1,
    createdAt: Date.now(),
    round: {
      rationale: 'Group the rendering pipeline by responsibility.',
      evidenceSummary: 'Entry points, imports, and shared state agree on these boundaries.',
      systems: [
        {
          systemKey: 'canvas', name: 'Living Canvas', description: 'Owns the interactive architecture Floor.',
          parentRefType: 'scope', parentRefId: null, depth: 0, decision: 'pending',
          fileCount: 2, affectedFileCount: 2,
        },
        {
          systemKey: 'zoom', name: 'Semantic Zoom', description: 'Controls progressive detail and visibility.',
          parentRefType: 'proposed_system', parentRefId: 'canvas', depth: 1, decision: 'pending',
          fileCount: 1, affectedFileCount: 1,
        },
      ],
      memberships: [
        {
          id: 'member-a', fileId: 'file_canvas', rootId: 'root_demo', filePath: 'src/renderer/canvas/AmbioCanvas.tsx',
          targetSystemKey: 'canvas', disposition: 'assign', rationale: '',
        },
        {
          id: 'member-b', fileId: 'file_layerzoom', rootId: 'root_demo', filePath: 'src/renderer/canvas/hooks/useLayerZoom.ts',
          targetSystemKey: 'zoom', disposition: 'assign', rationale: '',
        },
      ],
      layouts: [],
    },
  }
  await page.route('http://127.0.0.1:7743/api/architecture-proposals?workspace=demo', route =>
    route.fulfill({ json: [{ id: 'proposal-e2e' }] }),
  )
  await page.route(/http:\/\/127\.0\.0\.1:7743\/api\/architecture-proposals\/proposal-e2e\?workspace=demo/, route =>
    route.fulfill({ json: proposalBody }),
  )
  let proposalLayoutSaves = 0
  let proposalFinalizations = 0
  const proposalLayoutWriteKeys: string[][] = []
  let deferNextLayoutResponse = false
  let releaseDeferredLayoutResponse: (() => void) | null = null
  await page.route('http://127.0.0.1:7743/api/architecture-proposals/proposal-e2e/layouts', async route => {
    const request = route.request()
    const payload = request.postDataJSON() as { layouts: typeof proposalBody.round.layouts }
    proposalLayoutSaves += 1
    proposalLayoutWriteKeys.push((payload.layouts as Array<{ nodeType: string; nodeKey: string }>)
      .map(layout => `${layout.nodeType}:${layout.nodeKey}`))
    proposalBody.round.layouts = [
      ...proposalBody.round.layouts.filter(previous => !payload.layouts.some(layout =>
        layout.nodeType === previous.nodeType && layout.nodeKey === previous.nodeKey)),
      ...payload.layouts,
    ]
    if (deferNextLayoutResponse) {
      deferNextLayoutResponse = false
      await new Promise<void>(resolve => { releaseDeferredLayoutResponse = resolve })
      releaseDeferredLayoutResponse = null
    }
    await route.fulfill({ json: proposalBody })
  })
  await page.route('http://127.0.0.1:7743/api/architecture-proposals/proposal-e2e/finalize', async route => {
    proposalFinalizations += 1
    const request = route.request().postDataJSON() as {
      workspaceId: string
      revision: number
      decidedBy: string
      establishDeltaBaseline: boolean
    }
    expect(request).toEqual({
      workspaceId: 'demo',
      revision: 1,
      decidedBy: 'user',
      establishDeltaBaseline: true,
    })
    const materialized = new Map([
      ['canvas', 'committed-canvas'],
      ['zoom', 'committed-zoom'],
    ])
    proposalBody.round.systems = proposalBody.round.systems.map(system => ({
      ...system,
      decision: 'approved',
      materializedSystemId: materialized.get(system.systemKey),
    }))
    const systemTemplate = indexedSnapshot.systems[0]
    const committedSystems = proposalBody.round.systems.map(system => ({
      ...systemTemplate,
      id: materialized.get(system.systemKey)!,
      workspaceId: 'demo',
      name: system.name,
      description: system.description,
      source: 'agent',
      parentId: system.parentRefType === 'proposed_system'
        ? materialized.get(system.parentRefId ?? '') ?? null
        : null,
      depth: system.depth,
    }))
    const fileAssignments = new Map([
      ['file_canvas', 'committed-canvas'],
      ['file_layerzoom', 'committed-zoom'],
    ])
    const nodeId = (layout: { nodeType: string; nodeKey: string }) => layout.nodeType === 'system'
      ? materialized.get(layout.nodeKey)!
      : layout.nodeKey === 'member-a' ? 'file_canvas' : 'file_layerzoom'
    const reviewedLayouts = proposalBody.round.layouts as Array<{
      nodeType: 'system' | 'file'
      nodeKey: string
      parentRefType: 'scope' | 'live_system' | 'proposed_system'
      parentRefId: string
      positionX: number
      positionY: number
      width: number
      height: number
      scale: number
      interiorScale: number
    }>
    const committedLayouts = reviewedLayouts.map(layout => {
      const parentNodeId = layout.parentRefType === 'proposed_system'
        ? materialized.get(layout.parentRefId) ?? null
        : null
      return {
        workspaceId: 'demo',
        nodeId: nodeId(layout),
        nodeType: layout.nodeType,
        parentNodeId,
        parentNodeType: parentNodeId ? 'system' : null,
        containmentKind: parentNodeId ? 'part_of' : 'root',
        positionX: layout.positionX,
        positionY: layout.positionY,
        width: layout.width,
        height: layout.height,
        scale: layout.scale,
        interiorScale: layout.interiorScale,
        updatedAt: Date.now(),
      }
    })
    await route.fulfill({ json: {
      proposal: proposalBody,
      deltaBaselineAt: Date.now(),
      snapshot: {
        ...indexedSnapshot,
        systems: committedSystems,
        files: indexedSnapshot.files.map(file => ({
          ...file,
          systemId: fileAssignments.get(file.id) ?? null,
        })),
        floorLayouts: committedLayouts,
      },
    } })
  })
  const reviewUrl = new URL(page.url())
  reviewUrl.searchParams.set('review', '1')
  await page.goto(reviewUrl.toString())

  await expect(page.getByRole('heading', { name: 'Review the architecture your agent found' })).toBeVisible()
  await expect(page.getByText('STEP 04 / REVIEW THE MAP')).toHaveCount(0)
  await expect(page.getByText(/2 of \d+ indexed source files in the proposal/)).toBeVisible()
  await expect(page.getByText(/indexed source files are missing from the proposal/)).toBeVisible()
  const proposalPanel = page.getByRole('complementary', { name: 'Proposed architecture' })
  await expect(proposalPanel).toBeVisible()
  await expect(proposalPanel.getByText('Living Canvas', { exact: true })).toBeVisible()
  // The list opens folded at the top level.
  await expect(proposalPanel.getByText('Semantic Zoom', { exact: true })).toHaveCount(0)
  // Review uses the Floor's semantic zoom: the overview shows the proposed
  // system closed with its name, and its files stay unmounted until zoomed in.
  await expect(page.locator('.ambio-review__canvas .react-flow__node-system').filter({ hasText: 'Living Canvas' })).toBeVisible()
  await expect(page.locator('.ambio-review__canvas').getByText('AmbioCanvas.tsx', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Done Reviewing' })).toBeVisible()
  await expect(page.locator('.ambio-review__canvas .react-flow')).toBeVisible()
  await expect(page.locator('.ambio-review__canvas .react-flow__background')).toHaveCount(1)
  await expect(page.locator('.ambio-review__canvas .ambio-canvas-review')).toHaveCount(1)
  // Nothing floats over the review canvas; the minimap owns that corner.
  await expect(page.getByText('PROPOSED SYSTEM FLOOR')).toHaveCount(0)
  // A review starts by freezing the same complete generated frame that the
  // live Floor freezes. No gesture may be the first sparse layout write.
  await expect.poll(() => proposalLayoutSaves).toBe(1)
  await expect(page.locator('.ambio-review__canvas .ambio-canvas-review-ready')).toHaveCount(1)
  await expect(page.locator('.ambio-review__canvas .react-flow__handle')).toHaveCount(0)
  expect(new Set(proposalLayoutWriteKeys[0]))
    .toEqual(new Set(['system:canvas', 'system:zoom', 'file:member-a', 'file:member-b']))

  const panelBox = await page.locator('.ambio-review__panel').boundingBox()
  const canvasBox = await page.locator('.ambio-review__canvas').boundingBox()
  expect(panelBox?.width).toBeGreaterThanOrEqual(560)
  expect(canvasBox?.width).toBeGreaterThan(760)
  const reviewScale = await page.evaluate(() => ({
    heading: parseFloat(getComputedStyle(document.querySelector('.ambio-review__heading h1')!).fontSize),
    purpose: parseFloat(getComputedStyle(document.querySelector('.ambio-proposal__purpose')!).fontSize),
    systemName: parseFloat(getComputedStyle(document.querySelector('.ambio-proposal__name')!).fontSize),
    decisionHeight: document.querySelector('.ambio-proposal__approve')!.getBoundingClientRect().height,
  }))
  // The heading is brief so the tree gets the room; every row carries its
  // own approve and send-back controls.
  expect(reviewScale.heading).toBeGreaterThanOrEqual(20)
  expect(reviewScale.purpose).toBeGreaterThanOrEqual(14)
  expect(reviewScale.systemName).toBeGreaterThanOrEqual(14)
  expect(reviewScale.decisionHeight).toBeGreaterThanOrEqual(28)
  await proposalPanel.getByRole('button', { name: 'Expand Living Canvas' }).click()
  await expect(proposalPanel.getByRole('button', { name: 'Approve Semantic Zoom' })).toBeVisible()
  await expect(proposalPanel.getByRole('button', { name: 'Send back Semantic Zoom' })).toBeVisible()
  await expect(proposalPanel.getByText('3 files in branch', { exact: true })).toBeVisible()

  await proposalPanel.getByRole('button', { name: 'Collapse Living Canvas' }).click()
  await expect(proposalPanel.getByText('Semantic Zoom', { exact: true })).toHaveCount(0)
  await proposalPanel.getByRole('button', { name: 'Expand Living Canvas' }).click()
  await expect(proposalPanel.getByText('Semantic Zoom', { exact: true })).toBeVisible()

  // A row in the list opens its nested system and flies to it, as search does.
  await proposalPanel.getByText('Semantic Zoom', { exact: true }).click()
  await expect(page.locator('.ambio-review__canvas').getByText('AmbioCanvas.tsx', { exact: true }).first()).toBeVisible()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  // A candidate card has its own node id but shows the indexed file's symbols.
  await expect(page.locator('.ambio-review__canvas .react-flow__node[data-id="proposal-file:proposal-e2e:member-a"]')
    .getByText('renderCanvas')).toBeVisible()

  await page.locator('.ambio-review__canvas .react-flow__node-system')
    .filter({ hasText: 'Semantic Zoom' }).click({ position: { x: 10, y: 10 } })
  await expect(proposalPanel.locator('.ambio-proposal__item').filter({ hasText: 'Semantic Zoom' }))
    .toHaveAttribute('data-active', 'true')
  // The review map is small, so framed like this Semantic Zoom fills enough of it to be open.
  await expect(page.locator('.ambio-review__canvas .react-flow__node')).toHaveCount(4)
  await expect(page.locator('.ambio-review__canvas .react-flow__node[data-id="proposal-file:proposal-e2e:member-b"]')).toBeVisible()

  // Review uses AmbioCanvas itself. Persisting a node drag must update only the
  // proposal geometry; it must not refit the camera or relayout its siblings.
  const draggedNode = page.locator('.ambio-review__canvas .react-flow__node[data-id="proposal-file:proposal-e2e:member-a"]')
  const nestedSystem = page.locator('.ambio-review__canvas .react-flow__node[data-id="proposal:proposal-e2e:zoom"]')
  const viewport = page.locator('.ambio-review__canvas .react-flow__viewport')
  const stableNodes = page.locator(
    '.ambio-review__canvas .react-flow__node:not([data-id="proposal-file:proposal-e2e:member-a"])',
  )
  const [dragBox, nestedLocalBefore, stableGeometryBefore, cameraBefore] = await Promise.all([
    draggedNode.boundingBox(),
    nestedSystem.evaluate(element => (element as HTMLElement).style.transform),
    stableNodes.evaluateAll(elements => elements.map(element => ({
      id: element.getAttribute('data-id'),
      transform: (element as HTMLElement).style.transform,
      width: (element as HTMLElement).style.width,
      height: (element as HTMLElement).style.height,
    }))),
    viewport.getAttribute('style'),
  ])
  expect(dragBox).not.toBeNull()
  const pointerStart = await draggedNode.evaluate(element => {
    const rect = element.getBoundingClientRect()
    const id = element.getAttribute('data-id')
    for (let y = rect.top + 4; y < rect.bottom - 4; y += 6) {
      for (let x = rect.left + 4; x < rect.right - 4; x += 6) {
        const target = document.elementFromPoint(x, y) as HTMLElement | null
        if (target?.closest('.react-flow__node')?.getAttribute('data-id') === id &&
            !target.closest('.nodrag')) {
          return { x, y }
        }
      }
    }
    return null
  })
  expect(pointerStart).not.toBeNull()
  await draggedNode.evaluate(element => {
    const state = window as typeof window & {
      __ambioReviewDragTransforms?: string[]
      __ambioReviewDragObserver?: MutationObserver
    }
    state.__ambioReviewDragTransforms = [(element as HTMLElement).style.transform]
    state.__ambioReviewDragObserver?.disconnect()
    state.__ambioReviewDragObserver = new MutationObserver(() => {
      state.__ambioReviewDragTransforms!.push((element as HTMLElement).style.transform)
    })
    state.__ambioReviewDragObserver.observe(element, {
      attributes: true,
      attributeFilter: ['style'],
    })
  })
  await page.mouse.move(pointerStart!.x, pointerStart!.y)
  await page.mouse.down()
  // Right, where the frame has room: a child dragged past its frame's edge
  // compresses the frame's interior instead (containment shrinks inward).
  await page.mouse.move(pointerStart!.x + 42, pointerStart!.y, { steps: 12 })
  const [dragSamples, liveDragBox] = await Promise.all([
    draggedNode.evaluate(() => {
      const state = window as typeof window & {
        __ambioReviewDragTransforms?: string[]
        __ambioReviewDragObserver?: MutationObserver
      }
      state.__ambioReviewDragObserver?.disconnect()
      return (state.__ambioReviewDragTransforms ?? []).flatMap(transform => {
        const match = transform.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/)
        return match ? [{ x: Number(match[1]), y: Number(match[2]) }] : []
      })
    }),
    draggedNode.boundingBox(),
  ])
  await expect(viewport).toHaveAttribute('style', cameraBefore ?? '')
  expect(liveDragBox).not.toBeNull()
  expect(dragSamples.length).toBeGreaterThan(2)
  for (let index = 1; index < dragSamples.length; index++) {
    // A controlled scene rebuild used to restore the persisted position on
    // alternating frames. A deliberate rightward drag may never move back.
    expect(dragSamples[index].x).toBeGreaterThanOrEqual(dragSamples[index - 1].x - 0.5)
    expect(dragSamples[index].y).toBeGreaterThanOrEqual(dragSamples[index - 1].y - 0.5)
  }
  expect(liveDragBox!.x).toBeGreaterThan(dragBox!.x + 25)
  expect(Math.abs(liveDragBox!.y - dragBox!.y)).toBeLessThan(1)
  deferNextLayoutResponse = true
  await page.mouse.up()
  await expect.poll(() => proposalLayoutSaves).toBe(2)
  await expect.poll(() => releaseDeferredLayoutResponse !== null).toBe(true)
  await expect.poll(() => viewport.getAttribute('style')).toBe(cameraBefore)
  await expect.poll(() => nestedSystem.evaluate(element => (element as HTMLElement).style.transform))
    .toBe(nestedLocalBefore)
  await expect.poll(() => stableNodes.evaluateAll(elements => elements.map(element => ({
    id: element.getAttribute('data-id'),
    transform: (element as HTMLElement).style.transform,
    width: (element as HTMLElement).style.width,
    height: (element as HTMLElement).style.height,
  })))).toEqual(stableGeometryBefore)

  // A held resize is also a controlled React Flow interaction. The fixed
  // opposite edge may not oscillate while proposal state is being previewed.
  const resizedSystem = page.locator(
    '.ambio-review__canvas .react-flow__node[data-id="proposal:proposal-e2e:canvas"]',
  )
  await resizedSystem.click({ position: { x: 18, y: 18 }, force: true })
  await expect(resizedSystem).toHaveClass(/selected/)
  const rightResizeHandle = resizedSystem.locator('[data-resize-direction="right"]')
  await expect(rightResizeHandle).toBeVisible()
  const [systemBoxBefore, resizeHandleBox] = await Promise.all([
    resizedSystem.boundingBox(),
    rightResizeHandle.boundingBox(),
  ])
  expect(systemBoxBefore).not.toBeNull()
  expect(resizeHandleBox).not.toBeNull()
  await resizedSystem.evaluate(element => {
    const state = window as typeof window & {
      __ambioReviewResizeFrames?: Array<{
        left: number
        right: number
        width: number
        bodyRight: number
        outlineRight: number
      }>
      __ambioReviewResizeObserver?: MutationObserver
    }
    const sample = () => {
      const rect = element.getBoundingClientRect()
      const body = element.querySelector<SVGElement>('.ambio-system-node__shell > svg')?.getBoundingClientRect()
      const outline = element.querySelector<HTMLElement>('.ambio-node-resizer')?.getBoundingClientRect()
      state.__ambioReviewResizeFrames!.push({
        left: rect.left,
        right: rect.right,
        width: rect.width,
        bodyRight: body?.right ?? Number.NaN,
        outlineRight: outline?.right ?? Number.NaN,
      })
    }
    state.__ambioReviewResizeFrames = []
    sample()
    state.__ambioReviewResizeObserver?.disconnect()
    // Measure what was painted: a frame's updates can land one after another.
    let queued = false
    state.__ambioReviewResizeObserver = new MutationObserver(() => {
      if (queued) return
      queued = true
      requestAnimationFrame(() => {
        const painted = new MessageChannel()
        painted.port1.onmessage = () => { queued = false; sample() }
        painted.port2.postMessage(null)
      })
    })
    state.__ambioReviewResizeObserver.observe(element, {
      attributes: true,
      attributeFilter: ['style'],
    })
  })
  await page.mouse.move(
    resizeHandleBox!.x + resizeHandleBox!.width / 2,
    resizeHandleBox!.y + resizeHandleBox!.height / 2,
  )
  await page.mouse.down()
  for (let step = 1; step <= 16; step++) {
    await page.mouse.move(
      resizeHandleBox!.x + resizeHandleBox!.width / 2 + step * 3,
      resizeHandleBox!.y + resizeHandleBox!.height / 2,
    )
    await page.waitForTimeout(18)
    if (step === 8) {
      releaseDeferredLayoutResponse?.()
      await page.waitForTimeout(80)
    }
  }
  const resizeFrames = await resizedSystem.evaluate(() => {
    const state = window as typeof window & {
      __ambioReviewResizeFrames?: Array<{
        left: number
        right: number
        width: number
        bodyRight: number
        outlineRight: number
      }>
      __ambioReviewResizeObserver?: MutationObserver
    }
    state.__ambioReviewResizeObserver?.disconnect()
    return state.__ambioReviewResizeFrames ?? []
  })
  expect(resizeFrames.length).toBeGreaterThan(2)
  for (let index = 1; index < resizeFrames.length; index++) {
    expect(resizeFrames[index].left).toBeCloseTo(resizeFrames[0].left, 0)
    expect(resizeFrames[index].width).toBeGreaterThanOrEqual(resizeFrames[index - 1].width - 0.5)
    expect(resizeFrames[index].right).toBeGreaterThanOrEqual(resizeFrames[index - 1].right - 0.5)
    expect(resizeFrames[index].outlineRight).toBeCloseTo(resizeFrames[index].right, 0)
    // The body is drawn to the whole pixel, and may trail the pointer by one frame.
    expect(resizeFrames[index].bodyRight).toBeGreaterThan(resizeFrames[index - 1].right - 1)
    expect(resizeFrames[index].bodyRight).toBeLessThan(resizeFrames[index].right + 1)
  }
  expect(Math.abs(resizeFrames.at(-1)!.bodyRight - resizeFrames.at(-1)!.right)).toBeLessThan(1)
  expect(resizeFrames.at(-1)!.width).toBeGreaterThan(resizeFrames[0].width + 30)
  await page.mouse.up()
  await expect.poll(() => proposalLayoutSaves).toBe(3)
  await expect.poll(() => viewport.getAttribute('style')).toBe(cameraBefore)

  const leftResizeHandle = resizedSystem.locator('[data-resize-direction="left"]')
  const [systemBoxBeforeLeftResize, leftResizeHandleBox] = await Promise.all([
    resizedSystem.boundingBox(),
    leftResizeHandle.boundingBox(),
  ])
  expect(systemBoxBeforeLeftResize).not.toBeNull()
  expect(leftResizeHandleBox).not.toBeNull()
  await resizedSystem.evaluate(element => {
    const state = window as typeof window & {
      __ambioReviewResizeFrames?: Array<{
        left: number
        right: number
        width: number
        bodyRight: number
        outlineRight: number
      }>
      __ambioReviewResizeObserver?: MutationObserver
    }
    const sample = () => {
      const rect = element.getBoundingClientRect()
      const body = element.querySelector<SVGElement>('.ambio-system-node__shell > svg')?.getBoundingClientRect()
      const outline = element.querySelector<HTMLElement>('.ambio-node-resizer')?.getBoundingClientRect()
      state.__ambioReviewResizeFrames!.push({
        left: rect.left,
        right: rect.right,
        width: rect.width,
        bodyRight: body?.right ?? Number.NaN,
        outlineRight: outline?.right ?? Number.NaN,
      })
    }
    state.__ambioReviewResizeFrames = []
    sample()
    state.__ambioReviewResizeObserver?.disconnect()
    // Measure what was painted: a frame's updates can land one after another.
    let queued = false
    state.__ambioReviewResizeObserver = new MutationObserver(() => {
      if (queued) return
      queued = true
      requestAnimationFrame(() => {
        const painted = new MessageChannel()
        painted.port1.onmessage = () => { queued = false; sample() }
        painted.port2.postMessage(null)
      })
    })
    state.__ambioReviewResizeObserver.observe(element, {
      attributes: true,
      attributeFilter: ['style'],
    })
  })
  await page.mouse.move(
    leftResizeHandleBox!.x + leftResizeHandleBox!.width / 2,
    leftResizeHandleBox!.y + leftResizeHandleBox!.height / 2,
  )
  await page.mouse.down()
  // Vary pointer velocity within one monotonic gesture. The review used to
  // look nearly correct at a slow pace while its secondary geometry stream
  // became visibly farther behind during these faster samples.
  const westResizeOffsets = [2, 4, 6, 10, 18, 30, 33, 36, 39, 42, 45, 48]
  for (const offset of westResizeOffsets) {
    await page.mouse.move(
      leftResizeHandleBox!.x + leftResizeHandleBox!.width / 2 - offset,
      leftResizeHandleBox!.y + leftResizeHandleBox!.height / 2,
    )
    await page.waitForTimeout(8)
  }
  const westResizeFrames = await resizedSystem.evaluate(() => {
    const state = window as typeof window & {
      __ambioReviewResizeFrames?: Array<{
        left: number
        right: number
        width: number
        bodyRight: number
        outlineRight: number
      }>
      __ambioReviewResizeObserver?: MutationObserver
    }
    state.__ambioReviewResizeObserver?.disconnect()
    return state.__ambioReviewResizeFrames ?? []
  })
  expect(westResizeFrames.length).toBeGreaterThan(2)
  for (let index = 1; index < westResizeFrames.length; index++) {
    expect(westResizeFrames[index].right).toBeCloseTo(westResizeFrames[0].right, 0)
    expect(westResizeFrames[index].width).toBeGreaterThanOrEqual(westResizeFrames[index - 1].width - 0.5)
    expect(westResizeFrames[index].left).toBeLessThanOrEqual(westResizeFrames[index - 1].left + 0.5)
    // Interaction chrome is written straight onto the node frame, so it has to
    // match exactly - it never trailed even once across 18 instrumented runs.
    expect(westResizeFrames[index].outlineRight).toBeCloseTo(westResizeFrames[index].right, 0)
    // The body is allowed to sit at most ONE pointer sample behind on an
    // isolated frame: React can land the node's props and the wrapper's style
    // in separate frames under load, which shows up as a single 3px blip.
    // The regression this guards is different in kind - a gap that grew with
    // pointer speed and persisted, so a west resize visibly dragged the edge
    // it was supposed to pin. Bounding the lag by the current pointer step
    // still catches that; demanding pixel equality every frame only added
    // flake.
    // A body one sample behind trails by the previous step, which can be the larger one.
    const westStep = Math.max(
      westResizeFrames[index].width - westResizeFrames[index - 1].width,
      index > 1 ? westResizeFrames[index - 1].width - westResizeFrames[index - 2].width : 0,
    )
    const westBodyLag = Math.abs(westResizeFrames[index].bodyRight - westResizeFrames[index].right)
    // Plus a pixel: Linux rendering lands the body a fraction of a pixel off.
    expect(westBodyLag).toBeLessThanOrEqual(westStep + 1)
  }
  expect(westResizeFrames.at(-1)!.width).toBeGreaterThan(westResizeFrames[0].width + 30)
  // ...and catches up exactly once the pointer stops. A lag that persists or
  // accumulates never closes; a slow frame on a loaded machine does.
  await expect.poll(() => resizedSystem.evaluate(element => {
    const right = element.getBoundingClientRect().right
    const body = element.querySelector<SVGElement>('.ambio-system-node__shell > svg')?.getBoundingClientRect()
    return Math.abs((body?.right ?? Number.NaN) - right)
  }), { timeout: 1000 }).toBeLessThan(0.5)
  await page.mouse.up()
  await expect.poll(() => proposalLayoutSaves).toBe(4)
  await expect.poll(() => viewport.getAttribute('style')).toBe(cameraBefore)

  // Selecting a proposal file keeps that exact canvas node selected even
  // though the review panel follows the containing semantic branch.
  await draggedNode.click({ position: { x: 12, y: 12 }, force: true })
  await expect(draggedNode).toHaveClass(/selected/)
  await expect(resizedSystem).not.toHaveClass(/selected/)
  await expect(draggedNode.locator('[data-resize-direction="right"]')).toBeVisible()

  await nestedSystem.click({ position: { x: 12, y: 12 }, force: true })
  await expect(nestedSystem).toHaveClass(/selected/)
  const nestedWestHandle = nestedSystem.locator('[data-resize-direction="left"]')
  const nestedHandleBox = await nestedWestHandle.boundingBox()
  expect(nestedHandleBox).not.toBeNull()
  await nestedSystem.evaluate(element => {
    const state = window as typeof window & {
      __ambioReviewResizeFrames?: Array<{ left: number; right: number; width: number }>
      __ambioReviewResizeObserver?: MutationObserver
    }
    const sample = () => {
      const rect = element.getBoundingClientRect()
      state.__ambioReviewResizeFrames!.push({ left: rect.left, right: rect.right, width: rect.width })
    }
    state.__ambioReviewResizeFrames = []
    sample()
    state.__ambioReviewResizeObserver?.disconnect()
    // Measure what was painted: a frame's updates can land one after another.
    let queued = false
    state.__ambioReviewResizeObserver = new MutationObserver(() => {
      if (queued) return
      queued = true
      requestAnimationFrame(() => {
        const painted = new MessageChannel()
        painted.port1.onmessage = () => { queued = false; sample() }
        painted.port2.postMessage(null)
      })
    })
    state.__ambioReviewResizeObserver.observe(element, {
      attributes: true,
      attributeFilter: ['style'],
    })
  })
  const nestedHandleCenter = {
    x: nestedHandleBox!.x + nestedHandleBox!.width / 2,
    y: nestedHandleBox!.y + nestedHandleBox!.height / 2,
  }
  await page.mouse.move(nestedHandleCenter.x, nestedHandleCenter.y)
  await page.mouse.down()
  for (let step = 1; step <= 12; step++) {
    await page.mouse.move(nestedHandleCenter.x - step * 2, nestedHandleCenter.y)
    await page.waitForTimeout(18)
  }
  const nestedWestFrames = await nestedSystem.evaluate(() => {
    const state = window as typeof window & {
      __ambioReviewResizeFrames?: Array<{ left: number; right: number; width: number }>
      __ambioReviewResizeObserver?: MutationObserver
    }
    state.__ambioReviewResizeObserver?.disconnect()
    return state.__ambioReviewResizeFrames ?? []
  })
  expect(nestedWestFrames.length).toBeGreaterThan(2)
  for (let index = 1; index < nestedWestFrames.length; index++) {
    expect(nestedWestFrames[index].right).toBeCloseTo(nestedWestFrames[0].right, 0)
    expect(nestedWestFrames[index].width).toBeGreaterThanOrEqual(nestedWestFrames[index - 1].width - 0.5)
    expect(nestedWestFrames[index].left).toBeLessThanOrEqual(nestedWestFrames[index - 1].left + 0.5)
  }
  await page.mouse.up()
  await expect.poll(() => proposalLayoutSaves).toBe(5)
  await expect(page.locator('.ambio-review__canvas .react-flow__handle')).toHaveCount(0)

  const beforePan = await viewport.getAttribute('style')
  await page.keyboard.down('d')
  await page.waitForTimeout(80)
  await page.keyboard.up('d')
  await expect.poll(() => viewport.getAttribute('style')).not.toBe(beforePan)
  await expect(page.locator('button button')).toHaveCount(0)

  // Review completion is the canonical commit, not a local navigation flag.
  // The exact daemon snapshot returned by finalization must be installed before
  // the live Floor mounts, including semantic nesting, memberships, and layout.
  await page.getByRole('button', { name: 'Done Reviewing' }).click()
  await expect.poll(() => proposalFinalizations).toBe(1)
  await expect(page.locator('.ambio-toolbar')).toBeVisible()
  const committed = await page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    return {
      systems: state.systems.map((system: any) => ({ id: system.id, name: system.name, parentId: system.parentId })),
      memberships: state.files
        .filter((file: any) => file.id === 'file_canvas' || file.id === 'file_layerzoom')
        .map((file: any) => ({ id: file.id, systemId: file.systemId })),
      layoutNodeIds: state.floorLayouts.map((layout: any) => layout.nodeId),
    }
  })
  expect(committed.systems).toEqual([
    { id: 'committed-canvas', name: 'Living Canvas', parentId: null },
    { id: 'committed-zoom', name: 'Semantic Zoom', parentId: 'committed-canvas' },
  ])
  expect(committed.memberships).toEqual([
    { id: 'file_canvas', systemId: 'committed-canvas' },
    { id: 'file_layerzoom', systemId: 'committed-zoom' },
  ])
  expect(committed.layoutNodeIds).toEqual(expect.arrayContaining([
    'committed-canvas',
    'committed-zoom',
    'file_canvas',
    'file_layerzoom',
  ]))
})

test('preserves tokenized app chrome geometry and toolbar interaction states', async () => {
  const toolbar = page.locator('.ambio-toolbar')
  const rail = page.locator('.ambio-sheet-rail')
  const [toolbarBox, railBox] = await Promise.all([toolbar.boundingBox(), rail.boundingBox()])

  expect(toolbarBox?.height).toBeCloseTo(82, 0)
  expect(railBox?.width).toBeCloseTo(250, 0)
  // Quiet project chrome (decision 2026-10-20): no footer with daemon health,
  // graph counts or index state.
  await expect(page.locator('.ambio-status-bar')).toHaveCount(0)

  const lasso = page.getByRole('button', { name: 'Lasso Select' })
  await lasso.hover()
  await expect.poll(() => lasso.evaluate(element => {
    const style = getComputedStyle(element)
    return { background: style.backgroundColor, color: style.color }
  })).toEqual({ background: 'rgb(238, 242, 236)', color: 'rgb(31, 57, 51)' })

  await lasso.click()
  const active = page.getByRole('button', { name: 'Lasso Select', pressed: true })
  await expect.poll(() => active.evaluate(element => {
    const style = getComputedStyle(element)
    return { border: style.borderColor, color: style.color }
  })).toEqual({ border: 'rgb(52, 106, 98)', color: 'rgb(36, 93, 85)' })
})

test('searches the project index and navigates to a keyboard-selected file', async () => {
  const toolbar = page.locator('.ambio-toolbar')
  const searchButton = toolbar.getByRole('button', { name: 'Search the project', exact: true })
  const firstPanelButton = toolbar.getByRole('group', { name: 'Right panels' }).getByRole('button').first()
  const mapBounds = (await searchButton.boundingBox())!
  const panelBounds = (await firstPanelButton.boundingBox())!
  expect(panelBounds.x - mapBounds.x - mapBounds.width).toBeCloseTo(5, 0)
  await toolbar.getByRole('button', { name: 'Code', exact: true }).click()
  expect(await searchButton.boundingBox()).toEqual(mapBounds)
  await searchButton.click()

  const searchDialog = page.getByRole('dialog', { name: 'Search the project' })
  const searchInput = searchDialog.getByRole('textbox', { name: 'Search the project' })
  const searchWindow = searchDialog
  await expect(searchDialog).toBeVisible()
  await expect(searchInput).toBeFocused()
  // Before typing it lists the map's systems, grouped and named; no extra headers or explanations.
  await expect(searchDialog.locator('.ambio-search-group').first()).toHaveText('Systems')
  await expect(searchDialog).not.toContainText(/On the map|Type to search|Systems, infrastructure, files and symbols/)

  await expect.poll(() => searchWindow.evaluate(element => {
    const style = getComputedStyle(element)
    return {
      background: style.backgroundColor,
      borderRadius: style.borderRadius,
      width: style.width,
    }
  })).toEqual({
    background: 'rgb(217, 215, 208)',
    borderRadius: '2px',
    width: '620px',
  })
  await expect.poll(() => searchInput.evaluate(element => {
    const style = getComputedStyle(element)
    return { background: style.backgroundColor, color: style.color }
  })).toEqual({ background: 'rgb(255, 254, 248)', color: 'rgb(24, 37, 31)' })

  await searchInput.fill('not-a-real-indexed-path')
  await expect(searchDialog).toContainText('No matches')

  await searchInput.fill('src/renderer')
  const results = searchDialog.getByRole('option')
  await expect(results).not.toHaveCount(0)
  await expect(results.first()).toHaveAttribute('aria-selected', 'true')
  await expect(results.first().locator('mark').first()).toHaveText('src/renderer')

  await searchInput.press('ArrowDown')
  await expect(results.nth(1)).toHaveAttribute('aria-selected', 'true')
  const resultId = await results.nth(1).getAttribute('id')
  expect(resultId).toBeTruthy()
  const fileId = resultId!.replace('ambio-search-result-', '')
  await searchInput.press('Enter')

  await expect(searchDialog).toHaveCount(0)
  await expect(toolbar.getByRole('button', { name: 'Map', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const selectedNode = page.locator(`.react-flow__node[data-id="${fileId}"]`)
  await expect(selectedNode).toBeVisible()
  await expect(selectedNode).toHaveClass(/selected/)

  await page.keyboard.press('ControlOrMeta+K')
  await expect(page.getByRole('dialog', { name: 'Search the project' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Search the project' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Search the project' })).toHaveCount(0)

  await page.setViewportSize({ width: 900, height: 700 })
  const compactBounds = await searchButton.boundingBox()
  await expect(searchButton).toBeInViewport()
  await toolbar.getByRole('button', { name: 'Code', exact: true }).click()
  expect(await searchButton.boundingBox()).toEqual(compactBounds)
})

test('⌘K finds systems, infrastructure and symbols, and a symbol opens its source', async () => {
  await page.route(/\/api\/symbols\/search\?/, route => route.fulfill({ json: { symbols: [{
    id: 'symbol_render_canvas', fileId: 'file_canvas', name: 'renderCanvas', kind: 'function',
    lineStart: 3, lineEnd: 6, relPath: 'src/renderer/canvas/AmbioCanvas.tsx',
  }] } }))
  await page.keyboard.press('ControlOrMeta+K')
  const searchDialog = page.getByRole('dialog', { name: 'Search the project' })
  const searchInput = searchDialog.getByRole('textbox', { name: 'Search the project' })
  await searchInput.fill('mcp')
  const results = searchDialog.getByRole('option')
  await expect(results.first()).toContainText('MCP Server')
  await expect(searchDialog).toContainText('Infrastructure')
  await expect(searchDialog.getByRole('option', { name: /MCP Protocol/ })).toBeVisible()
  await searchInput.press('Enter')
  await expect(searchDialog).toHaveCount(0)
  await expect(page.locator('.react-flow__node[data-id="sys_mcp"]')).toHaveClass(/selected/)

  await page.keyboard.press('ControlOrMeta+K')
  await searchInput.fill('renderCanv')
  const symbol = searchDialog.getByRole('option', { name: /renderCanvas/ })
  await expect(symbol).toContainText('function')
  await symbol.click()
  const source = page.getByRole('region', { name: /^renderCanvas in / })
  await expect(source).toBeVisible()
  await expect(source).toContainText('export function renderCanvas()')
  await expect(page.locator('.react-flow__node[data-id="file_canvas"]')).toBeAttached()
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(source).toHaveCount(0)

  // A sheet found from Code brings its drawing into view.
  await page.getByRole('button', { name: 'Code', exact: true }).click()
  await page.keyboard.press('ControlOrMeta+K')
  await searchInput.fill('runtime')
  const sheet = searchDialog.getByRole('option', { name: /Runtime Draft/ })
  await expect(searchDialog.locator('.ambio-search-group', { hasText: 'Sheets' })).toBeVisible()
  await page.screenshot({ path: 'test-results/search-sheets.png' })
  await sheet.click()
  await expect(searchDialog).toHaveCount(0)
  const rail = page.getByRole('complementary', { name: 'Drawings' })
  await expect(rail.getByRole('button', { name: 'Runtime Draft', exact: true })).toHaveAttribute('aria-current', 'page')
  await rail.getByRole('button', { name: /^The Floor/ }).click()
  await expect(rail.getByRole('button', { name: /^The Floor/ })).toHaveAttribute('aria-current', 'page')

  await page.getByRole('button', { name: 'Code', exact: true }).click()
  await page.keyboard.press('ControlOrMeta+K')
  await searchInput.fill('Checkout timeout')
  await searchDialog.getByRole('option', { name: /Checkout timeout/ }).click()
  await expect(page.getByRole('complementary', { name: 'Investigation: Checkout timeout' })).toBeVisible()
})

test('opens saved investigations and plays them back in the case panel', async () => {
  const openInvestigations = async () => {
    await page.getByRole('menubar').getByRole('menuitem', { name: 'Tools', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Saved Investigations…', exact: true }).click()
  }
  await openInvestigations()

  const menu = page.getByRole('dialog', { name: 'Saved investigations' })
  const capture = menu.getByRole('button', { name: /^Checkout timeout/ })
  await expect(menu).toBeVisible()
  await expect(capture).toBeVisible()
  await expect(capture).toContainText('2 events')
  await expect(capture).toContainText('fix/checkout@9fc31ab')

  const toolbarBox = await page.locator('.ambio-toolbar').boundingBox()
  const menuBox = await menu.boundingBox()
  expect(menuBox?.y).toBeGreaterThan(toolbarBox!.height - 12)
  // Sized to its one capture: the whole row shows, with no dead space under it.
  const captureBox = await capture.boundingBox()
  expect(captureBox!.y + captureBox!.height).toBeLessThanOrEqual(menuBox!.y + menuBox!.height + .5) // Fractional layout.
  expect(menuBox!.y + menuBox!.height - (captureBox!.y + captureBox!.height)).toBeLessThan(4)
  await expect.poll(() => menu.evaluate(element => {
    const style = getComputedStyle(element)
    return {
      background: style.backgroundColor,
      borderRadius: style.borderRadius,
      width: style.width,
    }
  })).toEqual({
    background: 'rgb(217, 215, 208)',
    borderRadius: '2px',
    width: '380px',
  })
  await expect(menu.getByRole('button', { name: 'Delete Checkout timeout' })).toBeAttached()

  // The help opens beside the list, never over it.
  await menu.getByRole('button', { name: 'How investigations work' }).click()
  const help = page.getByRole('region', { name: 'How investigations work' })
  await expect(help).toBeVisible()
  const helpBox = await help.boundingBox()
  expect(helpBox!.x).toBeGreaterThanOrEqual(menuBox!.x + menuBox!.width)
  await page.keyboard.press('Escape')
  await expect(help).toBeHidden()

  await capture.click()
  await expect(menu).toHaveCount(0)

  // A saved investigation plays back in the case panel; there is no separate
  // timeline or transport bar.
  const replay = page.getByRole('complementary', { name: 'Investigation: Checkout timeout' })
  await expect(replay).toBeVisible()
  await expect(page.getByRole('slider', { name: 'Investigation timeline' })).toHaveCount(0)
  await expect(replay.locator('.ambio-case__mode')).toHaveText('Replay')
  await expect(replay).toContainText('fix/checkout@9fc31ab4')
  await expect(replay.locator('.ambio-case__step')).toContainText('Checkout stalls after authorization')

  await replay.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(replay.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
  await replay.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect(replay.getByRole('button', { name: 'Play', exact: true })).toBeVisible()

  await replay.getByRole('button', { name: 'Exit replay' }).click()
  await expect(replay).toHaveCount(0)

  // The toolbar button opens the same popover, hanging from the button.
  const toolbarButton = page.locator('.ambio-toolbar').getByRole('button', { name: 'Investigations', exact: true })
  await toolbarButton.click()
  await expect(page.getByRole('dialog', { name: 'Saved investigations' })).toBeVisible()
  await expect(toolbarButton).toHaveAttribute('aria-expanded', 'true')
  const buttonBox = await toolbarButton.boundingBox()
  const anchoredBox = await page.getByRole('dialog', { name: 'Saved investigations' }).boundingBox()
  expect(Math.abs(anchoredBox!.x - buttonBox!.x)).toBeLessThan(2)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Saved investigations' })).toHaveCount(0)
})

test('keeps canvas utility chrome screen-sized, legible, and interactive', async () => {
  const minimap = page.locator('.ambio-canvas-minimap')
  const controls = page.getByRole('group', { name: 'Canvas view' })
  const depth = controls.getByRole('slider', { name: 'Canvas nesting depth' })
  const fit = controls.getByRole('button', { name: 'Fit view', exact: true })
  const infraTab = drawerButton(page, 'Infrastructure')
  const viewport = page.locator('.react-flow__viewport')
  const zoomOf = () => viewport.evaluate(element => new DOMMatrix(getComputedStyle(element).transform).a)

  // The canvas combines Depth and Fit beside the minimap.
  await expect(page.locator('.react-flow__controls')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Tidy Layout' })).toHaveCount(0)
  await expect(minimap).toBeVisible()
  await expect(fit).toBeVisible()
  await expect(infraTab).toBeVisible()

  const minimapBox = (await minimap.boundingBox())!
  // It has the shape of the map on screen.
  const mapBox = (await page.locator('.react-flow').first().boundingBox())!
  expect(Math.abs(minimapBox.width - Math.min(200, Math.max(56, 100 * mapBox.width / mapBox.height)))).toBeLessThan(1.5)
  expect(minimapBox.height).toBeCloseTo(100, 0)
  const controlsBox = (await controls.boundingBox())!
  expect(minimapBox.x - controlsBox.x - controlsBox.width).toBeCloseTo(8, 0)
  const fitBox = (await fit.boundingBox())!
  expect(controlsBox.y).toBeCloseTo(minimapBox.y, 0)
  expect(controlsBox.height).toBeCloseTo(minimapBox.height, 0)
  expect(fitBox.y + fitBox.height).toBeCloseTo(minimapBox.y + minimapBox.height, 0)
  await expect(controls.getByText('Depth', { exact: true })).toHaveCount(0)
  await expect(fit).toHaveText('')
  await expect.poll(() => minimap.evaluate(element => getComputedStyle(element).backgroundColor))
    .toBe('rgb(203, 201, 191)')

  await page.locator('.react-flow__pane').click({ position: { x: 400, y: 300 } })
  const initialZoom = await zoomOf()
  await page.keyboard.press('ControlOrMeta+=')
  await expect.poll(zoomOf).toBeGreaterThan(initialZoom)
  await page.keyboard.press('ControlOrMeta+-')
  await page.keyboard.press('ControlOrMeta+-')
  await expect.poll(zoomOf).toBeLessThan(initialZoom)
  await depth.press('ArrowDown')
  const zoomedOut = await zoomOf()
  await fit.click()
  // Fit uses tighter padding than the initial framing. Observe the camera
  // directly: React Flow's fit queue can also contain an unrelated request.
  await expect.poll(zoomOf).toBeGreaterThanOrEqual(initialZoom)
  expect(await zoomOf()).toBeGreaterThan(zoomedOut)
  await expect(depth).toHaveAttribute('aria-valuetext', 'Level 0 (top level)')

  await page.keyboard.press('ControlOrMeta+Shift+L')
  await expect(page.locator('.layout-transition')).toHaveCount(0, { timeout: 5_000 })

  await infraTab.click()
  await expect(page.getByRole('complementary', { name: 'Infrastructure' })).toBeVisible()
  await openDrawer(page, 'Drawings')
  await expect(infraTab).toBeVisible()
})

test('sheet rows expand independently, toggle extra layers and expose contextual actions', async () => {
  const draft = { id: 'sheet_second', workspaceId: 'demo', name: 'Offline Scene Replay with a readable two line title', purpose: '', kind: 'structure', folder: '', createdBy: 'user', revision: 1, createdAt: 1, updatedAt: 1 }
  let deleted = false
  let deleteAttempts = 0
  await page.route(/\/api\/sheets\/sheet_second(?:\?|$)/, async route => {
    const method = route.request().method()
    if (method === 'PUT') {
      draft.name = route.request().postDataJSON().name; draft.revision++
      await route.fulfill({ json: draft }); return
    }
    if (method === 'DELETE') {
      deleteAttempts++
      if (deleteAttempts === 1) {
        await route.fulfill({ status: 500, body: 'Could not delete the sheet. Try again.' })
        return
      }
      deleted = true
      await route.fulfill({ json: { ok: true } })
      return
    }
    await route.fulfill({ json: { sheet: draft, planned: [], plannedEdges: [], elements: [], annotations: [], layouts: [], removals: [] } })
  })
  await page.evaluate(sheet => (window as any).__ambioGraphStore.getState().applyDbPatch({ type: 'sheet:upserted', payload: sheet }), draft)
  const rail = page.getByRole('complementary', { name: 'Drawings' })
  const runtime = rail.getByRole('button', { name: 'Runtime Draft', exact: true })
  const second = rail.getByRole('button', { name: draft.name, exact: true })
  await rail.getByRole('button', { name: `Expand ${draft.name}`, exact: true }).click()
  await expect(rail.getByRole('button', { name: /^The Floor/ })).toHaveAttribute('aria-current', 'page')
  await expect(rail.getByRole('group', { name: `Contents of ${draft.name}`, exact: true })).toBeVisible()
  await runtime.click()
  await second.click({ modifiers: ['ControlOrMeta'] })
  await expect(runtime).toHaveAttribute('aria-current', 'page')
  await expect(second.locator('..')).toHaveClass(/row--visible/)
  await second.click({ modifiers: ['ControlOrMeta'] })
  await expect(second.locator('..')).not.toHaveClass(/row--visible/)
  await second.click()
  await expect(second).toHaveAttribute('aria-current', 'page')
  await expect(runtime.locator('..')).not.toHaveClass(/row--visible/)
  await runtime.click({ modifiers: ['ControlOrMeta'] })
  await expect(runtime.locator('..')).toHaveClass(/row--visible/)
  await second.click({ modifiers: ['ControlOrMeta'] })
  await expect(runtime).toHaveAttribute('aria-current', 'page')
  // Context menus work by mouse and keyboard without activating the sheet.
  await second.click({ button: 'right' })
  let menu = page.getByRole('menu', { name: `Actions for ${draft.name}`, exact: true })
  await expect(menu.getByRole('menuitem', { name: 'Rename…' })).toBeFocused()
  await page.keyboard.press('End')
  await expect(menu.getByRole('menuitem', { name: 'Delete sheet…' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).not.toBeVisible()
  await rail.getByRole('button', { name: `Actions for ${draft.name}`, exact: true }).focus()
  await page.keyboard.press('Shift+F10')
  await menu.getByRole('menuitem', { name: 'Rename…' }).click()
  await rail.getByRole('textbox', { name: 'Sheet name', exact: true }).fill('Offline Replay')
  await rail.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(rail.getByRole('button', { name: 'Offline Replay', exact: true })).toBeVisible()
  await expect(rail.getByRole('group', { name: 'Contents of Offline Replay', exact: true })).toBeVisible()
  await expect(runtime).toHaveAttribute('aria-current', 'page')
  const actions = rail.getByRole('button', { name: 'Actions for Offline Replay', exact: true })
  await actions.click()
  menu = page.getByRole('menu', { name: 'Actions for Offline Replay', exact: true })
  const deleteItem = menu.getByRole('menuitem', { name: 'Delete sheet…' })
  await deleteItem.click()
  const dialog = page.getByRole('alertdialog', { name: 'Delete sheet?' })
  await expect(dialog).toHaveAccessibleDescription('Offline Replay and its contents will be permanently deleted.')
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(actions).toBeFocused()
  expect(deleteAttempts).toBe(0)

  await actions.click()
  await deleteItem.click()
  const confirmDelete = dialog.getByRole('button', { name: 'Delete sheet', exact: true })
  await confirmDelete.click()
  await expect(dialog.getByRole('alert')).toHaveText('Could not delete the sheet. Try again.')
  await expect(confirmDelete).toBeEnabled()
  await confirmDelete.click()
  await expect.poll(() => deleted).toBe(true)
  await expect(rail.getByRole('button', { name: 'Offline Replay', exact: true })).toHaveCount(0)
  await expect(runtime).toHaveAttribute('aria-current', 'page')
})

test('preserves sheet rail hierarchy, layer visibility, and Floor navigation', async () => {
  const rail = page.getByRole('complementary', { name: 'Drawings' })
  const floor = rail.getByRole('button', { name: /The Floor/ })
  const runtime = rail.getByRole('button', { name: 'Runtime Draft', exact: true })
  const expand = rail.getByRole('button', { name: 'Expand Runtime Draft' })

  await expect(rail.locator('.ambio-drawer__title')).toHaveText('Drawings')
  await expect(rail.getByText('Live model', { exact: true })).toBeVisible()
  await expect(rail.getByText('Overlay sheets', { exact: true })).toBeVisible()
  await expect(rail.getByText('STR', { exact: true })).toHaveCount(0)
  await expect(floor).toHaveAttribute('aria-current', 'page')
  await expect(expand).toHaveAttribute('aria-expanded', 'false')
  await expand.click()
  await expect(floor).toHaveAttribute('aria-current', 'page')
  await expect(rail.getByRole('group', { name: 'Contents of Runtime Draft' })).toBeVisible()

  await runtime.click()
  await expect(runtime).toHaveAttribute('aria-current', 'page')
  await expect.poll(() => runtime.evaluate(element => parseFloat(getComputedStyle(element).paddingRight))).toBeLessThan(10)
  // The sheet is named in the rail only; the toolbar does not repeat it.
  await expect(page.locator('.ambio-location')).not.toContainText('Runtime Draft')
  await expect(runtime.locator('..')).toHaveClass(/row--visible/)
  await expect(page.locator('.ambio-sheet-palette')).toBeVisible()
  await expect(page.locator('.ambio-sheet-palette__item')).toHaveCount(6)

  await floor.click()
  await expect(floor).toHaveAttribute('aria-current', 'page')
  await expect(runtime.locator('..')).not.toHaveClass(/row--visible/)
  await expect(page.locator('.ambio-sheet-palette')).toHaveCount(0)
  await expect.poll(() => runtime.evaluate(element => {
    const style = getComputedStyle(element)
    return { color: style.color, background: getComputedStyle(element.parentElement!).backgroundColor }
  })).toEqual({ color: 'rgb(38, 51, 47)', background: 'rgb(231, 229, 223)' })

  const addSheet = rail.getByRole('button', { name: 'Create new overlay sheet' })
  await addSheet.click()
  // The + asks what the sheet starts with.
  const kinds = page.getByRole('menu', { name: 'New overlay sheet' })
  await expect(addSheet).toHaveAttribute('aria-expanded', 'true')
  await expect(kinds.getByRole('menuitem')).toHaveText([/^Blank sheet/, /^Copy of the Floor/])
  await expect(kinds.getByRole('menuitem').first()).toBeFocused()
  await page.screenshot({ path: 'test-results/new-sheet-menu.png' })
  await kinds.getByRole('menuitem', { name: /^Blank sheet/ }).click()
  await expect(kinds).toBeHidden()
  const nameInput = rail.getByRole('textbox', { name: 'New sheet name' })
  await expect(nameInput).toBeVisible()
  await expect(nameInput).toBeFocused()
  await expect(nameInput).toHaveValue('New Sheet')
  await expect.poll(() => nameInput.evaluate(input => ({
    start: (input as HTMLInputElement).selectionStart,
    end: (input as HTMLInputElement).selectionEnd,
  }))).toEqual({ start: 0, end: 'New Sheet'.length })
  await expect.poll(() => nameInput.evaluate(element => {
    const style = getComputedStyle(element)
    return { color: style.color, background: style.backgroundColor }
  })).toEqual({ color: 'rgb(23, 36, 31)', background: 'rgb(255, 254, 248)' })
  await expect(addSheet).toBeDisabled()
  await nameInput.press('Escape')
  await expect(nameInput).toHaveCount(0)
  await expect(addSheet).toBeEnabled()
  await expect(addSheet).toHaveAttribute('aria-expanded', 'false')
  // It can be cancelled without the keyboard too, and nothing is created.
  const sheetsBefore = await rail.locator('.ambio-sheet-entry').count()
  await addSheet.click()
  await page.getByRole('menu', { name: 'New overlay sheet' }).getByRole('menuitem', { name: /^Blank sheet/ }).click()
  await expect(nameInput).toBeVisible()
  await page.locator('.ambio-sheet-rail__row--creating').screenshot({ path: 'test-results/new-sheet-row.png' })
  await nameInput.fill('')
  await expect(rail.getByRole('button', { name: 'Create sheet' })).toBeDisabled()
  await rail.getByRole('button', { name: 'Cancel new sheet' }).click()
  await expect(nameInput).toHaveCount(0)
  await expect(addSheet).toBeFocused()
  await expect(rail.locator('.ambio-sheet-entry')).toHaveCount(sheetsBefore)
})

test('uses the shared workbench dialog system without dropping form behavior', async () => {
  // Files begin behind collapsed semantic-zoom containers. Navigate to their
  // shared system through the product search path, then create a deliberate
  // multi-file selection without depending on overview DOM materialization.
  const canvasFile = await revealFileNode('file_canvas')
  // Fit their common system so both files are actually in the camera. Fitting
  // each file in turn leaves the first one offscreen once navigation is correct.
  await page.keyboard.press('ControlOrMeta+K')
  await page.getByRole('textbox', { name: 'Search the project' }).fill('Canvas Renderer')
  await page.getByRole('option').first().click()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const storeFile = page.locator('.react-flow__node[data-id="file_store"]')
  await expect(storeFile).toBeVisible()
  await canvasFile.click({ position: { x: 10, y: 10 } })
  // macOS routes Ctrl+click to the context menu, so the additive modifier has
  // to follow the host. The canvas accepts Meta, Control and Shift alike.
  const additiveModifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  // Stay on the card background: its disabled language badge consumes clicks.
  await storeFile.click({ position: { x: 10, y: 10 }, modifiers: [additiveModifier] })

  const selectionActions = page.locator('.ambio-selection-actions')
  await expect(selectionActions).toBeVisible()
  await expect(selectionActions.locator('.ambio-selection-actions__summary')).toContainText(/\d+\s*items selected/i)
  await expect.poll(() => selectionActions.evaluate(element => {
    const style = getComputedStyle(element)
    return { border: style.borderColor, radius: style.borderRadius }
  })).toEqual({ border: 'rgb(98, 109, 104)', radius: '2px' })

  const newSheetButton = page.getByRole('button', { name: 'New Sheet', exact: true })
  await expect(newSheetButton).toBeVisible()
  await newSheetButton.click()
  const backdrop = page.locator('.ambio-dialog-backdrop')
  const surface = page.getByRole('dialog', { name: 'New Sheet' })
  await expect(surface).toBeVisible()
  await expect(surface.getByRole('heading', { name: 'New Sheet' })).toBeVisible()
  await expect(surface.getByRole('textbox', { name: 'Sheet name' })).toBeFocused()
  await expect(surface.getByRole('textbox', { name: /Purpose/ })).toBeVisible()
  await expect(surface).toContainText(/Starting the sheet with \d+ files/)

  const backdropColor = await backdrop.evaluate(element => getComputedStyle(element).backgroundColor)
  const surfaceBox = await surface.boundingBox()
  const surfaceStyle = await surface.evaluate(element => {
    const style = getComputedStyle(element)
    return {
      background: style.backgroundColor,
      padding: style.padding,
      borderRadius: style.borderRadius,
    }
  })
  const contentStyle = await surface.locator('.ambio-dialog-content').evaluate(element => {
    const style = getComputedStyle(element)
    return { color: style.color, padding: style.padding }
  })
  expect(backdropColor).toBe('rgba(18, 23, 21, 0.66)')
  expect(surfaceBox?.width).toBeCloseTo(420, 0)
  expect(surfaceStyle).toEqual({
    background: 'rgb(229, 227, 220)',
    padding: '0px',
    borderRadius: '2px',
  })
  expect(contentStyle).toEqual({ color: 'rgb(38, 51, 47)', padding: '18px' })

  await surface.getByRole('button', { name: 'Cancel' }).click()
  await expect(surface).toHaveCount(0)

  await selectionActions.getByRole('button', { name: 'Group into System' }).click()
  const systemDialog = page.getByRole('dialog', { name: 'New System' })
  await expect(systemDialog.getByRole('textbox', { name: 'System name' })).toBeFocused()
  await expect(systemDialog.getByRole('textbox', { name: /Description/ })).toBeVisible()
  await expect(systemDialog).toContainText(/Grouping \d+ selected files/)
  await systemDialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(systemDialog).toHaveCount(0)

  await selectionActions.getByRole('button', { name: 'Message agent', exact: true }).click()
  const agentDialog = page.getByRole('complementary', { name: 'Agent inbox' })
  await expect(agentDialog.getByRole('textbox', { name: 'Instruction for your agent' })).toBeVisible()
  // Only an agent Ambio runs takes a message; with none found, there is nothing to send to.
  await expect(agentDialog).toContainText('Talk to your agent')
  await expect(agentDialog.getByRole('button', { name: 'Choose an agent', exact: true })).toBeDisabled()
  await page.screenshot({path:'test-results/inbox-empty.png'})
  await agentDialog.getByRole('button', { name: 'Close agent inbox' }).click()
  await expect(agentDialog).toHaveCount(0)
})

test('opens the categorized infrastructure browser from the infrastructure sidebar', async () => {
  await expect(page.getByRole('button', { name: 'Add infra' })).toHaveCount(0)
  await (await openDrawer(page, 'Infrastructure')).getByRole('button', { name: 'Add infrastructure', exact: true }).click()

  const picker = page.getByRole('dialog', { name: 'Choose infrastructure' })
  await expect(picker).toBeVisible()
  const catalogWindow = picker.locator('.ambio-infra-picker__window')
  const catalog = picker.locator('.ambio-infra-picker__catalog')
  const search = picker.getByRole('textbox', { name: 'Search infrastructure catalog' })
  await expect(search).toBeFocused()
  await expect(picker.getByRole('button', { name: 'Database', exact: true })).toBeVisible()
  await expect(picker.getByRole('button', { name: 'Infrastructure type' })).toHaveAttribute('aria-pressed', 'true')
  await expect(picker.getByRole('button', { name: 'Provider' })).toBeVisible()

  await expect.poll(() => catalogWindow.evaluate(element => {
    const style = getComputedStyle(element)
    return {
      background: style.backgroundColor,
      borderRadius: style.borderRadius,
      width: style.width,
    }
  })).toEqual({
    background: 'rgb(217, 215, 208)',
    borderRadius: '2px',
    width: '960px',
  })
  await expect.poll(() => catalog.evaluate(element => getComputedStyle(element).backgroundColor))
    .toBe('rgb(240, 238, 230)')
  await expect.poll(() => search.evaluate(element => {
    const style = getComputedStyle(element)
    return { background: style.backgroundColor, color: style.color }
  })).toEqual({ background: 'rgb(255, 254, 248)', color: 'rgb(24, 37, 31)' })

  await search.fill('OpenAI')
  await expect(picker.getByRole('button', { name: /OpenAI API/ })).toBeVisible()
  await expect(picker.getByRole('button', { name: /Amazon RDS/ })).toHaveCount(0)
  await search.clear()

  await picker.getByRole('button', { name: 'Database', exact: true }).click()
  await expect(picker.getByRole('button', { name: /Amazon RDS/ })).toBeVisible()
  await expect(picker.getByRole('button', { name: /OpenAI API/ })).toHaveCount(0)

  await picker.getByRole('button', { name: 'Provider' }).click()
  await expect(picker.getByText('aws', { exact: true })).toBeVisible()
  const rdsService = picker.getByRole('button', { name: /Amazon RDS/ })
  await rdsService.click()
  await expect(rdsService).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => rdsService.evaluate(element => getComputedStyle(element).backgroundColor))
    .toBe('rgb(223, 234, 230)')
  await expect(picker.getByRole('textbox', { name: /Name/ })).toHaveAttribute('placeholder', /Primary Amazon RDS/)
  await expect(picker.getByRole('button', { name: 'Add to Canvas' })).toBeEnabled()

  await picker.getByRole('button', { name: 'Close infrastructure picker' }).click()
  await expect(picker).toHaveCount(0)
  await openDrawer(page, 'Drawings')
  await expect(page.getByRole('complementary', { name: 'Infrastructure' })).toHaveCount(0)
})

test('double-clicking a file opens its code; its properties are on the right-click menu', async () => {
  const node = await revealFileNode('file_canvas')
  await node.dblclick({ position: { x: 12, y: 12 }, force: true })
  const editor = page.getByRole('region', { name: 'src/renderer/canvas/AmbioCanvas.tsx in src/renderer/canvas/AmbioCanvas.tsx' })
  await expect(editor.locator('.cm-content')).toContainText('export function renderCanvas()')
  // The file itself was opened: nothing is highlighted, and it starts at the top.
  await expect(editor.locator('.source-preview-line-highlighted')).toHaveCount(0)
  await expect(editor.locator('.source-preview-statusline')).toContainText('Ln 1, Col 1')
  await expect(page.getByRole('complementary', { name: 'File properties' })).toHaveCount(0)
  await expect(node).toHaveClass(/selected/)
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(editor).toHaveCount(0)


  await node.click({ button: 'right', position: { x: 12, y: 12 }, force: true })
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem').first()).toHaveText('Open Code in Ambio')
  await menu.getByRole('menuitem', { name: 'Properties' }).click()
  await expect(page.getByRole('complementary', { name: 'File properties' })).toBeVisible()
  await page.getByRole('complementary', { name: 'File properties' }).getByRole('button', { name: 'Close properties' }).click()

  await node.click({ button: 'right', position: { x: 12, y: 12 }, force: true })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Open Code in Ambio' }).click()
  await expect(editor.locator('.cm-content')).toContainText('export function renderCanvas()')

  // With the whole file open and nothing selected, Ask agent attaches the file itself, once,
  // even though it is also selected on the map.
  await editor.locator('.cm-content').click({ button: 'right' })
  await page.getByRole('menu', { name: 'Code', exact: true }).getByRole('menuitem', { name: /^Ask Agent About This/ }).click()
  await expect(editor).toBeVisible()
  const attachments = page.locator('.ambio-inbox__attachments')
  await expect(attachments.getByRole('button', { name: 'src/renderer/canvas/AmbioCanvas.tsx', exact: true })).toHaveCount(1)
  await expect(page.getByRole('textbox', { name: 'Instruction for your agent' })).toHaveValue('')
  await attachments.getByRole('button', { name: 'src/renderer/canvas/AmbioCanvas.tsx', exact: true }).click()
  await page.getByRole('button', { name: 'Map', exact: true }).click()

  // Closing the editor keeps the file open: the next file opens in a second tab beside it.
  await page.route(/\/api\/files\/file_store\/source\?/, route => route.fulfill({ json: { fileId: 'file_store', relPath: 'src/renderer/store/graphStore.ts', language: 'typescript', lineCount: 1, content: 'export const store = 1\n', hash: 's1', editable: true } }))
  await page.keyboard.press('ControlOrMeta+K')
  await page.getByRole('textbox', { name: 'Search the project' }).fill('src/renderer/store/graphStore.ts')
  await page.getByRole('option').first().click()
  const storeNode = page.locator('.react-flow__node[data-id="file_store"]')
  await expect(storeNode).toBeInViewport()
  await page.waitForTimeout(900)
  await storeNode.dblclick({ position: { x: 12, y: 12 }, force: true })
  const front = page.locator('#ambio-code-workspace:not([hidden])')
  const openFiles = page.getByRole('tablist', { name: 'Open files', exact: true })
  await expect(openFiles.getByRole('tab')).toHaveText(['AmbioCanvas.tsx', 'graphStore.ts'])
  await expect(openFiles.getByRole('tab', { name: 'graphStore.ts' })).toHaveAttribute('aria-selected', 'true')
  // A tab's right-click menu closes the others.
  await openFiles.getByRole('tab', { name: 'graphStore.ts' }).click({ button: 'right' })
  await page.getByRole('menu', { name: 'Tab' }).getByRole('menuitem', { name: 'Close Others' }).click()
  await expect(openFiles.getByRole('tab')).toHaveText(['graphStore.ts'])
  await page.getByRole('button', { name: 'Close graphStore.ts', exact: true }).click()
  await expect(page.locator('.source-preview-empty')).toBeVisible()
  await page.unroute(/\/api\/files\/file_store\/source\?/)
  await page.evaluate(() => (window as any).__ambioSourcePreviewStore.getState().close())
})

test('opens the workbench properties inspector without changing canvas selection behavior', async () => {
  const node = await revealFileNode('file_canvas')
  await node.click({ button: 'right', position: { x: 12, y: 12 }, force: true })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Properties' }).click()

  const inspector = page.getByRole('complementary', { name: 'File properties' })
  await expect(inspector).toBeVisible()
  await expect(inspector.getByRole('heading', { name: 'AmbioCanvas.tsx' })).toBeVisible()
  await expect(inspector.getByRole('heading', { name: 'General' })).toBeVisible()
  await expect(inspector).toContainText('Language')
  await expect(inspector).toContainText('420')
  await expect(node).toHaveClass(/selected/)

  await expect.poll(() => inspector.evaluate(element => {
    const style = getComputedStyle(element)
    return {
      width: style.width,
      background: style.backgroundColor,
      color: style.color,
    }
  })).toEqual({
    width: '286px',
    background: 'rgb(229, 227, 220)',
    color: 'rgb(38, 51, 47)',
  })

  await inspector.getByRole('button', { name: 'Close properties' }).click()
  await expect(inspector).toHaveCount(0)
  await expect(node).toHaveClass(/selected/)
})

test('opens source symbols in the workbench code preview without losing syntax context', async () => {
  const node = await revealFileNode('file_canvas')
  const box = await node.boundingBox()
  expect(box).not.toBeNull()
  if (!box) return

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < 15; i += 1) {
    await page.mouse.wheel(0, -100)
  }

  const symbol = node.getByTitle('Open renderCanvas in source')
  await expect(symbol).toBeVisible()
  await symbol.click()

  const preview = page.getByRole('region', { name: /renderCanvas in src\/renderer\/canvas\/AmbioCanvas\.tsx/ })
  const code = preview.locator('.source-preview-code')
  await expect(preview).toBeVisible()
  await expect(preview.locator('.cm-content')).toBeFocused()
  await expect(code).toContainText('const ready = true')
  await expect(code.locator('.source-preview-line-highlighted')).toHaveCount(4)

  await expect.poll(() => preview.evaluate(element => {
    const style = getComputedStyle(element)
    return {
      background: style.backgroundColor,
      borderRadius: style.borderRadius,
      height: style.height,
      width: style.width,
    }
  })).toEqual({
    background: 'rgb(217, 215, 208)',
    borderRadius: '0px',
    height: '818px',
    width: '1400px',
  })
  const rail = (await preview.getByRole('tablist', { name: 'Open files', exact: true }).boundingBox())!
  const body = (await code.boundingBox())!
  expect(body.x).toBeCloseTo(rail.x)
  expect(body.y).toBeCloseTo(rail.y + rail.height)

  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(preview).toHaveCount(0)
  await expect(node).toBeVisible()
})

test('keeps resize chrome screen-sized and attached while resizing', async () => {
  const node = await revealFileNode('file_canvas')
  await node.click({ position: { x: 12, y: 12 }, force: true })
  await expect(node).toHaveClass(/selected/)

  const handles = await expectResizeChrome('file_canvas')

  const initialNode = await node.boundingBox()
  expect(initialNode).not.toBeNull()

  const right = page.locator('[data-resize-direction="right"]')
  const anchor = await right.boundingBox()
  expect(anchor).not.toBeNull()
  if (!anchor || !initialNode) return

  await page.mouse.move(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2)
  await page.mouse.down()
  await page.mouse.move(anchor.x + anchor.width / 2 + 36, anchor.y + anchor.height / 2, { steps: 12 })
  await page.mouse.up()

  const resizedNode = await node.boundingBox()
  expect(resizedNode).not.toBeNull()
  expect(resizedNode!.x).toBeCloseTo(initialNode.x, 0)
  expect(resizedNode!.y).toBeCloseTo(initialNode.y, 0)
  expect(resizedNode!.width).toBeGreaterThan(initialNode.width + 25)
  expect(resizedNode!.height).toBeCloseTo(initialNode.height, 0)
})

test('supports click, pane deselection, and partial lasso selection', async () => {
  const node = page.locator('.react-flow__node[data-id="sys_shared"]')
  await node.click()
  await expect(node).toHaveClass(/selected/)

  await page.locator('.react-flow__pane').click({ position: { x: 1000, y: 650 } })
  await expect(node).not.toHaveClass(/selected/)

  await page.getByRole('button', { name: 'Lasso Select' }).click()
  await expect(page.getByRole('button', { name: 'Lasso Select', pressed: true })).toBeVisible()
  const box = await node.boundingBox()
  expect(box).not.toBeNull()
  if (!box) return

  await page.mouse.move(box.x - 8, box.y - 8)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(node).toHaveClass(/selected/)
})

test('drags a root node fluidly and keeps its persisted final frame', async () => {
  const node = page.locator('.react-flow__node[data-id="sys_shared"]')
  // Measured during the opening camera fit, the box is stale: the press misses
  // the node and the fit's own movement looks like the drag.
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const before = await node.boundingBox()
  expect(before).not.toBeNull()
  if (!before) return

  const start = { x: before.x + before.width / 2, y: before.y + before.height / 2 }
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + 48, start.y + 32, { steps: 12 })
  await page.mouse.up()

  const after = await node.boundingBox()
  expect(after).not.toBeNull()
  expect(after!.x).toBeGreaterThan(before.x + 35)
  expect(after!.y).toBeGreaterThan(before.y + 20)
  await expect(node).toHaveClass(/selected/)
})

test('persists a container reparenting drop as one layout batch', async () => {
  let persistedParent: string | null | undefined
  let recordedNest: unknown
  page.on('request', request => {
    if (request.url().includes('/api/architecture/edits') && request.method() === 'POST') {
      recordedNest = (request.postDataJSON() as { edits?: unknown[] }).edits?.[0]
    }
    if (!request.url().includes('/api/layout/batch') || request.method() !== 'POST') return
    const payload = request.postDataJSON() as { layouts?: Array<{ nodeId: string; parentNodeId: string | null }> }
    const moved = payload.layouts?.find(layout => layout.nodeId === 'sys_shared')
    if (moved) persistedParent = moved.parentNodeId
  })

  const source = page.locator('.react-flow__node[data-id="sys_shared"]')
  const target = page.locator('.react-flow__node[data-id="sys_canvas"]')
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const sourceBox = await source.boundingBox()
  const targetBox = await target.boundingBox()
  expect(sourceBox).not.toBeNull()
  expect(targetBox).not.toBeNull()
  if (!sourceBox || !targetBox) return

  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(
    targetBox.x + targetBox.width - 20,
    targetBox.y + targetBox.height - 20,
    { steps: 16 },
  )
  await page.mouse.up()

  await expect.poll(() => persistedParent).toBe('sys_canvas')
  // On the Floor, placement is meaning: the nest is recorded as the user's
  // edit before the layout lands (docs/PRODUCT.md §2).
  expect(recordedNest).toEqual({ op: 'nest', systemId: 'sys_shared', parentId: 'sys_canvas' })
})

test('an agent-nested Floor system is saved at its fitted size and reopens that way', async () => {
  const writes: Array<{ nodeId: string; parentNodeId: string | null; width: number; height: number }> = []
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/api/layout/batch')) {
      writes.push(...request.postDataJSON().layouts)
    }
  })
  const grouped = await page.evaluate(() => {
    const store = (window as any).__ambioGraphStore
    const state = store.getState()
    const parent = { ...state.systems[0], id: 'sys_fit_group', name: 'Fit group', parentId: null,
      source: 'agent', positionX: 0, positionY: 0, width: null, height: null }
    const child = { ...parent, id: 'sys_fit_child', name: 'Fit child' }
    const file = { ...state.files[0], id: 'file_fit_child', systemId: child.id, relPath: 'fit.js' }
    const childLayout = { workspaceId: parent.workspaceId, nodeId: child.id, nodeType: 'system', parentNodeId: null,
      parentNodeType: null, containmentKind: 'root', positionX: 3000, positionY: 200, width: 600, height: 440,
      scale: 1, interiorScale: 1, updatedAt: 0 }
    const fileLayout = { ...childLayout, nodeId: file.id, nodeType: 'file', parentNodeId: child.id,
      parentNodeType: 'system', containmentKind: 'part_of', positionX: 12, positionY: 35, width: 220, height: 110 }
    store.setState({ systems: [...state.systems, child], files: [...state.files, file],
      floorLayouts: [...state.floorLayouts, childLayout, fileLayout] })
    store.getState().applyDbPatch({ type: 'system:upserted', payload: parent })
    return { ...child, parentId: parent.id }
  })
  await expect.poll(() => writes.find(row => row.nodeId === grouped.parentId)).toMatchObject({ width: 320, height: 220 })

  await page.evaluate(system => (window as any).__ambioGraphStore.getState().applyDbPatch({ type: 'system:upserted', payload: system }), grouped)
  await expect.poll(() => writes.find(row => row.nodeId === grouped.id && row.parentNodeId === grouped.parentId))
    .toMatchObject({ width: 320, height: 220 })
  const child = page.locator(`.react-flow__node[data-id="${grouped.id}"]`)
  const revealNested = async () => {
    const depth = page.getByRole('slider', { name: 'Canvas nesting depth' })
    await depth.press('Home')
    await depth.press('ArrowDown')
    await depth.press('ArrowDown')
    await page.getByRole('button', { name: 'Fit view' }).click()
  }
  await revealNested()
  await expect(child).toHaveCSS('width', '320px')

  const snapshot = await page.evaluate(() => {
    const { currentProject, systems, files, dependencies, infraNodes, floorLayouts } = (window as any).__ambioGraphStore.getState()
    return { workspaceId: currentProject.id, systems, files, dependencies, infraNodes, floorLayouts }
  })
  await page.reload()
  await expect(page.locator('.ambio-toolbar')).toBeVisible()
  await page.evaluate(data => (window as any).__ambioGraphStore.getState().applySnapshot(data), snapshot)
  await revealNested()
  await expect(child).toHaveCSS('width', '320px')
  await expect(child).toHaveCSS('height', '220px')
})

test('Floor edits to meaning are recorded: Delete ungroups a system, its title renames it', async () => {
  const sent: unknown[] = []
  page.on('request', request => {
    if (request.url().includes('/api/architecture/edits') && request.method() === 'POST') {
      sent.push(...((request.postDataJSON() as { edits?: unknown[] }).edits ?? []))
    }
  })
  const system = page.locator('.react-flow__node[data-id="sys_shared"]')
  await system.click()
  await expect(system).toHaveClass(/selected/)
  await page.keyboard.press('Delete')
  await expect.poll(() => sent).toContainEqual({ op: 'ungroup', systemId: 'sys_shared' })

  // Whichever title the current zoom shows (centred or tab) is the editable one.
  const title = page.locator('.react-flow__node[data-id="sys_canvas"] [data-node-editable="true"]:visible').first()
  await title.dblclick()
  const input = page.locator('.react-flow__node[data-id="sys_canvas"] input')
  await expect(input).toBeVisible()
  await input.fill('Rendering')
  await input.press('Enter')
  await expect.poll(() => sent).toContainEqual({ op: 'rename', systemId: 'sys_canvas', name: 'Rendering' })
})

test('a change that needs code opens a work order instead of happening on the Floor', async () => {
  let proposed: { nodeId?: string } | undefined
  page.on('request', request => {
    if (request.url().includes('/api/sheets/sheet_new/removals') && request.method() === 'POST') {
      proposed = request.postDataJSON() as { nodeId?: string }
    }
  })
  const file = await revealFileNode('file_canvas')
  await file.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete This File…' }).click()
  // The removal is drawn on a new sheet, which goes with the order.
  await expect.poll(() => proposed?.nodeId).toBe('file_canvas')
  const instruction = page.locator('textarea').first()
  await expect(instruction).toBeVisible()
  await expect(instruction).toHaveValue(/^Delete src\/renderer\/canvas\/AmbioCanvas\.tsx\./)
  await expect(page.getByLabel('Removed on this sheet')).toContainText('file_canvas')
})

test('drawing a dependency on the Floor starts a sheet proposing it, ready to send', async () => {
  let edge: { srcLive?: string; dstLive?: string; kind?: string } | undefined
  page.on('request', request => {
    if (request.url().includes('/api/sheets/sheet_new/planned-edges') && request.method() === 'POST') {
      edge = request.postDataJSON() as typeof edge
    }
  })
  const from = page.locator('.react-flow__node[data-id="sys_shared"] .react-flow__handle[data-handleid="source-right"]')
  const to = page.locator('.react-flow__node[data-id="sys_mcp"] .react-flow__handle[data-handleid="target-top"]')
  const start = await from.boundingBox()
  const end = await to.boundingBox()
  expect(start && end).toBeTruthy()
  await page.mouse.move(start!.x + start!.width / 2, start!.y + start!.height / 2)
  await page.mouse.down()
  await page.mouse.move(end!.x + end!.width / 2, end!.y + end!.height / 2, { steps: 12 })
  await page.mouse.up()
  await expect.poll(() => edge).toMatchObject({ kind: 'DEPENDS_ON', srcLive: 'sys_shared', dstLive: 'sys_mcp' })
  await expect(page.locator('textarea').first()).toHaveValue(/^Make Shared Types use MCP Server/)
})

test('an agent-drawn sheet cannot go unnoticed, and a rejection can say why', async () => {
  const agentSheet = {
    id: 'sheet_agent', workspaceId: 'demo', name: 'Agent Plan', purpose: '', kind: 'structure',
    folder: '', createdBy: 'agent', revision: 1, createdAt: 9, updatedAt: 9,
  }
  const proposal = {
    id: 'plan_queue', sheetId: 'sheet_agent', workspaceId: 'demo', kind: 'system', name: 'Job Queue',
    declaredPath: '', members: '[]', metadata: '{}', status: 'planned', approvalStatus: 'pending',
    realizedFileId: null, notes: '', shape: '', color: '', positionX: 400, positionY: 300,
    width: 320, height: 200, scale: 1, parentSystemId: null, createdBy: 'agent',
  }
  let decided: { decision?: string } | undefined
  await page.route(/\/api\/sheets\/sheet_agent\?/, route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ sheet: agentSheet, elements: [], annotations: [], planned: [proposal], plannedEdges: [], layouts: [], removals: [] }),
  }))
  await page.route(/\/api\/sheets\/sheet_agent\/review$/, async route => {
    decided = route.request().postDataJSON()
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ sheet: { ...agentSheet, revision: 2 }, planned: [{ ...proposal, approvalStatus: decided?.decision }], plannedEdges: [] }) })
  })
  await page.evaluate(sheet => {
    (window as unknown as { __ambioGraphStore: { getState: () => { applyDbPatch: (patch: unknown) => void } } })
      .__ambioGraphStore.getState().applyDbPatch({ type: 'sheet:upserted', payload: sheet })
  }, agentSheet)

  await expect(page.getByText('An agent drew a sheet: Agent Plan')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Agent Plan', exact: true })).toBeVisible()
  await expect(page.locator('.ambio-sheet-rail__new')).toHaveCount(0)
  await page.getByRole('button', { name: 'Open Sheet' }).click()
  const review = page.getByLabel('Agent proposals to review')
  await expect(review).toContainText('Job Queue')
  await expect(page.locator('.react-flow__node[data-id="planned:plan_queue"]')).toHaveAttribute('data-proposal', 'pending')
  await expect(page.locator('.ambio-sheet-rail__new')).toHaveCount(0)
  // Opening the sheet answers the invitation; it does not linger over the sheet.
  await expect(page.getByText('An agent drew a sheet: Agent Plan')).toHaveCount(0)
  // The stencils sit in the map's corner, and below the drawer's buttons once it is closed.
  const checkPalette = async (above: number) => {
    const inset = async () => {
      const canvas = (await page.locator('[data-ambio-canvas]').first().boundingBox())!
      const stencil = (await page.locator('.ambio-sheet-palette').boundingBox())!
      return [Math.round(stencil.x - canvas.x), Math.round(stencil.y - canvas.y), stencil.y + stencil.height <= canvas.y + canvas.height]
    }
    await expect.poll(inset).toEqual([12, 12 + above, true])
  }
  await checkPalette(0)
  await page.setViewportSize({ width: 900, height: 600 })
  await checkPalette(0)
  await closeDrawer(page)
  await checkPalette(34)
  await openDrawer(page, 'Drawings')
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.screenshot({ path: 'test-results/sheet-proposal-review.png' })
  // A proposal's name takes you to it on the sheet.
  await review.getByRole('button', { name: /Job Queue/ }).first().click()
  await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().selectedNodeId)).toBe('planned:plan_queue')
  await review.getByRole('button', { name: 'Request changes', exact: true }).click()
  await review.getByLabel('What should change?').fill('we already queue through SQS')
  await review.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => decided).toEqual({ workspaceId: 'demo', revision: 1, choices: [{ kind: 'addition', id: 'plan_queue' }], decision: 'rejected', reason: 'we already queue through SQS' })
  await expect(review).toHaveCount(0)
})

test('a nested proposal keeps compressed live context below its title and leaves the Floor intact', async ({}, testInfo) => {
  const sheet = { id: 'sheet_clearance', workspaceId: 'demo', name: 'Heuristics replay', kind: 'structure', purpose: '', folder: '', createdBy: 'agent', revision: 1, createdAt: 1, updatedAt: 1 }
  const original = await page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    const system = { ...state.systems[0], id: 'sys_heuristics', name: 'Reflex Collision Heuristics', parentId: null, width: 480, height: 360 }
    const neighbor = { ...system, id: 'sys_neighbor', name: 'Neighbor' }
    const distant = { ...system, id: 'sys_distant', name: 'Distant context' }
    const file = { ...state.files[0], id: 'file_heuristics', systemId: system.id, path: '/fixture/heuristics.py', relPath: 'heuristics.py', language: 'python', width: 220, height: 110 }
    const row = (nodeId: string, nodeType: string, parentNodeId: string | null, x: number, y: number, width: number, height: number) => ({ workspaceId: 'demo', nodeId, nodeType, parentNodeId, parentNodeType: parentNodeId ? 'system' : null, containmentKind: parentNodeId ? 'part_of' : 'root', positionX: x, positionY: y, width, height, scale: 1, interiorScale: 1, updatedAt: 0 })
    const snapshot = { systems: [system, neighbor, distant], files: [file], dependencies: [], infraNodes: [], floorLayouts: [row(system.id, 'system', null, 100, 100, 480, 360), row(neighbor.id, 'system', null, 676, 100, 480, 360), row(file.id, 'file', system.id, 12, 34.8, 220, 110), row(distant.id, 'system', null, 12000, 100, 480, 360)] }
    state.applySnapshot(snapshot)
    return snapshot
  })
  const planned = ['tool', 'cli', 'tests', 'fixtures'].map((id, index) => ({ id, sheetId: sheet.id, workspaceId: 'demo', name: index === 0 ? 'Offline Replay Tool' : `${id}.py`, kind: index === 0 ? 'system' : 'file', parentSystemId: index === 0 ? 'sys_heuristics' : 'planned:tool', declaredPath: index === 0 ? '' : `${id}.py`, members: '[]', metadata: '{}', notes: 'Reuse the evaluator offline.', status: 'planned', approvalStatus: 'pending', positionX: 0, positionY: 0, width: index === 0 ? null : 440, height: index === 0 ? null : 220, scale: 1, createdBy: 'agent' }))
  const plannedEdges = [['use_evaluator', 'cli', null, 'file_heuristics'], ['test_cli', 'tests', 'cli', null], ['test_evaluator', 'tests', null, 'file_heuristics'], ['test_fixtures', 'tests', 'fixtures', null]].map(([id, srcPlanned, dstPlanned, dstLive]) => ({ id, srcPlanned, dstPlanned, dstLive, sheetId: sheet.id, workspaceId: 'demo', kind: 'IMPORTS', approvalStatus: 'pending', createdBy: 'agent' }))
  await page.route(/\/api\/sheets\?/, route => route.fulfill({ json: [sheet] }))
  await page.route(/\/api\/sheets\/sheet_clearance\?/, route => route.fulfill({ json: { sheet, planned, plannedEdges, elements: [{ id: 'context_file', fileId: 'file_heuristics', parentSystemId: 'sys_heuristics', positionX: 0, positionY: 0, width: null, height: null }], layouts: [], annotations: [], removals: [] } }))
  await page.evaluate(sheet => (window as any).__ambioGraphStore.getState().applyDbPatch({ type: 'sheet:upserted', payload: sheet }), sheet)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => {
    ;(window as any).__pauseSheetMotion = true
    const pause = (event: Event) => {
      const target = event.target as HTMLElement
      if (!(window as any).__pauseSheetMotion || !target.matches('.ambio-sheet-rail__review, .ambio-sheet-entry__contents')) return
      for (const animation of target.getAnimations()) animation.pause()
    }
    document.addEventListener('animationstart', pause)
    document.addEventListener('transitionrun', pause)
  })
  const sampleMotion = (locator: Locator) => locator.evaluate(async element => {
    const animations = element.getAnimations().filter(animation => Number(animation.effect?.getComputedTiming().endTime) > 0)
    if (!animations.length) return []
    for (const animation of animations) animation.pause()
    await Promise.all(animations.map(animation => animation.ready))
    const duration = Math.max(...animations.map(animation => Number(animation.effect!.getComputedTiming().endTime)))
    const samples = [0, .5, 1].map(progress => {
      for (const animation of animations) animation.currentTime = duration * progress
      const box = element.getBoundingClientRect()
      const clip = getComputedStyle(element).clipPath.match(/^inset\(([\d.]+)%/)
      return { height: box.height, visibleHeight: box.height * (1 - Number(clip?.[1] ?? 0) / 100), top: box.top }
    })
    for (const animation of animations) animation.finish()
    return samples
  })
  await page.getByRole('button', { name: 'Open Sheet', exact: true }).click()
  const review = page.locator('.ambio-sheet-rail__review')
  await expect.poll(() => review.evaluate(element => element.getAnimations().length)).toBeGreaterThan(0)
  const reviewMotion = await sampleMotion(review)
  expect(reviewMotion).toHaveLength(3)
  expect(reviewMotion[0].visibleHeight).toBeLessThan(reviewMotion[1].visibleHeight)
  expect(reviewMotion[1].visibleHeight).toBeLessThanOrEqual(reviewMotion[2].visibleHeight)
  expect(reviewMotion[0].top).toBeGreaterThan(reviewMotion[2].top)
  await page.getByRole('button', { name: 'Expand Heuristics replay', exact: true }).click()
  const foldId = await page.getByRole('button', { name: 'Collapse Heuristics replay', exact: true }).getAttribute('aria-controls')
  const fold = page.locator(`[id="${foldId}"]`)
  await expect.poll(() => fold.evaluate(element => element.getAnimations().length)).toBeGreaterThan(0)
  const expansion = await sampleMotion(fold)
  expect(expansion).toHaveLength(3)
  expect(expansion[0].height).toBeLessThan(expansion[1].height)
  expect(expansion[1].height).toBeLessThanOrEqual(expansion[2].height)
  await page.evaluate(() => { (window as any).__pauseSheetMotion = false })
  await page.getByRole('button', { name: 'Collapse Heuristics replay', exact: true }).click()
  expect(await fold.evaluate(element => {
    const button = element.querySelector('button')!
    button.focus()
    return (element as HTMLElement).inert && document.activeElement !== button
  })).toBe(true)
  // Reverse an in-flight close; it must settle at the same full height.
  await page.getByRole('button', { name: 'Expand Heuristics replay', exact: true }).click()
  await fold.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {}))) })
  expect((await fold.boundingBox())!.height).toBeCloseTo(expansion[2].height, 0)
  await expect(page.getByRole('button', { name: 'Show heuristics.py on sheet', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Collapse Offline Replay Tool', exact: true }).click()
  await page.screenshot({ path: 'test-results/sheet-connections-collapsed.png' })
  await page.getByRole('button', { name: 'Expand Offline Replay Tool', exact: true }).click()
  await page.getByRole('button', { name: 'Connections 4', exact: true }).click()
  await page.getByRole('button', { name: 'cli.py → heuristics.py', exact: true }).click()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const parent = page.locator('.react-flow__node[data-id="sys_heuristics"]')
  const file = page.locator('.react-flow__node[data-id="file_heuristics"]')
  const checkClearance = async () => {
    const header = await parent.getByText('Reflex Collision Heuristics', { exact: true }).first().boundingBox()
    const child = await file.boundingBox()
    expect(header && child).toBeTruthy()
    expect(child!.y).toBeGreaterThan(header!.y + header!.height + 2)
    const bounds = (await parent.boundingBox())!
    expect(child!.x).toBeGreaterThan(bounds.x)
    expect(child!.x + child!.width).toBeLessThan(bounds.x + bounds.width)
    expect(child!.y + child!.height).toBeLessThan(bounds.y + bounds.height)
  }
  await checkClearance()
  await expect(page.locator('.ambio-system-description-trigger')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/compressed-sheet-clearance.png' })
  await page.emulateMedia({ colorScheme: null })
  await page.evaluate(() => window.ambio.setSettings({ theme: 'dark' }))
  const sheetCanvas = page.locator('.ambio-sheet-mode')
  const liveHeader = file.locator('rect[fill="var(--card-head)"]')
  const plannedHeader = sheetCanvas.locator('.react-flow__node[data-id="planned:cli"] rect[fill="var(--card-head)"]')
  // Live code keeps Floor stock; only planned elements take the pad's header (contract: material marks what is proposed).
  await expect(liveHeader).toHaveCSS('fill', 'rgb(68, 68, 73)')
  await expect(plannedHeader).toHaveCSS('fill', 'rgb(92, 78, 33)')
  expect(await sheetCanvas.evaluate(element => getComputedStyle(element, '::before').backgroundColor)).toBe('rgb(29, 74, 99)')
  await checkClearance()
  await page.screenshot({ path: testInfo.outputPath('sheet-dark.png'), animations: 'disabled' })
  await page.evaluate(() => window.ambio.setSettings({ theme: 'light' }))
  await expect(liveHeader).toHaveCSS('fill', 'rgb(229, 225, 212)')
  for (const key of ['-', '=', '=']) {
    const before = await page.locator('.react-flow__viewport').getAttribute('style')
    await page.keyboard.press(`ControlOrMeta+${key}`)
    await expect.poll(() => page.locator('.react-flow__viewport').getAttribute('style')).not.toBe(before)
    await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
    await checkClearance()
  }
  const links = [['use_evaluator', 'cli.py → heuristics.py'], ['test_cli', 'tests.py → cli.py'], ['test_evaluator', 'tests.py → heuristics.py'], ['test_fixtures', 'tests.py → fixtures.py']]
  const renderedInk = () => page.locator('.react-flow__edge[data-id="pedge:use_evaluator"] .react-flow__edge-path').evaluate(element => {
    const path = element as SVGPathElement, matrix = path.getScreenCTM()!
    const scale = Math.hypot(matrix.a, matrix.b)
    const screen = (value: string) => Number((parseFloat(value) * scale).toFixed(4))
    const style = getComputedStyle(path)
    const edge = path.closest('.react-flow__edge')!
    const halo = getComputedStyle(edge.querySelector('.ambio-sheet-relationship-halo')!)
    const arrow = getComputedStyle(edge.querySelector('.ambio-sheet-relationship-arrow')!)
    return { stroke: style.stroke, width: screen(style.strokeWidth),
      dashes: style.strokeDasharray.split(/[ ,]+/).map(screen),
      outline: halo.stroke, outlineWidth: screen(halo.strokeWidth),
      arrow: arrow.fill, arrowOutline: arrow.stroke }
  })
  let focusedInk: Awaited<ReturnType<typeof renderedInk>> | undefined
  for (const [id, label] of links) {
    await page.evaluate(() => (window as any).__ambioGraphStore.getState().setSelectedNode(null))
    await page.getByRole('button', { name: 'Fit view', exact: true }).click()
    await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
    // The sheet fits only its scope, so step out to an overview zoom where
    // both nested files begin below the semantic threshold.
    for (let step = 0; step < 6 && !/scale\(0\./.test(await page.locator('.react-flow__viewport').getAttribute('style') ?? ''); step++) {
      // While the last step's semantic redraw is busy, a zoom can start more
      // than one settle sample after the key: wait for it to move, then land.
      const before = await page.locator('.react-flow__viewport').getAttribute('style')
      await page.keyboard.press('ControlOrMeta+-')
      await expect.poll(() => page.locator('.react-flow__viewport').getAttribute('style')).not.toBe(before)
      await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
    }
    await expect(page.locator('.react-flow__viewport')).toHaveAttribute('style', /scale\(0\./)
    await page.getByRole('button', { name: label, exact: true }).click()
    const edge = page.locator(`.react-flow__edge[data-id="pedge:${id}"]`)
    await expect(edge.locator('.react-flow__edge-path')).toBeAttached()
    await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
    await expect(edge.locator('.ambio-sheet-relationship-halo')).toBeAttached()
    await expect(edge.locator('.ambio-sheet-relationship-arrow')).toBeAttached()
    const visiblePath = () => edge.locator('.react-flow__edge-path').evaluate(element => {
      const path = element as SVGPathElement, matrix = path.getScreenCTM()!
      const canvas = document.querySelector('[data-ambio-canvas]')!.getBoundingClientRect()
      const palette = document.querySelector('.ambio-sheet-palette')!.getBoundingClientRect()
      const style = getComputedStyle(path)
      if (Number(style.opacity) === 0 || style.stroke === 'none' || path.getTotalLength() <= 0) return false
      for (let sample = 0; sample <= 100; sample++) {
        const p = path.getPointAtLength(path.getTotalLength() * sample / 100)
        const screen = new DOMPoint(p.x, p.y).matrixTransform(matrix)
        if (screen.x <= palette.right || screen.x >= canvas.right || screen.y <= canvas.top || screen.y >= canvas.bottom) return false
      }
      return true
    })
    // The relationship's deferred focus can start after the previous Fit has
    // settled. Wait for the visible route itself, not that earlier camera state.
    await expect.poll(visiblePath, { message: `${label}: the entire selected route is visible` }).toBe(true)
    if (id === 'use_evaluator') {
      focusedInk = await renderedInk()
      await page.screenshot({ path: 'test-results/focused-replay-connection.png' })
    }
  }
  await page.getByRole('button', { name: 'Show All Sheet Relationships', exact: true }).click()
  await page.keyboard.press('ControlOrMeta+K')
  await page.getByRole('textbox', { name: 'Search the project' }).fill('Reflex Collision Heuristics')
  await page.getByRole('option').first().click()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const closeProperties = page.getByRole('button', { name: 'Close properties', exact: true })
  if (await closeProperties.isVisible()) await closeProperties.click()
  await expect(page.locator('.react-flow__edge[data-id^="pedge:"] .react-flow__edge-path')).toHaveCount(4)
  expect(await renderedInk(), 'connection ink matches individual navigation at a different zoom').toEqual(focusedInk)
  await page.screenshot({ path: 'test-results/replay-connection-gutters.png' })
  const holdReviewExit = () => review.evaluate(element => {
    const observer = new MutationObserver(() => {
      if (element.hasAttribute('data-exiting')) for (const animation of element.getAnimations()) animation.pause()
    })
    observer.observe(element, { attributes: true, attributeFilter: ['data-exiting'] })
    ;(element as any).__exitObserver = observer
  })
  await holdReviewExit()
  await page.getByRole('button', { name: /^The Floor/ }).click()
  await expect(review).toHaveAttribute('data-exiting', 'true')
  expect(await review.evaluate(element => (element as HTMLElement).inert && element.getAttribute('aria-hidden') === 'true' && [...element.querySelectorAll('button')].every(button => button.disabled))).toBe(true)
  await review.evaluate(element => { for (const animation of element.getAnimations()) animation.currentTime = Number(animation.effect!.getComputedTiming().endTime) / 2 })
  await page.screenshot({ path: 'test-results/review-exit-half.png' })
  const exitMotion = await sampleMotion(review)
  expect(exitMotion).toHaveLength(3)
  expect(exitMotion[0].height).toBeGreaterThan(exitMotion[1].height)
  expect(exitMotion[1].height).toBeGreaterThan(exitMotion[2].height)
  expect(exitMotion[0].top).toBeLessThan(exitMotion[2].top)
  await expect(review).toHaveCount(0)
  await page.getByRole('button', { name: 'Heuristics replay', exact: true }).click()
  await review.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {}))) })
  await holdReviewExit()
  await page.getByRole('button', { name: /^The Floor/ }).click()
  await expect(review).toHaveAttribute('data-exiting', 'true')
  await page.getByRole('button', { name: 'Heuristics replay', exact: true }).click()
  await expect(review).not.toHaveAttribute('data-exiting', 'true')
  await review.evaluate(async element => {
    ;(element as any).__exitObserver.disconnect()
    await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {})))
  })
  expect(await review.evaluate(element => !(element as HTMLElement).inert && element.getBoundingClientRect().height > 100)).toBe(true)
  const other = { ...sheet, id: 'sheet_exit_other', name: 'Other proposal' }
  const otherNode = { ...planned[1], id: 'other_file', sheetId: other.id, name: 'other.py', declaredPath: 'other.py', parentSystemId: null }
  await page.route(/\/api\/sheets\/sheet_exit_other\?/, route => route.fulfill({ json: { sheet: other, planned: [otherNode], plannedEdges: [], elements: [], layouts: [], annotations: [], removals: [] } }))
  // The toolbar re-reads the sheet list every few seconds: list it there too.
  await page.unroute(/\/api\/sheets\?/)
  await page.route(/\/api\/sheets\?/, route => route.fulfill({ json: [sheet, other] }))
  await page.evaluate(sheet => (window as any).__ambioGraphStore.getState().applyDbPatch({ type: 'sheet:upserted', payload: sheet }), other)
  await page.getByRole('button', { name: /^The Floor/ }).click()
  await page.getByRole('button', { name: 'Other proposal', exact: true }).click()
  await expect(review).toContainText('Add other.py')
  await review.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {}))) })
  await expect(review).toHaveCount(1)
  await expect(review).not.toContainText('Offline Replay Tool')
  await page.getByRole('button', { name: 'Heuristics replay', exact: true }).click()
  await review.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {}))) })
  await holdReviewExit()
  await page.getByRole('button', { name: /^The Floor/ }).click()
  await expect(review).toHaveAttribute('data-exiting', 'true')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(review).toHaveCount(0)
  await page.getByRole('button', { name: 'Heuristics replay', exact: true }).click()
  await page.getByRole('button', { name: 'Collapse Heuristics replay', exact: true }).click()
  expect((await fold.boundingBox())!.height).toBe(0)
  await page.getByRole('button', { name: 'Expand Heuristics replay', exact: true }).click()
  expect(await fold.evaluate(element => element.getAnimations().length)).toBe(0)
  await page.getByRole('button', { name: /^The Floor/ }).click()
  await expect(review).toHaveCount(0)
  await page.getByRole('button', { name: 'Heuristics replay', exact: true }).click()
  await expect(review).toBeVisible()
  expect(await review.evaluate(element => element.getAnimations().length)).toBe(0)
  await page.getByRole('button', { name: /^The Floor/ }).click()
  await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().floorLayouts)).toEqual(original.floorLayouts)
})

test('compact sheet review retains exact decisions and navigates approved contents from the sheet row', async () => {
  test.setTimeout(90_000)
  const sheet = { id: 'sheet_replay', workspaceId: 'demo', name: 'Offline Replay', purpose: '', kind: 'structure', folder: '', createdBy: 'agent', revision: 12, createdAt: 1, updatedAt: 1 }
  const planned = ['tool', 'cli', 'tests', 'fixtures'].map((id, index) => ({
    id, sheetId: sheet.id, workspaceId: 'demo', kind: index === 0 ? 'system' : 'file', name: index === 0 ? 'Replay Tool' : id === 'cli' ? 'Scene Replay CLI' : id === 'tests' ? 'Scene Replay Verification' : 'Synthetic Replay Scenes',
    declaredPath: index === 0 ? '' : id === 'fixtures' ? 'backend/fixtures/replay_scenes.json' : id === 'cli' ? 'backend/replay_scene.py' : 'backend/tests/test_replay_scene.py', members: '[]', metadata: '{}', notes: 'Replay synthetic input offline. '.repeat(30), status: 'planned', approvalStatus: 'pending',
    positionX: 0, positionY: 0, width: null, height: null, scale: 1, parentSystemId: index === 0 ? 'sys_shared' : 'planned:tool', createdBy: 'agent',
  }))
  const plannedEdges = [
    ['call', 'cli', null, 'file_canvas'], ['test-cli', 'tests', 'cli', null],
    ['test-evaluator', 'tests', null, 'file_canvas'], ['test-fixtures', 'tests', 'fixtures', null],
  ].map(([id, srcPlanned, dstPlanned, dstLive]) => ({ id, sheetId: sheet.id, workspaceId: 'demo', kind: 'IMPORTS', srcPlanned, dstPlanned, dstLive, srcLive: null, approvalStatus: 'pending', createdBy: 'agent' }))
  const context = [{ id: 'context_system', systemId: 'sys_shared', parentSystemId: null, positionX: 0, positionY: 0, width: null, height: null }, { id: 'context_file', fileId: 'file_canvas', parentSystemId: 'sys_canvas', positionX: 0, positionY: 0, width: null, height: null }]
  const layouts = [{ workspaceId: 'demo', nodeId: 'file_canvas', nodeType: 'file', parentNodeId: 'sys_canvas', parentNodeType: 'system', containmentKind: 'part_of', positionX: 120, positionY: 150, width: 220, height: 110, scale: 1, interiorScale: 1, updatedAt: 0 }]
  let reviewed: any
  const edits: any[] = []
  const systemEdits: any[] = []
  await page.route(/\/api\/sheets\?/, route => route.fulfill({ json: [sheet] }))
  await page.route(/\/api\/planned\/(cli|tool)$/, async route => {
    const edit = route.request().postDataJSON()
    if (edit.id === 'tool') systemEdits.push(edit)
    else edits.push(edit)
    Object.assign(planned.find(node => node.id === edit.id)!, edit)
    await route.fulfill({ json: edit })
  })
  await page.route(/\/api\/sheets\/sheet_replay\?/, route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ sheet, planned, plannedEdges, elements: context, annotations: [], layouts, removals: [] }) }))
  await page.route(/\/api\/sheets\/sheet_replay\/review$/, async route => {
    reviewed = route.request().postDataJSON()
    sheet.revision = 17
    for (const node of planned) node.approvalStatus = 'approved'
    for (const edge of plannedEdges) edge.approvalStatus = 'approved'
    await route.fulfill({ json: { sheet, planned, plannedEdges } })
  })
  await page.evaluate(sheet => (window as any).__ambioGraphStore.getState().applyDbPatch({ type: 'sheet:upserted', payload: sheet }), sheet)
  await page.getByRole('button', { name: 'Open Sheet' }).click()
  const review = page.getByLabel('Agent proposals to review')
  await expect(review.getByLabel('1 change to review')).toBeVisible()
  await expect(review.locator('.ambio-sheet-review-group')).toHaveCount(1)
  await expect(review.getByRole('button', { name: 'Confirm replay_scene.py', exact: true })).not.toBeVisible()
  expect((await review.boundingBox())!.height).toBeLessThan(210)
  await expect(review).toContainText('1 system, 3 files, 4 connections')
  await expect(review.locator('details')).toHaveCount(0)
  await review.getByRole('button', { name: 'Inspect changes for Add Replay Tool', exact: true }).click()
  const reviewPanel = page.getByRole('dialog', { name: 'Review Add Replay Tool' })
  await expect(reviewPanel.locator('li[data-kind]')).toHaveCount(8)
  await expect(reviewPanel.getByRole('button', { name: 'Confirm replay_scene.py', exact: true })).toBeVisible()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  await page.screenshot({ path: 'test-results/sheet-review-inspector.png' })
  await reviewPanel.getByRole('button', { name: 'Request changes', exact: true }).click()
  await expect(reviewPanel.getByRole('textbox', { name: 'What should change?' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(reviewPanel.getByRole('textbox', { name: 'What should change?' })).toHaveCount(0)
  await expect(reviewPanel).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(reviewPanel).toHaveCount(0)
  await expect(review.getByRole('button', { name: 'Inspect changes for Add Replay Tool', exact: true })).toBeFocused()
  await review.getByRole('button', { name: /^Add Replay Tool/ }).click()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const assertContained = async () => {
    const tool = page.locator('.react-flow__node[data-id="planned:tool"]')
    const parent = await tool.boundingBox()
    const title = await tool.getByText('Replay Tool', { exact: true }).first().boundingBox()
    expect(parent).not.toBeNull()
    expect(title).not.toBeNull()
    for (const id of ['cli', 'tests', 'fixtures']) {
      const child = await page.locator(`.react-flow__node[data-id="planned:${id}"]`).boundingBox()
      expect(child).not.toBeNull()
      expect(child!.x).toBeGreaterThan(parent!.x)
      expect(child!.y).toBeGreaterThan(title!.y + title!.height)
      expect(child!.x + child!.width).toBeLessThan(parent!.x + parent!.width + 1)
      expect(child!.y + child!.height).toBeLessThan(parent!.y + parent!.height + 1)
      const controls = page.locator(`.react-flow__node[data-id="planned:${id}"]`).getByRole('button', { name: 'Show classes', exact: true })
      const control = await controls.boundingBox()
      expect(control!.y + control!.height).toBeLessThan(child!.y + child!.height + 1)
    }
  }
  await assertContained()
  const systemCard = page.locator('.react-flow__node[data-id="planned:tool"]')
  await expect(systemCard.getByRole('button', { name: 'Description of Replay Tool', exact: true })).toHaveCount(0)
  const inspectSystem = async () => {
    const box = (await systemCard.boundingBox())!
    await systemCard.dblclick({ position: { x: box.width - 12, y: 12 } })
  }
  await inspectSystem()
  const systemInspector = page.getByRole('complementary', { name: /planned system properties/i })
  await expect(systemInspector.getByRole('textbox', { name: 'DESCRIPTION (OPTIONAL)', exact: true })).toHaveValue('Replay synthetic input offline. '.repeat(30))
  await systemInspector.getByRole('textbox', { name: 'DESCRIPTION (OPTIONAL)', exact: true }).fill('Replays scene decisions offline using the existing evaluator.')
  await systemInspector.getByRole('textbox', { name: 'DESCRIPTION (OPTIONAL)', exact: true }).press('Tab')
  await expect.poll(() => systemEdits.at(-1)?.metadata?.description).toBe('Replays scene decisions offline using the existing evaluator.')
  await systemInspector.getByRole('button', { name: 'Close properties' }).click()
  await inspectSystem()
  await expect(systemInspector.getByRole('textbox', { name: 'DESCRIPTION (OPTIONAL)', exact: true })).toHaveValue('Replays scene decisions offline using the existing evaluator.')
  await systemInspector.getByRole('button', { name: 'Close properties' }).click()
  const cli = page.locator('.react-flow__node[data-id="planned:cli"]')
  await expect(cli.locator('[data-node-editable]').first()).toHaveText('replay_scene.py')
  await expect(cli.getByLabel('Python', { exact: true }).first()).toBeVisible()
  const fixtures = page.locator('.react-flow__node[data-id="planned:fixtures"]')
  await expect(fixtures.locator('[data-node-editable]').first()).toHaveText('replay_scenes.json')
  await expect(fixtures.getByLabel('JSON', { exact: true }).first()).toBeVisible()
  await expect(cli.locator('.symbol-scroll')).not.toContainText('Scene Replay CLI')
  await expect(cli.locator('.symbol-scroll')).not.toContainText('backend/replay_scene.py')
  await page.getByRole('button', { name: 'Expand Offline Replay', exact: true }).click()
  await page.getByRole('button', { name: 'Show All Sheet Relationships', exact: true }).click()
  const routedEdge = page.locator('.react-flow__edge[data-id="pedge:test-cli"]')
  await expect(routedEdge.locator('.ambio-sheet-relationship-arrow')).toBeAttached()
  const obstacle = (await fixtures.boundingBox())!
  const crossesFixture = await routedEdge.locator('.react-flow__edge-path').evaluate((element, rect) => {
    const path = element as SVGPathElement
    const matrix = path.getScreenCTM()!
    for (let sample = 0; sample <= 100; sample++) {
      const point = path.getPointAtLength(path.getTotalLength() * sample / 100)
      const screen = new DOMPoint(point.x, point.y).matrixTransform(matrix)
      if (screen.x > rect.x + 1 && screen.x < rect.x + rect.width - 1 && screen.y > rect.y + 1 && screen.y < rect.y + rect.height - 1) return true
    }
    return false
  }, obstacle)
  expect(crossesFixture).toBe(false)
  const assertInk = async () => {
    const arrow = (await routedEdge.locator('.ambio-sheet-relationship-arrow').boundingBox())!
    // The 8px arrowhead includes a 1.5px ivory stroke in its painted bounds.
    expect(Math.max(arrow.width, arrow.height)).toBeCloseTo(9.5, 0)
    const width = await routedEdge.locator('.react-flow__edge-path').evaluate(element => parseFloat(getComputedStyle(element).strokeWidth) * (element as SVGPathElement).getScreenCTM()!.a)
    expect(width).toBeCloseTo(1.25, 2)
  }
  await assertInk()
  const description = page.locator('.react-flow__node[data-id="planned:cli"] .symbol-scroll')
  await expect.poll(() => description.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(10)
  const camera = () => page.locator('.react-flow__viewport').getAttribute('style')
  const beforeScroll = await camera()
  await description.hover()
  await page.mouse.wheel(0, 100)
  await expect.poll(() => description.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await description.evaluate(element => { element.scrollTop = element.scrollHeight })
  await page.waitForTimeout(300)
  await page.mouse.wheel(0, 100)
  await page.waitForTimeout(350)
  expect(await camera()).toBe(beforeScroll)
  await page.screenshot({ path: 'test-results/compact-sheet-review.png' })
  const zoom = () => page.locator('.react-flow__viewport').evaluate(element => new DOMMatrix(getComputedStyle(element).transform).a)
  const initialZoom = await zoom()
  for (const [key, presses] of [['-', 6], ['=', 12]] as const) {
    for (let index = 0; index < presses; index++) {
      const previousZoom = await zoom()
      await page.keyboard.press(`ControlOrMeta+${key}`)
      if (key === '-') await expect.poll(zoom).toBeLessThan(previousZoom)
      else await expect.poll(zoom).toBeGreaterThan(previousZoom)
      await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
    }
    if (key === '-') {
      await expect.poll(zoom).toBeLessThan(initialZoom / 2)
      // At overview zoom semantic detail is hidden instead of spilling over titles.
      await expect(page.locator('.react-flow__node[data-id="planned:cli"]')).toHaveCount(0)
    } else {
      await expect.poll(zoom).toBeGreaterThan(initialZoom)
      await assertContained()
      await assertInk()
    }
  }
  // Description and member authoring are both available without losing either.
  await review.getByRole('button', { name: /^Add Replay Tool/ }).click()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  for (const [tab, kind] of [['functions', 'function'], ['variables', 'variable'], ['classes', 'class']]) {
    await cli.getByRole('button', { name: `Show ${tab}`, exact: true }).click()
    const add = cli.getByRole('button', { name: `Add ${kind}`, exact: true })
    await expect(add).toHaveText(`+Add first ${kind}`)
    await expect(cli.locator('.symbol-scroll')).not.toContainText('No symbols')
    if (kind === 'function') {
      await page.screenshot({ path: 'test-results/symbol-empty-add.png' })
      await add.focus()
      await page.keyboard.press('Enter')
    } else await add.click()
    await expect.poll(() => edits.at(-1)?.metadata?.symbols?.some((symbol: any) => symbol.kind === kind)).toBe(true)
  }
  await cli.getByRole('button', { name: 'Show description', exact: true }).click()
  await expect(description).toContainText('Replay synthetic input offline.')

  await cli.dblclick({ position: { x: 12, y: 12 } })
  const inspector = page.getByRole('complementary', { name: /planned file properties/i })
  await expect(inspector.getByLabel('FILE NAME', { exact: true })).toHaveValue('replay_scene.py')
  await expect(inspector.getByRole('textbox', { name: 'DESCRIPTION (OPTIONAL)', exact: true })).toHaveValue('Replay synthetic input offline. '.repeat(30))
  await expect(inspector.getByRole('button', { name: 'Language: Python' })).toBeVisible()
  await expect(inspector.getByLabel('FUNCTION NAME', { exact: true })).toHaveValue('newFunction')
  await expect(inspector.getByLabel('VARIABLE NAME', { exact: true })).toHaveValue('newVariable')
  await expect(inspector.getByLabel('CLASS NAME', { exact: true })).toHaveValue('NewClass')
  await inspector.getByRole('textbox', { name: 'DESCRIPTION (OPTIONAL)', exact: true }).fill('Evaluate scenes without a phone.')
  await inspector.getByRole('textbox', { name: 'DESCRIPTION (OPTIONAL)', exact: true }).press('Tab')
  await expect(description).toHaveText('Evaluate scenes without a phone.')
  await inspector.getByLabel('FUNCTION NAME', { exact: true }).fill('evaluate_scene')
  await inspector.getByLabel('FUNCTION NAME', { exact: true }).press('Tab')
  await cli.getByRole('button', { name: 'Show functions', exact: true }).click()
  await expect(cli.locator('.symbol-row')).toContainText('evaluate_scene')
  await inspector.getByLabel('FILE NAME', { exact: true }).fill('inspected_replay.py')
  await inspector.getByLabel('FILE NAME', { exact: true }).press('Tab')
  await expect(cli.locator('[data-node-editable]').first()).toHaveText('inspected_replay.py')
  await inspector.getByRole('button', { name: 'Close properties' }).click()
  await review.getByRole('button', { name: /^Add Replay Tool/ }).click()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  // Filename edits keep the directory and use a single real name.
  await cli.locator('[data-node-editable]').first().dblclick()
  await cli.getByRole('textbox').fill('renamed_replay.py')
  await cli.getByRole('textbox').press('Enter')
  await expect.poll(() => edits.at(-1)?.declaredPath).toBe('backend/renamed_replay.py')
  expect(edits.at(-1)?.name).toBe('renamed_replay.py')
  await cli.locator('button[title="Choose implementation language"]').first().click()
  const menu = page.getByRole('listbox', { name: 'Implementation language' })
  await expect(menu).toBeVisible()
  expect(await menu.evaluate(element => element.matches(':popover-open'))).toBe(true)
  const json = menu.getByRole('option', { name: /^JSON/ })
  await json.scrollIntoViewIfNeeded()
  const aboveNodes = await json.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  })
  expect(aboveNodes).toBe(true)
  await json.click()
  await expect.poll(() => edits.at(-1)?.declaredPath).toBe('backend/renamed_replay.json')
  await cli.locator('button[title="Choose implementation language"]').first().click()
  await menu.getByRole('option', { name: /^TypeScript/ }).click()
  await expect.poll(() => edits.at(-1)?.declaredPath).toBe('backend/renamed_replay.ts')
  expect(edits.at(-1)?.name).toBe('renamed_replay.ts')
  await review.evaluate(element => {
    new MutationObserver(() => {
      if (element.hasAttribute('data-exiting')) for (const animation of element.getAnimations()) animation.pause()
    }).observe(element, { attributes: true, attributeFilter: ['data-exiting'] })
  })
  await review.getByRole('button', { name: 'Approve Add Replay Tool', exact: true }).click()
  await expect.poll(() => reviewed?.choices.length).toBe(8)
  expect(reviewed).toMatchObject({ revision: 12, decision: 'approved' })
  await expect(review).toHaveAttribute('data-exiting', 'true')
  expect(await review.evaluate(element => (element as HTMLElement).inert && [...element.querySelectorAll('button')].every(button => button.disabled))).toBe(true)
  await review.evaluate(element => { for (const animation of element.getAnimations()) animation.finish() })
  await expect(review).toHaveCount(0)
  const contents = page.getByRole('group', { name: 'Contents of Offline Replay', exact: true })
  await expect(contents.getByRole('button', { name: 'Show Shared Types on sheet', exact: true })).toHaveCount(0)
  await expect(contents.getByRole('button', { name: 'Show AmbioCanvas.tsx on sheet', exact: true })).toHaveCount(0)
  await contents.getByRole('button', { name: 'Connections 4', exact: true }).click()
  await expect(contents).toContainText('AmbioCanvas.tsx')
  await contents.getByRole('button', { name: 'Connections 4', exact: true }).click()
  await expect(contents).toBeVisible()
  await expect(contents.getByRole('button', { name: 'Show renamed_replay.ts on sheet', exact: true })).toBeVisible()
  await expect(contents).not.toContainText('To review')
  await expect(contents.getByText('Approved', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Actions for Offline Replay', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Discuss or implement…', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^The Floor/ }).click()
  await contents.getByRole('button', { name: 'Show renamed_replay.ts on sheet', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Offline Replay', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(cli).toBeInViewport()
  await expect(cli.locator('[data-node-editable]').first()).toHaveText('renamed_replay.ts')
  await cli.getByRole('button', { name: 'Show description', exact: true }).click()
  await expect(cli.locator('.symbol-scroll')).toContainText('Evaluate scenes without a phone.')
  await cli.getByRole('button', { name: 'Show functions', exact: true }).click()
  await expect(cli.locator('.symbol-row')).toContainText('evaluate_scene')
  await page.screenshot({ path: 'test-results/approved-sheet-contents.png' })
})

test('a system an agent names stays where the Floor has it, and a proposed move draws the file inside the new system', async () => {
  const { systemId, parentId } = await page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    const file = state.files.find((candidate: { id: string }) => candidate.id === 'file_canvas')
    const system = state.systems.find((candidate: { id: string }) => candidate.id === file.systemId)
    return { systemId: system.id as string, parentId: (system.parentId ?? null) as string | null }
  })
  const memberNode = page.locator(`.react-flow__node[data-id="${systemId}"]`)
  const worldBox = (node: Locator) => node.evaluate(element => {
    const style = getComputedStyle(element)
    const position = new DOMMatrixReadOnly(style.transform)
    return [position.e, position.f, parseFloat(style.width), parseFloat(style.height)]
  })
  const floorBox = await worldBox(memberNode)
  const agentSheet = {
    id: 'sheet_split', workspaceId: 'demo', name: 'Split Payments', purpose: '', kind: 'structure',
    folder: '', createdBy: 'agent', revision: 1, createdAt: 9, updatedAt: 9,
  }
  // What an agent's draw leaves: members and a proposal with no geometry, and
  // the file it takes over moved under the proposal (db.ProposeSheetMove).
  const unplaced = { positionX: 0, positionY: 0, width: null, height: null, scale: 1, tombstoneAck: 0, ghost: 0, addedBy: 'agent', symbolRef: null, infraId: null }
  const elements = [
    { ...unplaced, id: 'el_system', sheetId: 'sheet_split', systemId, fileId: null, label: 'System', parentSystemId: parentId, proposedName: 'Canvas Platform', renameStatus: 'pending' },
    { ...unplaced, id: 'el_file', sheetId: 'sheet_split', systemId: null, fileId: 'file_canvas', label: 'canvas', parentSystemId: 'planned:plan_split', approvalStatus: 'pending' },
  ]
  const relationship = { id: 'edge_split', sheetId: 'sheet_split', workspaceId: 'demo', kind: 'DEPENDS_ON', srcPlanned: 'plan_split', srcLive: null, dstPlanned: null, dstLive: systemId, note: '', approvalStatus: 'pending', createdBy: 'agent' }
  const proposal = {
    id: 'plan_split', sheetId: 'sheet_split', workspaceId: 'demo', kind: 'system', name: 'Payments Split',
    declaredPath: '', members: '[]', metadata: '{}', status: 'planned', approvalStatus: 'pending',
    realizedFileId: null, notes: '', shape: '', color: '', positionX: 0, positionY: 0,
    width: null, height: null, scale: 1, parentSystemId: null, createdBy: 'agent',
  }
  // A later reload of the sheet list must keep the agent's sheet in the rail.
  const runtimeSheet = { id: 'sheet_runtime', workspaceId: 'demo', name: 'Runtime Draft', purpose: 'Focused runtime architecture', kind: 'structure', folder: '', createdBy: 'user', revision: 1, createdAt: 1, updatedAt: 1 }
  const listSheets = (route: Route) => route.fulfill({ json: [runtimeSheet, agentSheet] })
  await page.route(/\/api\/sheets\?/, listSheets)
  await page.route(/\/api\/sheets\/sheet_split\?/, route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ sheet: agentSheet, elements, annotations: [], planned: [proposal], plannedEdges: [relationship], layouts: [], removals: [] }),
  }))
  await page.evaluate(sheet => (window as any).__ambioGraphStore.getState().applyDbPatch({ type: 'sheet:upserted', payload: sheet }), agentSheet)
  await page.getByRole('button', { name: 'Open Sheet' }).click()
  const review = page.getByLabel('Agent proposals to review')
  await expect(review).toContainText('Payments Split')
  // The relationship is reviewed with the new system; the move and the rename
  // are changes of their own.
  await expect(review.getByLabel('3 changes to review')).toBeVisible()
  await expect(page.locator('.react-flow__edge[data-id="pedge:edge_split"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Expand Split Payments', exact: true }).click()
  const relationships = page.getByRole('button', { name: 'Show All Sheet Relationships', exact: true })
  await relationships.click()
  await expect(relationships).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.react-flow__edge[data-id="pedge:edge_split"]')).toBeAttached()
  await relationships.click()
  await expect(relationships).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.react-flow__edge[data-id="pedge:edge_split"]')).toHaveCount(0)
  // The named system has not moved or resized.
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  expect(await worldBox(memberNode)).toEqual(floorBox)
  // It shows the proposed name, the one the map has today, and that it is a proposal.
  const renamedSystem = page.locator(`.react-flow__node[data-id="${systemId}"]`)
  await expect(renamedSystem).toHaveAttribute('data-proposal-kind', 'rename')
  await expect(renamedSystem.locator('.ambio-renamed-from')).toContainText('was ')
  await expect(renamedSystem).toContainText('Canvas Platform')
  await page.screenshot({ path: 'test-results/sheet-proposed-rename.png' })
  // Each change's rows open in its inspector.
  const inspect = async (group: RegExp) => {
    await review.getByRole('button', { name: new RegExp(`^Inspect changes for ${group.source}$`) }).click()
    // Inspecting flies to the change. A camera move that interrupts that
    // flight leaves React Flow's fit-view promise unresolved for good, so let
    // each one land before the next gesture.
    await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
    return page.getByRole('dialog', { name: new RegExp(`^Review ${group.source}$`) })
  }
  let inspector = await inspect(/Add Payments Split/)
  await expect(inspector.locator('li[data-kind]')).toHaveCount(2)
  await expect(inspector.locator('li[data-kind="relationship"]')).toContainText('Payments Split')
  inspector = await inspect(/Move .+ into Payments Split/)
  await expect(inspector.locator('li[data-kind="move"]')).toContainText('into Payments Split')
  inspector = await inspect(/Canvas Renderer/)
  await expect(inspector.locator('li[data-kind="rename"]')).toContainText('to Canvas Platform')
  await page.keyboard.press('Escape')
  await expect(inspector).toHaveCount(0)
  // The file the proposal takes over is drawn inside it.
  await review.getByRole('button', { name: /Payments Split/ }).first().click()
  const plannedNode = page.locator('.react-flow__node[data-id="planned:plan_split"]')
  const fileNode = page.locator('.react-flow__node[data-id="file_canvas"]')
  await expect(fileNode).toBeAttached()
  await expect.poll(async () => {
    const outer = await plannedNode.boundingBox()
    const inner = await fileNode.boundingBox()
    return !!outer && !!inner && inner.x >= outer.x && inner.y >= outer.y
      && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1
  }, { timeout: 5_000 }).toBe(true)
  // The moved file is marked as a proposed move, and the relationship is drawn.
  await expect(fileNode).toHaveAttribute('data-proposal-kind', 'move')
  await expect(fileNode).not.toHaveCSS('outline-style', 'dashed')
  await expect(page.locator('.react-flow__edge[data-id="pedge:edge_split"]')).toBeAttached()
  inspector = await inspect(/Add Payments Split/)
  await inspector.locator('li[data-kind="relationship"]').getByRole('button').first().click()
  await expect(page.getByLabel('Selected relationship')).toContainText('Payments Split uses')
  await expect.poll(async () => {
    const canvas = await page.locator('.react-flow').first().boundingBox()
    const source = await plannedNode.boundingBox()
    const target = await page.locator(`.react-flow__node[data-id="${systemId}"]`).boundingBox()
    return !!canvas && [source, target].every(box => box && box.x >= canvas.x && box.y >= canvas.y && box.x + box.width <= canvas.x + canvas.width && box.y + box.height <= canvas.y + canvas.height)
  }).toBe(true)
  await expect(plannedNode.locator('.ambio-sheet-change-badge')).toHaveText('Added')
  await expect.poll(async () => {
    const size = await plannedNode.locator('.ambio-sheet-change-badge').boundingBox()
    return size?.height ?? 0
  }).toBeLessThan(22)
  await page.evaluate(edge => (window as any).__ambioGraphStore.getState().applyDbPatch({ type: 'planned:edge', payload: { ...edge, approvalStatus: 'approved' } }), relationship)
  await expect(inspector.locator('li[data-kind="relationship"]')).toHaveCount(0)
  await page.locator('.react-flow__pane').click({ position: { x: 350, y: 100 } })
  await relationships.click()
  await expect(relationships).toHaveAttribute('aria-pressed', 'true')
  const connection = page.locator('.react-flow__edge[data-id="pedge:edge_split"] .react-flow__edge-interaction')
  const midpoint = await connection.evaluate(element => {
    const path = element as SVGPathElement
    const point = path.getPointAtLength(path.getTotalLength() / 2)
    const screen = new DOMPoint(point.x, point.y).matrixTransform(path.getScreenCTM()!)
    return { x: screen.x, y: screen.y }
  })
  await page.mouse.click(midpoint.x, midpoint.y)
  await expect(page.getByLabel('Selected relationship')).toContainText('Part of this plan')
  await page.screenshot({ path: 'test-results/sheet-proposed-move.png' })
  // The whole plan at once: what is new, what moves and what is renamed, in one decision.
  let reviewed: any
  await page.route('**/api/sheets/sheet_split/review', async route => {
    reviewed = route.request().postDataJSON()
    await route.fulfill({ json: {
      sheet: { ...agentSheet, revision: 2 }, planned: [{ ...proposal, approvalStatus: 'approved' }], plannedEdges: [{ ...relationship, approvalStatus: 'approved' }],
      elements: elements.map(element => ({ ...element, ...('renameStatus' in element ? { renameStatus: 'approved' } : { approvalStatus: 'approved' }) })),
    } })
  })
  await page.screenshot({ path: 'test-results/sheet-approve-all.png' })
  await review.getByRole('button', { name: 'Approve all 3', exact: true }).click()
  await expect(review).toHaveCount(0)
  expect(reviewed.decision).toBe('approved')
  expect(reviewed.choices.map((choice: { kind: string; id: string }) => `${choice.kind}:${choice.id}`).sort()).toEqual(['addition:plan_split', 'move:el_file', 'rename:el_system'])
  await page.unroute('**/api/sheets/sheet_split/review')
  await page.unroute(/\/api\/sheets\/sheet_split\?/)
  await page.unroute(/\/api\/sheets\?/, listSheets)
})

test('Edit → Undo and Redo step through map changes made on the Floor', async () => {
  const calls: string[] = []
  page.on('request', request => {
    if (request.method() !== 'POST') return
    if (request.url().includes('/api/architecture/undo')) calls.push(`undo ${JSON.stringify((request.postDataJSON() as { eventIds?: number[] }).eventIds)}`)
    if (request.url().includes('/api/architecture/edits')) calls.push('edit')
  })
  const file = await revealFileNode('file_canvas')
  await file.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Take Out of / }).click()
  await expect.poll(() => calls).toEqual(['edit'])
  await page.locator('.react-flow__pane').click({ position: { x: 420, y: 420 } })
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => calls).toEqual(['edit', 'undo [1]'])
  await expect(page.getByText(/^Undid: /)).toBeVisible()
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(() => calls).toEqual(['edit', 'undo [1]', 'edit'])
  // Nothing left to redo: a further press sends nothing.
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await page.waitForTimeout(300)
  expect(calls).toEqual(['edit', 'undo [1]', 'edit'])
})

test('Model Explorer outlines the map, filters it and follows the selection', async () => {
  await page.keyboard.press('ControlOrMeta+Shift+O')
  const explorer = page.getByRole('complementary', { name: 'Model Explorer' })
  await expect(explorer).toBeVisible()
  const tree = explorer.getByRole('tree')
  await expect(tree.getByRole('treeitem', { name: /Canvas Renderer/ })).toBeVisible()

  // Filtering opens the path to every match.
  await explorer.getByLabel('Filter systems, files and symbols').fill('AmbioCanvas')
  const fileRow = tree.getByRole('treeitem', { name: /AmbioCanvas\.tsx/ })
  await expect(fileRow).toBeVisible()

  // Choosing a row selects that node on the canvas.
  await fileRow.click()
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __ambioGraphStore: { getState: () => { selectedNodeId: string | null } } })
      .__ambioGraphStore.getState().selectedNodeId)).toBe('file_canvas')
  await expect(fileRow).toHaveAttribute('aria-selected', 'true')

  // Keyboard: the tree answers arrows and Escape closes it.
  await explorer.getByLabel('Filter systems, files and symbols').fill('')
  await tree.focus()
  await page.keyboard.press('Home')
  await page.keyboard.press('Escape')
  await expect(explorer).toHaveCount(0)
})

/** Open Review Changes on a history the test supplies (the real one is read from Git by the app). */
async function showHistory(entries: unknown[], maps: Record<string, unknown>, commitFiles: Record<string, unknown> = {}) {
  await page.evaluate(({ entries, maps, commitFiles }) => (window as any).__ambioHistoryStore.setState({
    open: true, workspaceId: 'demo', loading: false, error: null, mapError: null, selected: null, commitFiles, detail: null,
    list: { git: true, rootPath: '/demo', entries }, maps,
  }), { entries, maps, commitFiles })
}

test('Review Changes shows a commit as code only, unlike a conversation, and opens its files in Code', async () => {
  const now = Date.now()
  const conversation = { kind: 'conversation', id: 'c1', workspaceId: 'demo', rootPath: '/demo', title: 'Add item search',
    agent: 'Codex', startedAt: now - 60000, lastAt: now - 60000, endedAt: now - 50000, outcome: 'completed', turns: 1, before: 'a', after: 'b',
    files: [{ path: 'src/api/routes.js', status: 'modified', additions: 6, deletions: 0 }] }
  const commit = { kind: 'commit', id: '6dd6d0c1234567890abcdef1234567890abcdef', subject: 'Add PATCH quantity route', author: 'Max', at: now - 30000 }
  await showHistory([commit, conversation], {}, { [commit.id]: [
    { path: 'src/api/routes.js', status: 'modified', additions: 6, deletions: 0 },
    { path: 'src/api/routes.test.js', status: 'added', additions: 65, deletions: 0 },
  ] })
  const panel = page.getByRole('complementary', { name: 'Review Changes' })
  const commitRow = panel.locator('.review-changes__commit')
  await expect(commitRow).toContainText('6dd6d0c')
  await expect(commitRow).toContainText('2 files +71 −0')
  await expect(commitRow).not.toContainText('map')
  await expect(commitRow.locator('.review-changes__commit-mark')).toHaveCount(1)
  // The newest conversation opens with the panel, not the commit above it.
  await expect(panel.locator('.review-changes__choices')).toHaveCount(1)
  await expect(commitRow.locator('.review-changes__choices')).toHaveCount(0)
  await panel.screenshot({ path: 'test-results/review-history-commit.png' })

  await commitRow.locator('.review-changes__entry-head').click()
  await expect.poll(() => page.evaluate(() => {
    const store = (window as any).__ambioSourcePreviewStore.getState()
    return store.visible ? store.tabs.filter((tab: { kind: string }) => tab.kind === 'diff').map((tab: { request: { path: string } }) => tab.request.path) : []
  })).toEqual(['src/api/routes.js', 'src/api/routes.test.js'])
  const codePanel = page.locator('.review-changes--code')
  await expect(codePanel).toContainText('Add PATCH quantity route')
  await expect(codePanel.locator('.review-changes__file')).toHaveCount(2)
  await page.evaluate(() => {
    const preview = (window as any).__ambioSourcePreviewStore.getState()
    preview.requestClose(preview.tabs.map((tab: { id: string }) => tab.id))
    preview.hide()
  })
  await panel.getByRole('button', { name: 'Close Review Changes' }).click()
})

test('Review Changes is a history: each turn shows its map and code changes, and closing acknowledges nothing', async () => {
  const reviewButton = page.getByRole('button', { name: 'Review Changes', exact: true })
  await expect(reviewButton).not.toHaveClass(/ambio-chrome-button--active/)
  await expect(reviewButton).toHaveAttribute('aria-expanded', 'false')
  let undone: number[] | undefined
  const posted: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/delta/.test(request.url())) posted.push(request.url())
    if (request.url().includes('/api/architecture/undo') && request.method() === 'POST') {
      undone = (request.postDataJSON() as { eventIds?: number[] }).eventIds
    }
  })
  const counts = { filesCreated: 0, filesUpdated: 0, filesDeleted: 0, edgesAdded: 0, edgesRemoved: 0, systemsAdded: 0, systemsRemoved: 0, crossBoundary: 0, agentFiles: 0, humanFiles: 0 }
  // What archd's claims also say about dependencies is not a canvas change and is not listed.
  const coupling = { id: 'claim:coupling', kind: 'system.coupling', title: 'Shared Types now depends on Canvas Renderer', subtitle: '1 call site',
    severity: 5, score: 1, actor: 'agent', ts: 2, createsCycle: false, internal: false, evidence: [] }
  const moved = { kind: 'moved', subjectId: 'file_canvas', subjectLabel: 'src/renderer/canvas/AmbioCanvas.tsx', fromId: 'sys_canvas', fromLabel: 'Canvas Renderer',
    toId: 'sys_shared', toLabel: 'Shared Types', fileIds: ['file_canvas'], fileLabels: ['src/renderer/canvas/AmbioCanvas.tsx'], actor: 'human', ts: 2, eventIds: [41], undoable: true }
  const mapChanges = {
    since: 1, until: 4, edges: [], claims: [coupling], sessions: [], counts, empty: false,
    systems: [{ id: 'sys_payments', name: 'Payments', change: 'created', actor: 'agent', ts: 3 }],
    files: [{ id: 'file_new', relPath: 'src/payments/charge.ts', change: 'created', actor: 'agent', saves: 1, ts: 3, systemName: 'Payments' }],
    meaning: [moved],
    infraNodes: [{ id: 'infra_stripe', name: 'Stripe', change: 'created', actor: 'agent', ts: 3 }],
  }
  const now = Date.now()
  const turn = {
    kind: 'conversation', id: 'c1', workspaceId: 'demo', rootPath: '/demo', title: 'Move the canvas into shared types',
    agent: 'Claude Code', model: 'opus', startedAt: now - 60000, lastAt: now - 30000, endedAt: now - 1000, outcome: 'completed', turns: 3, before: 'a', after: 'b',
    files: [{ path: 'src/renderer/canvas/AmbioCanvas.tsx', status: 'modified', additions: 3, deletions: 1 }],
  }
  const older = { ...turn, id: 'c0', title: 'Only answered a question', startedAt: now - 120000, lastAt: now - 120000, endedAt: now - 110000, turns: 1, files: [] }
  await showHistory([turn, older], { [turn.id]: mapChanges })

  const panel = page.getByRole('complementary', { name: 'Review Changes' })
  await expect(panel).toBeVisible()
  await expect(reviewButton).toHaveClass(/ambio-chrome-button--active/)
  await expect(reviewButton).toHaveAttribute('aria-expanded', 'true')
  await expect(panel).toContainText('Move the canvas into shared types')
  // One entry for the whole conversation, however many turns it took.
  await expect(panel).toContainText('Claude Code, opus, 3 turns')
  await expect(panel).toContainText('4 map changes')
  await expect(panel).not.toContainText('Only answered a question')
  // The newest turn opens with the panel, the whole entry framed rather than
  // one change, and offers just two ways in: its map changes or its code.
  await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().deltaReviewing)).toBe(true)
  await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().deltaClaimId)).toBe(null)
  const mapChoice = panel.locator('.review-changes__choice').filter({ hasText: 'Map' })
  const codeChoice = panel.locator('.review-changes__choice').filter({ hasText: 'Code' })
  await expect(mapChoice).toContainText('4 changes')
  await expect(codeChoice).toContainText('1 file +3 −1')
  await expect(panel).not.toContainText('Mark reviewed')
  await panel.screenshot({ path: 'test-results/review-history-list.png' })

  // Map is what changed on the canvas, grouped, a sentence each, and nothing about dependencies.
  await mapChoice.click()
  const groups = panel.locator('.review-changes__canvas-group')
  await expect(groups.locator('h4')).toHaveText(['Systems', 'Files', 'Infrastructure'])
  await expect(panel.locator('.review-changes__canvas')).toHaveText([/^Added\s*Payments/, /^Added\s*charge\.ts in Payments/, /^Moved\s*AmbioCanvas\.tsx to Shared Types\s*from Canvas Renderer/, /^Added\s*Stripe/])
  await expect(panel).not.toContainText('→')
  await expect(panel).not.toContainText(coupling.title)
  await expect(panel).not.toContainText('Evidence')
  await expect(panel.locator('.review-changes__detail-head')).not.toContainText(/^Map/i)
  await panel.screenshot({ path: 'test-results/review-history-map.png' })

  // Choosing a change frames it on the canvas.
  await panel.locator('.review-changes__canvas-head').filter({ hasText: 'AmbioCanvas.tsx' }).click()
  await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().deltaClaimId)).toBe('file:file_canvas')

  await panel.getByRole('button', { name: 'Copy as Markdown' }).click()
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
    .toContain('- Moved AmbioCanvas.tsx to Shared Types (from Canvas Renderer)')
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
    .toContain('- Changed `src/renderer/canvas/AmbioCanvas.tsx` (+3 −1)')

  await panel.locator('.review-changes__canvas').filter({ hasText: 'AmbioCanvas.tsx' }).getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(() => undone).toEqual([41])

  // Back to the list, then Code opens the turn's files as diffs in the Code
  // workspace, where its file list takes the sidebar.
  await panel.getByRole('button', { name: 'All changes' }).click()
  await expect(panel.locator('.review-changes__canvas')).toHaveCount(0)
  await codeChoice.click()
  await expect.poll(() => page.evaluate(() => {
    const store = (window as any).__ambioSourcePreviewStore.getState()
    return store.visible && store.tabs.find((tab: { id: string }) => tab.id === store.active)?.kind
  })).toBe('diff')
  const codePanel = page.locator('.review-changes--code')
  await expect(codePanel).toBeVisible()
  await expect(codePanel).toContainText('Move the canvas into shared types')
  await expect(codePanel.locator('.review-changes__file[aria-current]')).toContainText('AmbioCanvas.tsx')
  // The diff tab is just the code: no header repeating what the sidebar says.
  await expect(page.locator('.source-preview-dialog .history-diff-bar')).toHaveCount(0)
  await page.locator('.source-preview-dialog').screenshot({ path: 'test-results/review-history-code.png' })
  await page.evaluate(() => (window as any).__ambioSourcePreviewStore.getState().hide())

  await panel.getByRole('button', { name: 'Close Review Changes' }).click()
  await expect(panel).toHaveCount(0)
  await expect(reviewButton).not.toHaveClass(/ambio-chrome-button--active/)
  await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().deltaReviewing)).toBe(false)
  expect(posted).toEqual([])
})

test('Review Changes offers no Map for a conversation that only edited code inside its systems', async () => {
  const now = Date.now()
  const session = { id: 'fix', workspaceId: 'demo', agent: 'Codex', goal: 'Fix the type error',
    summary: 'Updated the compass diagnostic.', startedAt: now - 60000, endedAt: now, notes: [], focusSystemIds: [], focusFileIds: [] }
  const claim = { id: 'claim:internal', title: '1 file edited in Canvas Renderer', subtitle: 'no boundary crossed',
    kind: 'system.internal', internal: true, actor: 'agent', sessionId: session.id, ts: now,
    severity: 1, score: 1, createsCycle: false, focusSystemIds: ['sys_canvas'],
    evidence: [{ kind: 'file.updated', label: 'AmbioCanvas.tsx', detail: 'edited' }] }
  const turn = { kind: 'conversation', id: 'c-fix', workspaceId: 'demo', rootPath: '/demo', title: 'Fix the type error',
    agent: 'Codex', startedAt: now - 60000, lastAt: now - 60000, endedAt: now, outcome: 'stopped', turns: 1, before: 'a', after: 'b',
    files: [{ path: 'src/renderer/canvas/AmbioCanvas.tsx', status: 'modified', additions: 2, deletions: 2 }] }
  await showHistory([turn], { [turn.id]: {
    since: now - 60000, until: now, edges: [], systems: [], claims: [claim], sessions: [session], counts: { agentFiles: 1 }, empty: false,
    files: [{ id: 'file_canvas', relPath: 'src/renderer/canvas/AmbioCanvas.tsx', change: 'updated', actor: 'agent', saves: 1, ts: now, systemName: 'Canvas Renderer' }],
  } })
  const panel = page.getByRole('complementary', { name: 'Review Changes' })
  await expect(panel.locator('header')).toHaveText(/^Review Changes\s*×$/)
  await expect(panel).toContainText('Stopped')
  await expect(panel).not.toContainText('map change')
  const mapChoice = panel.locator('.review-changes__choice').filter({ hasText: 'Map' })
  await expect(mapChoice).toContainText('Nothing changed on the map')
  await expect(mapChoice).toBeDisabled()
  await expect(panel.locator('.review-changes__choice').filter({ hasText: 'Code' })).toContainText('1 file +2 −2')
  await expect(panel).not.toContainText(claim.title)
  await panel.screenshot({ path: 'test-results/review-history-internal.png' })
  // Closing the entry that opened with the panel keeps it closed.
  const head = panel.locator('.review-changes__entry-head').first()
  await head.click()
  await expect(head).toHaveAttribute('aria-expanded', 'false')
  await page.waitForTimeout(300)
  await expect(head).toHaveAttribute('aria-expanded', 'false')
  await expect(panel.locator('.review-changes__choices')).toHaveCount(0)
  await panel.getByRole('button', { name: 'Close Review Changes' }).click()
})

test('Zoom to Selection frames what is selected, and the empty-canvas menu offers Tidy Layout', async () => {
  await page.locator('.react-flow__pane').click({ button: 'right', position: { x: 900, y: 600 } })
  await expect(page.getByRole('menuitem', { name: 'Tidy Layout' })).toBeVisible()
  await page.keyboard.press('Escape')
  const system = page.locator('.react-flow__node[data-id="sys_mcp"]')
  await system.click()
  const before = await canvasZoom()
  const widthBefore = (await system.boundingBox())!.width
  await page.keyboard.press('ControlOrMeta+Shift+0')
  await expect.poll(canvasZoom).not.toBeCloseTo(before, 2)
  const box = (await system.boundingBox())!
  const pane = (await page.locator('.react-flow').boundingBox())!
  expect(box.width).toBeGreaterThan(widthBefore)
  expect(box.x).toBeGreaterThanOrEqual(pane.x)
  expect(box.y).toBeGreaterThanOrEqual(pane.y)
  expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width)
  expect(box.y + box.height).toBeLessThanOrEqual(pane.y + pane.height)
})

test('a sheet can start from a right-clicked system, with the system on it', async () => {
  let posted: { elements?: unknown[]; createdBy?: string } | null = null
  await page.route(/\/api\/sheets$/, async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    posted = route.request().postDataJSON()
    await route.fulfill({ json: {
      id: 'sheet_from_selection', workspaceId: 'demo', name: 'MCP story', purpose: '', kind: 'structure',
      folder: '', createdBy: 'user', revision: 1, createdAt: 1, updatedAt: 1,
    } })
  })
  await page.locator('.react-flow__node[data-id="sys_mcp"]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'New Sheet from Selection…' }).click()
  const dialog = page.getByRole('dialog', { name: 'New Sheet' })
  await expect(dialog).toContainText('Starting the sheet with 1 system')
  await dialog.getByRole('textbox', { name: 'Sheet name' }).fill('MCP story')
  await dialog.getByRole('button', { name: 'Create Sheet' }).click()
  await expect.poll(() => posted?.elements).toEqual([expect.objectContaining({ systemId: 'sys_mcp' })])
  expect(posted!.createdBy).toBe('user')
})

test('a sheet from two systems preserves their layout, fits its scope, and returns to the Floor', async () => {
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  await page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    const systems = ['first', 'second', 'outside'].map(id => ({ ...state.systems[0], id, name: id, parentId: null, width: 380, height: 260 }))
    const files = systems.map(system => ({ ...state.files[0], id: `${system.id}-file`, systemId: system.id, relPath: `${system.id}.ts` }))
    const row = (id: string, x: number, y: number, parent: string | null = null) => ({
      workspaceId: 'demo', nodeId: id, nodeType: parent ? 'file' : 'system', parentNodeId: parent,
      parentNodeType: parent ? 'system' : null, containmentKind: parent ? 'part_of' : 'root',
      positionX: x, positionY: y, width: parent ? 220 : 380, height: parent ? 110 : 260,
      scale: 1, interiorScale: 1, updatedAt: 0,
    })
    const floorLayouts = [row('first', -200, 200), row('second', 350, -100), row('outside', 940, 50),
      ...files.map(file => row(file.id, 40, 60, file.systemId))]
    const dependency = (src: string, dst: string) => ({ id: `${src}-${dst}`, workspaceId: 'demo', src, dst, srcType: 'system', dstType: 'system', dependencyType: 'DEPENDS_ON', weight: 1, createdBy: 'user' })
    state.applySnapshot({ systems, files, floorLayouts, infraNodes: [], dependencies: [dependency('first', 'second'), dependency('first', 'outside')] })
  })
  const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
  const pane = page.locator('.react-flow').first()
  const viewport = () => pane.locator('.react-flow__viewport').evaluate(element => (element as HTMLElement).style.transform)
  await expect(node('outside')).toBeVisible()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const beforeFit = await viewport()
  await page.getByRole('button', { name: 'Fit view', exact: true }).click()
  await expect.poll(viewport).not.toBe(beforeFit)
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const floorViewport = await viewport()
  const floorLayouts = await page.evaluate(() => (window as any).__ambioGraphStore.getState().floorLayouts)
  const created: Record<string, any> = {}
  await page.route(/\/api\/sheets(?:\?[^/]*|\/scoped-\d+\?[^/]*)?$/, async route => {
    const url = new URL(route.request().url())
    if (route.request().method() === 'POST') {
      const input = route.request().postDataJSON()
      const id = `scoped-${Object.keys(created).length}`
      const sheet = { id, workspaceId: 'demo', name: input.name, kind: 'structure', folder: '', createdBy: 'user', revision: 2, createdAt: 1, updatedAt: 1 }
      const elements = input.elements.map((member: { systemId: string }) => ({ ...member, sheetId: id, id: `member-${member.systemId}`, label: member.systemId, parentSystemId: null, positionX: 0, positionY: 0 }))
      const layouts = (input.layouts ?? []).map((layout: object) => ({ ...layout, sheetId: id, workspaceId: 'demo', presentationOnly: true, updatedAt: 1 }))
      created[id] = { sheet, elements, layouts, planned: [], plannedEdges: [], annotations: [], removals: [] }
      return route.fulfill({ json: sheet })
    }
    if (url.pathname === '/api/sheets') return route.fulfill({ json: Object.values(created).map(value => value.sheet) })
    return route.fulfill({ json: created[url.pathname.split('/').at(-1)!] })
  })

  await node('first').click({ position: { x: 30, y: 12 } })
  await node('second').click({ position: { x: 30, y: 12 }, modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  await page.getByRole('button', { name: 'New Sheet', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New Sheet' })
  await expect(dialog).toContainText('Starting the sheet with 2 systems')
  await dialog.getByRole('textbox', { name: 'Sheet name' }).fill('Selected systems')
  await dialog.getByRole('button', { name: 'Create Sheet' }).click()
  const rail = page.getByRole('complementary', { name: 'Drawings' })
  await expect(rail.getByRole('button', { name: 'Selected systems', exact: true })).toHaveAttribute('aria-current', 'page')
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  await expect(node('outside')).toHaveCount(0)
  await expect(node('outside-file')).toHaveCount(0)
  expect(created['scoped-0'].layouts).toEqual(expect.arrayContaining([
    expect.objectContaining({ nodeId: 'first', positionX: 0, positionY: 300, width: 380, height: 260 }),
    expect.objectContaining({ nodeId: 'second', positionX: 550, positionY: 0, width: 380, height: 260 }),
  ]))
  const [first, second, surface] = await Promise.all([node('first').boundingBox(), node('second').boundingBox(), pane.boundingBox()])
  const zoom = first!.width / 380
  expect((second!.x - first!.x) / zoom).toBeCloseTo(550, 1)
  expect((first!.y - second!.y) / zoom).toBeCloseTo(300, 1)
  expect(Math.abs((first!.x + second!.x + second!.width) / 2 - (surface!.x + surface!.width / 2))).toBeLessThan(3)
  expect(Math.abs((second!.y + first!.y + first!.height) / 2 - (surface!.y + surface!.height / 2))).toBeLessThan(3)
  await node('first').click({ position: { x: 30, y: 12 } })
  await expect(pane.locator('.react-flow__edge[data-id="first-second"]')).toBeAttached()
  await expect(pane.locator('.react-flow__edge[data-id="first-outside"]')).toHaveCount(0)
  // Files mount only once the camera reaches them; showing one keeps the sheet.
  for (const file of ['first-file', 'second-file']) {
    await revealFileNode(file)
    await expect(rail.getByRole('button', { name: 'Selected systems', exact: true })).toHaveAttribute('aria-current', 'page')
  }
  await expect(node('outside-file')).toHaveCount(0)

  await rail.getByRole('button', { name: 'Create new overlay sheet' }).click()
  await page.getByRole('menu', { name: 'New overlay sheet' }).getByRole('menuitem', { name: /^Blank sheet/ }).click()
  const blank = rail.getByRole('textbox', { name: 'New sheet name' })
  await blank.fill('Blank scope')
  await blank.press('Enter')
  await expect(rail.getByRole('button', { name: 'Blank scope', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(pane.locator('.react-flow__node')).toHaveCount(0)
  await expect(page.locator('.ambio-sheet-palette')).toBeVisible()

  await rail.getByRole('button', { name: /^The Floor/ }).click()
  await expect(node('outside')).toBeVisible()
  await expect.poll(viewport).toBe(floorViewport)
  expect(await page.evaluate(() => (window as any).__ambioGraphStore.getState().floorLayouts)).toEqual(floorLayouts)
  await rail.getByRole('button', { name: 'Selected systems', exact: true }).click()
  await expect(node('outside')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+K')
  await page.getByRole('textbox', { name: 'Search the project' }).fill('outside')
  await page.getByRole('option').first().click()
  await expect(rail.getByRole('button', { name: /^The Floor/ })).toHaveAttribute('aria-current', 'page')
  await expect(node('outside')).toBeVisible()

  // A copy of the Floor starts with everything on it, kept live.
  await rail.getByRole('button', { name: 'Create new overlay sheet' }).click()
  await page.getByRole('menu', { name: 'New overlay sheet' }).getByRole('menuitem', { name: /^Copy of the Floor/ }).click()
  const copyName = rail.getByRole('textbox', { name: 'New sheet name' })
  await expect(copyName).toHaveValue(/^Floor Copy/)
  await copyName.press('Enter')
  await expect(rail.getByRole('button', { name: /^Floor Copy/ })).toHaveAttribute('aria-current', 'page')
  await expect(node('outside')).toBeVisible()
  await rail.getByRole('button', { name: /^The Floor/ }).click()
  expect(await page.evaluate(() => (window as any).__ambioGraphStore.getState().floorLayouts)).toEqual(floorLayouts)
})

test('culls a large planned sheet and retains measurements during zoom', async () => {
  // Put the compact source near the center of the sheet's opening camera.
  // The target is beyond the view at the minimum zoom.
  const planned = Array.from({ length: 180 }, (_, i) => ({
    id: `large-planned-${i}`, workspaceId: 'demo', sheetId: 'sheet_runtime', name: `Planned ${i}`,
    kind: i === 0 ? 'file' : 'system', status: 'planned', approvalStatus: 'approved', parentPlannedId: null,
    positionX: i === 0 ? 72_300 : 1500 + i * 800, positionY: i === 0 ? 100 : 1200,
    width: i === 0 ? 220 : 620, height: i === 0 ? 110 : 420, scale: 1,
    metadata: {}, createdBy: 'user', createdAt: 1, updatedAt: 1,
  }))
  await page.route(/\/api\/sheets\/sheet_runtime\?/, route => route.fulfill({ json: {
    sheet: { id: 'sheet_runtime', workspaceId: 'demo', name: 'Runtime Draft', purpose: '', kind: 'structure',
      folder: '', createdBy: 'user', revision: 1, createdAt: 1, updatedAt: 1 },
    elements: [], annotations: [], planned, plannedEdges: [{
      id: 'offscreen-link', sheetId: 'sheet_runtime', srcPlanned: 'large-planned-0', dstPlanned: 'large-planned-179', approvalStatus: 'approved',
    }], layouts: [], removals: [],
  } }))
  await page.getByRole('button', { name: 'Runtime Draft', exact: true }).click()
  const canvas = page.locator('[data-ambio-canvas]').first()
  // A line into off-screen space must retain its endpoint handle geometry.
  await page.getByRole('button', { name: 'Expand Runtime Draft', exact: true }).click()
  await page.getByRole('button', { name: 'Show All Sheet Relationships', exact: true }).click()
  const relationship = canvas.locator('.react-flow__edge[data-id="pedge:offscreen-link"] .react-flow__edge-path')
  await expect(relationship).toBeAttached()
  expect(await relationship.getAttribute('d')).not.toContain('NaN')
  const compactFile = canvas.locator('.react-flow__node[data-id="planned:large-planned-0"]')
  await expect(compactFile.locator('[data-render-tier]')).toBeAttached()
  await expect(compactFile.locator('.ambio-sheet-change-badge')).toHaveText('Added')
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  await expect.poll(() => canvas.locator('.react-flow__node').count()).toBeLessThan(80)
  await expect(canvas.locator('.react-flow__node[data-id="planned:large-planned-179"]')).toHaveCount(0)
  await expect(relationship).toBeAttached()
  expect(await relationship.getAttribute('d')).not.toContain('NaN')
  await canvas.evaluate(root => {
    ;(window as any).__sheetMountCount = 0
    ;(window as any).__sheetMountObserver = new MutationObserver(records => {
      for (const record of records) for (const added of record.addedNodes) if (added instanceof Element) {
        ;(window as any).__sheetMountCount += added.querySelectorAll('.react-flow__node').length + Number(added.matches('.react-flow__node'))
      }
    })
    ;(window as any).__sheetMountObserver.observe(root, { childList: true, subtree: true })
  })
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -100)
  await page.waitForTimeout(700)
  expect(await page.evaluate(() => (window as any).__sheetMountCount)).toBeLessThan(80)
  await page.evaluate(() => (window as any).__sheetMountObserver.disconnect())
  await page.unroute(/\/api\/sheets\/sheet_runtime\?/)
})

test('a pasted Markdown spec becomes a draft sheet, and a sheet copies out as Markdown', async () => {
  let imported: { markdown?: string; createdBy?: string } | null = null
  await page.route(/\/api\/sheet-import$/, async route => {
    imported = route.request().postDataJSON()
    await route.fulfill({ json: {
      sheet: { id: 'sheet_runtime', workspaceId: 'demo', name: 'Runtime Draft', purpose: '', kind: 'structure',
        folder: '', createdBy: 'user', revision: 1, createdAt: 1, updatedAt: 1 },
      warnings: ['line 9 not understood: some prose'],
    } })
  })
  await page.route(/\/api\/sheets\/sheet_runtime\/markdown\?/, route => route.fulfill({ json: { markdown: '# Runtime Draft\n' } }))
  const runCommand = async (name: string) => {
    await page.keyboard.press('ControlOrMeta+Shift+P')
    await page.getByRole('textbox', { name: 'Command' }).fill(name)
    await page.keyboard.press('Enter')
  }

  await runCommand('New Sheet from Markdown')
  const dialog = page.getByRole('dialog', { name: 'New Sheet from Markdown' })
  await dialog.getByRole('combobox', { name: 'Start from' }).click()
  await page.getByRole('option', { name: 'Add a queue consumer' }).click()
  await expect(dialog.getByRole('textbox', { name: 'Markdown spec' })).toHaveValue(/^# Consume <topic>/)
  await dialog.getByRole('textbox', { name: 'Markdown spec' }).fill('# Runtime Draft\n\n## Add\n- system `Queue`\n')
  await dialog.getByRole('button', { name: 'Draft Sheet' }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => imported?.createdBy).toBe('user')
  expect(imported!.markdown).toContain('- system `Queue`')
  await expect(page.getByText('Runtime Draft drafted, with 1 line left out')).toBeVisible()

  await runCommand('Copy Sheet as Markdown')
  await expect(page.getByText('Sheet copied as Markdown')).toBeVisible()
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('# Runtime Draft\n')

  // A Mermaid sketch goes through the same import as a spec.
  await runCommand('New Sheet from Markdown')
  await dialog.getByRole('textbox', { name: 'Markdown spec' }).fill('flowchart LR\n  a["MCP Server"] --> q[Job Queue]\n')
  await dialog.getByRole('button', { name: 'Draft Sheet' }).click()
  await expect.poll(() => imported?.markdown).toContain('- system `Job Queue`')
  expect(imported!.markdown).toContain('## Context\n- system `MCP Server`')

  await runCommand('Copy Map as Mermaid')
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toMatch(/^```mermaid/)
  const diagram = await app.evaluate(({ clipboard }) => clipboard.readText())
  expect(diagram).toMatch(/^```mermaid\nflowchart LR\n/)
  expect(diagram).toContain('["MCP Server"]')
})

test('project chrome stays quiet and chat uses the reclaimed footer space', async () => {
  const project = page.getByRole('button', { name: /^Switch project,/ })
  await expect(project).toContainText('Ambio Canvas Fixture')
  await page.locator('.ambio-toolbar').screenshot({ path: 'test-results/project-title-toolbar.png' })
  await expect(page.getByRole('contentinfo', { name: 'Application status' })).toHaveCount(0)
  await expect(page.getByText('INDEX CLEAN', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Record investigation', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Agent log', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Review Changes', exact: true })).toBeVisible()
  await page.getByRole('button', { name: /^Message agent/ }).click()
  const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
  await expect.poll(async () => {
    const box = await inbox.boundingBox()
    return Math.abs(page.viewportSize()!.height - box!.y - box!.height)
  }).toBeLessThan(2)
  await page.setViewportSize({ width: 900, height: 600 })
  const longName = 'Ambio Canvas Fixture — a project with a very long display name that should stay within its toolbar space'
  await page.evaluate(name => {
    const store = (window as any).__ambioGraphStore
    store.setState({ currentProject: { ...store.getState().currentProject, name } })
  }, longName)
  await expect(project).toHaveAttribute('title', longName)
  await expect(project.locator('strong')).toHaveText(longName)
  expect(await project.locator('strong').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
  for (const name of ['Review Changes', 'Search the project', 'Fit view']) {
    const box = await page.getByRole('button', { name, exact: true }).boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(900)
  }
  await expect.poll(async () => {
    const box = await inbox.boundingBox()
    return Math.abs(600 - box!.y - box!.height)
  }).toBeLessThan(2)
  await page.locator('.ambio-toolbar').screenshot({ path: 'test-results/project-title-toolbar-narrow.png' })
})

test('the toolbar project title switches projects from Map and Code', async () => {
  const title = page.getByRole('button', { name: 'Switch project, Ambio Canvas Fixture' })
  const picker = page.getByRole('dialog', { name: 'Switch project' })
  const other = picker.getByRole('button', { name: /^shopfront/ })
  await title.press('Enter')
  await expect(title).toHaveAttribute('aria-expanded', 'true')
  await expect(other).toBeVisible()
  await expect(picker.getByRole('button', { name: /^Ambio Canvas Fixture/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  await expect(title).toBeFocused()

  await title.click()
  await expect(other).toBeVisible()
  await title.click()
  await expect(picker).toBeHidden()
  await expect(title).toHaveAttribute('aria-expanded', 'false')

  await title.click()
  await expect(other).toBeVisible()
  await expect(picker.getByText('Loading projects…')).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect(other).toBeFocused()
  await page.keyboard.press('Enter')
  // Opening a project from inside Ambio goes through mapping; shopfront has
  // never been set up, so it starts there (DECISIONS 2026-11-29). Only a
  // launch from the file manager or the command line opens straight in Code.
  await expect(page.getByRole('heading', { name: 'Set up your project' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Project name' })).toHaveValue('shopfront')
  await expect(picker).toBeHidden()
})

test('long project reads expose progress and Stop, then disappear on completion', async () => {
  await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().connectionStatus)).toBe('connected')
  let stopped: unknown
  await page.route(/\/api\/workspace-index-cancel$/, async route => {
    stopped = route.request().postDataJSON()
    await route.fulfill({ json: { stopped: true } })
  })
  await page.evaluate(() => (window as any).__ambioGraphStore.setState({ isIndexing: true, indexingProgress: { indexed: 3, total: 10 } }))
  const progress = page.getByRole('progressbar', { name: /your map/ })
  await expect(progress).toHaveCount(0)
  await expect(progress).toBeVisible()
  await expect(progress).toHaveAttribute('value', '3')
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect.poll(() => stopped).toEqual({ workspaceId: 'demo' })
  await page.evaluate(() => (window as any).__ambioGraphStore.setState({ isIndexing: false, indexingProgress: null }))
  await expect(progress).toHaveCount(0)
})

test('short project reads stay quiet', async () => {
  await page.evaluate(() => (window as any).__ambioGraphStore.setState({ isIndexing: true }))
  await page.evaluate(() => (window as any).__ambioGraphStore.setState({ isIndexing: false }))
  await page.waitForTimeout(1700)
  await expect(page.getByText('Updating your map…', { exact: true })).toHaveCount(0)
})

test('recording starts from Tools and keeps its Stop control visible', async () => {
  let started: any
  let stopped: any
  await page.route(/\/api\/investigation\/start$/, async route => {
    started = route.request().postDataJSON()
    await route.fulfill({ json: { id: 'recording-fixture', name: 'Test capture', commit: '' } })
  })
  await page.route(/\/api\/investigation\/stop$/, async route => {
    stopped = route.request().postDataJSON()
    await route.fulfill({ json: { id: 'recording-fixture', eventCount: 2 } })
  })
  await page.getByRole('menubar').getByRole('menuitem', { name: 'Tools', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Start / Stop Recording', exact: true }).click()
  await expect.poll(() => started?.workspaceId).toBe('demo')
  const stop = page.getByRole('button', { name: /^Recording \d/ })
  await expect(stop).toBeVisible()
  await stop.click()
  await expect.poll(() => stopped).toEqual({ workspaceId: 'demo' })
  await expect(stop).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Saved 2 events - watch it' })).toBeVisible()
})

test('lost live updates warn clearly and clear after reconnecting', async () => {
  await page.evaluate(() => (window as any).__ambioGraphStore.setState({ connectionStatus: 'disconnected' }))
  await expect(page.getByText('Your map isn’t updating', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible()
  await page.evaluate(() => (window as any).__ambioGraphStore.setState({ connectionStatus: 'connected' }))
  await expect(page.getByText('Your map isn’t updating', { exact: true })).toHaveCount(0)
})

test('brief connection gaps do not leave a warning after recovery', async () => {
  await page.evaluate(() => (window as any).__ambioGraphStore.setState({ connectionStatus: 'disconnected' }))
  await page.evaluate(() => (window as any).__ambioGraphStore.setState({ connectionStatus: 'connected' }))
  await page.waitForTimeout(3300)
  await expect(page.getByText('Your map isn’t updating', { exact: true })).toHaveCount(0)
})

test('a failed Stop stays actionable and clears when the read finishes', async () => {
  await page.route(/\/api\/workspace-index-cancel$/, route => route.fulfill({ status: 500, json: { error: 'Could not stop' } }))
  await page.evaluate(() => (window as any).__ambioGraphStore.setState({ isIndexing: true }))
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.getByText('Could not stop reading the project', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Project Settings', exact: true })).toBeVisible()
  await page.evaluate(() => (window as any).__ambioGraphStore.setState({ isIndexing: false }))
  await expect(page.getByText('Could not stop reading the project', { exact: true })).toHaveCount(0)
})

test('unfinished drafts can be dismissed and recovered from the Agent menu', async () => {
  let drafts: unknown[] = [{ sessionId: 'draft-fixture', rationale: 'Map the project', systemCount: 4, chunkCount: 2, updatedAt: Date.now() }]
  await page.route(/\/api\/architecture-proposal-drafts\?/, route => route.fulfill({ json: drafts }))
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:proposal-draft')))
  const title = page.getByText('Your agent is mapping the project…', { exact: true })
  await expect(title).toBeVisible()
  await expect(page.locator('.ambio-lane')).not.toContainText('chunk')
  await page.getByRole('button', { name: 'Hide — reopen from Agent → Architecture Draft' }).click()
  await expect(title).toHaveCount(0)
  await page.getByRole('menubar').getByRole('menuitem', { name: 'Agent', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Architecture Draft…', exact: true }).click()
  await expect(title).toBeVisible()
  drafts = []
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:proposal-draft')))
  await expect(title).toHaveCount(0)
})

test('an old architecture draft explains recovery and can be discarded', async () => {
  let drafts: unknown[] = [{ sessionId: 'old-draft', rationale: 'Map the project', systemCount: 4, chunkCount: 2, updatedAt: Date.now() - 6 * 60_000 }]
  let discarded: unknown
  await page.route(/\/api\/architecture-proposal-drafts\?/, route => route.fulfill({ json: drafts }))
  await page.route(/\/api\/architecture-proposal-drafts\/old-draft\/abort$/, async route => {
    discarded = route.request().postDataJSON()
    drafts = []
    await route.fulfill({ json: { aborted: true } })
  })
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:proposal-draft')))
  const title = page.getByText('An architecture draft is unfinished', { exact: true })
  await expect(title).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open chat', exact: true })).toBeVisible()
  const discard = page.getByRole('status').getByRole('button', { name: 'Discard draft', exact: true })
  await discard.click()
  const dialog = page.getByRole('alertdialog', { name: 'Discard this unfinished architecture draft?' })
  await expect(dialog).toHaveAccessibleDescription('Your code and current map will be kept.')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  expect(discarded).toBeUndefined()
  await discard.click()
  await dialog.getByRole('button', { name: 'Discard draft', exact: true }).click()
  await expect.poll(() => discarded).toEqual({ workspaceId: 'demo' })
  await expect(title).toHaveCount(0)
})

/** Where a node sits on the canvas, in flow coordinates: unlike its screen
 * box, it does not change when the camera settles or pans. */
async function flowPosition(node: Locator) {
  return node.evaluate(element => {
    const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec((element as HTMLElement).style.transform)
    return match ? { x: Number(match[1]), y: Number(match[2]) } : { x: NaN, y: NaN }
  })
}

/** Drags a system by its header once the camera has stopped, so the gesture
 * lands where it was aimed. */
async function dragSystem(system: Locator) {
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const box = (await system.boundingBox())!
  await page.mouse.move(box.x + 24, box.y + 12)
  await page.mouse.down()
  await page.mouse.move(box.x + 54, box.y + 40, { steps: 12 })
  await page.mouse.up()
}

test('Edit → Undo puts a moved system back, and Redo moves it again', async () => {
  const system = page.locator('.react-flow__node[data-id="sys_mcp"]')
  await expect(system).toBeVisible()
  const start = await flowPosition(system)
  await dragSystem(system)
  await expect.poll(async () => (await flowPosition(system)).x - start.x).toBeGreaterThan(15)
  const moved = await flowPosition(system)
  // The move is undoable once saved, which can trail the drop on a slow runner.
  await page.waitForFunction(() => (window as unknown as { __ambioCanUndo: () => boolean }).__ambioCanUndo())
  await page.keyboard.press('ControlOrMeta+Z')
  await expect.poll(async () => Math.abs((await flowPosition(system)).x - start.x)).toBeLessThan(1)
  await expect.poll(async () => Math.abs((await flowPosition(system)).y - start.y)).toBeLessThan(1)
  await page.waitForFunction(() => (window as unknown as { __ambioCanRedo: () => boolean }).__ambioCanRedo())
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect.poll(async () => Math.abs((await flowPosition(system)).x - moved.x)).toBeLessThan(1)
  await expect.poll(async () => Math.abs((await flowPosition(system)).y - moved.y)).toBeLessThan(1)
})

test('Split System… draws the split on a new sheet', async () => {
  let imported: { markdown?: string } | null = null
  await page.route(/\/api\/sheet-import$/, async route => {
    imported = route.request().postDataJSON()
    await route.fulfill({ json: {
      sheet: { id: 'sheet_runtime', workspaceId: 'demo', name: 'Runtime Draft', purpose: '', kind: 'structure',
        folder: '', createdBy: 'user', revision: 1, createdAt: 1, updatedAt: 1 },
      warnings: [],
    } })
  })
  await page.locator('.react-flow__node[data-id="sys_mcp"]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Split System…' }).click()
  await expect.poll(() => imported?.markdown).toMatch(/^# Split MCP Server\n/)
  expect(imported!.markdown).toContain('- system `MCP Server: first part`')
  await expect(page.getByText('Split MCP Server drawn on a sheet')).toBeVisible()
})

test('a placed system stays put when files arrive and other systems are renamed', async () => {
  const system = page.locator('.react-flow__node[data-id="sys_mcp"]')
  await expect(system).toBeVisible()
  const start = await flowPosition(system)
  await dragSystem(system)
  await expect.poll(async () => (await flowPosition(system)).x - start.x).toBeGreaterThan(15)
  await page.waitForTimeout(400)
  const placed = await flowPosition(system)

  // What indexing does: a new file appears in another system, a system is
  // renamed, and the snapshot arrives again with fresh objects.
  await page.evaluate(() => {
    const store = (window as any).__ambioGraphStore
    const state = store.getState()
    store.setState({
      files: [...state.files.map((file: object) => ({ ...file })), {
        ...state.files[0], id: 'file_new', relPath: 'src/shared/newHelper.ts', path: '/ambio/src/shared/newHelper.ts', systemId: 'sys_shared',
      }],
      systems: state.systems.map((item: { id: string; name: string }) => ({ ...item, name: item.id === 'sys_canvas' ? 'Canvas' : item.name })),
    })
  })
  await page.waitForTimeout(600)
  const after = await flowPosition(system)
  expect(Math.abs(after.x - placed.x)).toBeLessThan(1)
  expect(Math.abs(after.y - placed.y)).toBeLessThan(1)
})

test('Delete on a sheet proposes removing live code, listed and restorable', async () => {
  let restored = false
  page.on('request', request => {
    if (request.url().includes('/removals/sys_shared') && request.method() === 'DELETE') restored = true
  })
  // A sheet shows only its own scope, so this one holds Shared Types as a member.
  await page.route(/\/api\/sheets\/sheet_new\?/, route => route.fulfill({ json: {
    sheet: { id: 'sheet_new', workspaceId: 'demo', name: 'New system', purpose: '', kind: 'structure', folder: '', createdBy: 'user', revision: 1, createdAt: 2, updatedAt: 2 },
    elements: [{ id: 'member_shared', sheetId: 'sheet_new', systemId: 'sys_shared', fileId: null, infraId: null, symbolRef: null, label: 'Shared Types', positionX: 0, positionY: 0, width: null, height: null }],
    annotations: [], planned: [], plannedEdges: [], layouts: [], removals: [],
  } }))
  await page.locator('.react-flow__pane').click({ button: 'right', position: { x: 900, y: 600 } })
  await page.getByRole('menuitem', { name: 'New System Here…' }).click()
  await expect(page.locator('.react-flow__node[data-id^="planned:"]').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('.react-flow__pane').click({ position: { x: 420, y: 420 } })
  // New System Here fits its new card. Reach the other system through the
  // normal navigation path before testing its removal, rather than clicking
  // a node that is correctly outside the camera after that fit.
  await page.keyboard.press('ControlOrMeta+K')
  await page.getByRole('textbox', { name: 'Search the project' }).fill('Shared Types')
  await page.getByRole('option').filter({ hasText: 'Shared Types' }).first().click()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  const system = page.locator('.react-flow__node[data-id="sys_shared"]')
  await system.click({ position: { x: 10, y: 10 } })
  await page.keyboard.press('Delete')
  await expect(page.getByText(/proposed for removal/).first()).toBeVisible()
  await expect(system).toBeHidden()
  const removed = page.getByLabel('Removed on this sheet')
  await expect(removed).toContainText('sys_shared')
  await removed.getByRole('button', { name: /^Restore / }).click()
  await expect.poll(() => restored).toBe(true)
  await expect(system).toBeVisible()
})

test('a map change the code disagrees with offers the work order that makes it match', async () => {
  await page.route(/\/api\/architecture\/edits$/, route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      changes: [{ op: 'assign', changed: true, eventIds: [7] }],
      codeFit: [{
        kind: 'folder', fileId: 'file_canvas', filePath: 'src/renderer/canvas/AmbioCanvas.tsx',
        systemId: 'sys_shared', systemName: 'Shared',
        summary: 'AmbioCanvas.tsx belongs to Shared, but the rest of Shared is in src/shared/',
        ask: 'Move src/renderer/canvas/AmbioCanvas.tsx to src/shared/AmbioCanvas.tsx and update every import of it.',
      }],
    }),
  }))
  const file = await revealFileNode('file_canvas')
  await file.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Take Out of / }).click()
  await expect(page.getByText('the rest of Shared is in src/shared/')).toBeVisible()
  await page.getByRole('button', { name: 'Make the Code Match…' }).click()
  await agentMenu(page.getByRole('complementary', { name: 'Agent inbox' })).choose('claude-code')
  const instruction = page.locator('textarea').first()
  await expect(instruction).toBeVisible()
  await expect(instruction).toHaveValue(/make the code match it\.[\s\S]*Move src\/renderer\/canvas\/AmbioCanvas\.tsx to src\/shared\/AmbioCanvas\.tsx/)

  // Ambio keeps the file to check, and shows the check on the sent order.
  await expect(page.getByText('Ambio checks the code afterwards')).toBeVisible()
  let sent: { codeFitFileIds?: string[]; id?: string; note?: string } | undefined
  await page.route(/\/api\/canvas\/send$/, async route => {
    sent = route.request().postDataJSON()
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...sent, workspaceId: 'demo', status: 'queued', createdAt: 5 }) })
  })
  await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      nextCursor: '', availableCount: 0,
      messages: sent ? [{
        id: sent.id, workspaceId: 'demo', sheetId: null, note: sent.note, selection: '[]', changeSummary: '',
        sheetContext: '', buildSpec: '', status: 'answered', createdAt: 5,
        codeChecks: [{
          state: 'agrees', now: 'src/shared/AmbioCanvas.tsx now lives with the rest of Shared',
          sent: { kind: 'folder', fileId: 'file_canvas', filePath: 'src/renderer/canvas/AmbioCanvas.tsx', systemId: 'sys_shared', systemName: 'Shared', summary: '', ask: '' },
        }],
      }] : [],
    }),
  }))
  await instruction.press('Enter')
  await expect.poll(() => sent?.codeFitFileIds).toEqual(['file_canvas'])
  await expect(page.getByText('Ambio checked the code: it now matches the map.')).toBeVisible()
})

test('the inbox is a conversation: follow-ups stay together and other conversations are a menu away', async () => {
  const turn = (id: string, note: string, status: string, extra = {}) => ({
    id, workspaceId: 'demo', sheetId: null, note, selection: '[]', changeSummary: '',
    sheetContext: '', buildSpec: '', status, createdAt: 5, deliveredTo: null, answerAnnotationId: null, ...extra,
  })
  const messages = [
    turn('old', 'Add 2 and 3', 'answered', { reply: { agent: 'Codex', body: 'The sum is 5.', createdAt: 6, result: { checks: [{ command: 'Add 2 and 3', outcome: '5' }] } } }),
    turn('q1', 'Where is retry handled?', 'answered', { threadId: 'q1', createdAt: 10, reply: { agent: 'Codex', body: 'In the queue worker.', createdAt: 11 } }),
    turn('q2', 'Add a retry queue', 'queued', { threadId: 'q1', createdAt: 12 }),
  ]
  let cancelled = ''
  await page.route(/\/api\/canvas\/cancel$/, async route => {
    cancelled = route.request().postDataJSON().msgId
    messages[2] = { ...messages[2], status: 'cancelled' }
    await route.fulfill({ json: {} })
  })
  let sent: { threadId?: string; plan?: boolean; note?: string } | undefined
  await page.route(/\/api\/canvas\/send$/, async route => {
    sent = route.request().postDataJSON()
    await route.fulfill({ json: { ...sent, workspaceId: 'demo', status: 'queued', createdAt: 20 } })
  })
  await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({ json: { nextCursor: '', availableCount: 1, messages: [...messages].reverse() } }))
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const inbox = page.getByRole('complementary', { name: 'Agent inbox' })

  // The most recent conversation is open, with both of its turns. Only a /plan turn is labelled, so these are not.
  await expect(inbox.getByRole('heading', { name: 'Where is retry handled?', exact: true })).toBeVisible()
  await expect(inbox.locator('.ambio-inbox__message')).toHaveCount(2)
  await expect(inbox.locator('.ambio-inbox__turn-plan')).toHaveCount(0)
  await expect(inbox).not.toContainText('Add 2 and 3')

  // A turn no agent took does not hold the message box; the follow-up withdraws it and continues the conversation.
  await agentMenu(inbox).choose('claude-code')
  await expect(inbox.locator('.ambio-inbox__turn-status')).toContainText('No agent has taken this turn.')
  await expect(inbox.getByRole('textbox', { name: 'Instruction for your agent' })).toBeEnabled()
  await inbox.getByRole('textbox', { name: 'Instruction for your agent' }).fill('Now add a test for it')
  await inbox.getByRole('textbox', { name: 'Instruction for your agent' }).press('Enter')
  await expect.poll(() => cancelled).toBe('q2')
  await expect.poll(() => sent?.threadId).toBe('q1')

  // The other conversation is in the list, marked as a waiting answer; the
  // follow-up just sent says the agent is on it. No filters or stage names.
  await expect(drawerButton(page, 'Sessions').locator('.ambio-drawer-buttons__dot')).toBeVisible()
  const sum = await sessionRow(page, 'Add 2 and 3')
  await expect(sum.locator('.ambio-session-row__unread')).toBeVisible()
  await expect((await sessionRow(page, 'Where is retry handled?')).locator('.ambio-session-row__working')).toBeVisible()
  await expect(drawer(page, 'Sessions').locator('.ambio-session-row')).toHaveCount(2)
  await expect(drawer(page, 'Sessions')).not.toContainText(/Answered|Needs review|Filter/)
  // The open title stays readable.
  expect(await inbox.locator('.ambio-inbox__heading h2').evaluate(element => getComputedStyle(element).color)).toBe('rgb(240, 241, 235)')
  await openSession(page, 'Add 2 and 3')
  await expect(inbox).toContainText('The sum is 5.')
  await expect(inbox).not.toContainText('Add a retry queue')
  await expect(sum.locator('.ambio-session-row__unread')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Message agent', exact: true })).toBeVisible()
  await expect(inbox).not.toContainText('Ready for review')
  await expect(inbox.getByRole('button', { name: 'View changes' })).toHaveCount(0)
  // The agent's report is folded under its work, in the turn's details.
  await inbox.locator('.ambio-turn__fold > summary').click()
  await inbox.getByRole('button', { name: 'Turn details' }).click()
  await expect(inbox.getByText('Checks', { exact: true })).toBeVisible()
  await expect(inbox.getByRole('button', { name: 'Accept result' })).toHaveCount(0)

  // A new conversation starts empty and sends without a thread to continue.
  await newConversation(page)
  await expect(inbox.locator('.ambio-inbox__message')).toHaveCount(0)
  sent = undefined
  await inbox.getByRole('textbox', { name: 'Instruction for your agent' }).fill('Something unrelated')
  await inbox.getByRole('textbox', { name: 'Instruction for your agent' }).press('Enter')
  await expect.poll(() => sent?.note).toBe('Something unrelated')
  expect(sent?.threadId).toBeUndefined()

  // Each message can be copied, a reply shows when it came, and Fork from here starts a new conversation that carries the old one.
  await openSession(page, 'Add 2 and 3')
  const reply = inbox.locator('.ambio-turn').filter({ hasText: 'The sum is 5.' })
  await reply.hover()
  await expect(reply.getByRole('button', { name: 'Copy reply' })).toBeVisible()
  await expect(reply.locator('.ambio-turn__time')).toBeVisible()
  // The tools float in the space under the reply: hidden, they leave no gap.
  const tools = reply.locator('.ambio-message-tools')
  expect(await tools.evaluate(element => element.getBoundingClientRect().top >= element.parentElement!.getBoundingClientRect().bottom - 1)).toBe(true)
  await inbox.screenshot({ path: 'test-results/message-tools.png' })
  // On the person's own message, Copy and Fork sit in its top line, inside the bubble.
  const yours = inbox.locator('.ambio-inbox__user')
  await yours.hover()
  await expect(yours.getByRole('button', { name: 'Copy message' })).toBeVisible()
  expect(await yours.evaluate(bubble => { const outer = bubble.getBoundingClientRect(); const box = bubble.querySelector('.ambio-message-tools')!.getBoundingClientRect()
    return box.top >= outer.top && box.bottom <= outer.bottom && box.right <= outer.right })).toBe(true)
  await inbox.screenshot({ path: 'test-results/message-tools-yours.png' })
  // Forking from it starts a new conversation with that message back in the box to change.
  await yours.getByRole('button', { name: 'Fork from here' }).click()
  await expect(inbox.locator('.ambio-inbox__message')).toHaveCount(0)
  await expect(inbox.getByRole('textbox', { name: 'Instruction for your agent' })).toHaveValue('Add 2 and 3')
  await expect(inbox.getByText('Forked conversation, sent with your message')).toHaveCount(0)
  await openSession(page, 'Add 2 and 3')
  await reply.hover()
  await reply.getByRole('button', { name: 'Fork from here' }).click()
  await expect(inbox.locator('.ambio-inbox__message')).toHaveCount(0)
  await expect(inbox.getByText('Forked conversation, sent with your message')).toBeVisible()
  sent = undefined
  await inbox.getByRole('textbox', { name: 'Instruction for your agent' }).fill('Now multiply them')
  await inbox.getByRole('textbox', { name: 'Instruction for your agent' }).press('Enter')
  await expect.poll(() => sent?.note).toContain('You: Add 2 and 3\n\nCodex: The sum is 5.')
  expect(sent?.note?.endsWith('Now multiply them')).toBe(true)
  expect(sent?.threadId).toBeUndefined()
})

test('an agent\'s question appears on the turn it is working on and is answered in one press', async () => {
  const turn = { id: 'build-1', workspaceId: 'demo', sheetId: null, note: 'Add the retry queue', selection: '[]', changeSummary: '',
    sheetContext: '', buildSpec: '', status: 'delivered', leaseExpiresAt: Date.now() + 600_000, agent: 'claude-code', createdAt: 5,
    deliveredTo: 'conn', answerAnnotationId: null, threadId: 'build-1' }
  const question = { id: 'perm-1', workspaceId: 'demo', messageId: 'build-1', hostId: 'claude-code', title: 'Use Bash', detail: 'npm install bullmq',
    kind: 'execute', askedAt: Date.now(), expiresAt: Date.now() + 100_000 }
  let pending = [question]
  let decided: { id?: string; decision?: string } | undefined
  await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({ json: { nextCursor: '', availableCount: 0, messages: [turn] } }))
  await page.route(/\/api\/agent\/permission\?/, route => route.fulfill({ json: { requests: pending } }))
  await page.route(/\/api\/agent\/permission\/decide$/, async route => {
    decided = route.request().postDataJSON()
    pending = []
    await route.fulfill({ json: decided })
  })
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
  const card = inbox.getByRole('group', { name: 'Permission request: Use Bash' })
  await expect(card).toContainText('npm install bullmq')
  await card.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect.poll(() => decided).toEqual({ workspaceId: 'demo', id: 'perm-1', decision: 'allow' })
  await expect(card).toHaveCount(0)
})

test('an agent\'s own questions are answered with its choices or in the user\'s words', async () => {
  const turn = { id: 'build-2', workspaceId: 'demo', sheetId: null, note: 'Add the retry queue', selection: '[]', changeSummary: '',
    sheetContext: '', buildSpec: '', status: 'delivered', leaseExpiresAt: Date.now() + 600_000, agent: 'claude-code', createdAt: 5,
    deliveredTo: 'conn', answerAnnotationId: null, threadId: 'build-2' }
  const question = { id: 'ask-1', workspaceId: 'demo', messageId: 'build-2', hostId: 'claude-code', title: 'Queue', kind: 'question',
    questions: [
      { question: 'Which queue library?', header: 'Queue', options: [{ label: 'BullMQ', description: 'Redis-backed' }, { label: 'pg-boss' }] },
      { question: 'Which jobs retry?', multiSelect: true, options: [{ label: 'Emails' }, { label: 'Webhooks' }, { label: 'Exports' }] },
    ], askedAt: Date.now(), expiresAt: Date.now() + 600_000 }
  let pending = [question]
  let decided: { decision?: string; answers?: Record<string, string> } | undefined
  await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({ json: { nextCursor: '', availableCount: 0, messages: [turn] } }))
  await page.route(/\/api\/agent\/permission\?/, route => route.fulfill({ json: { requests: pending } }))
  await page.route(/\/api\/agent\/permission\/decide$/, async route => {
    decided = route.request().postDataJSON()
    pending = []
    await route.fulfill({ json: decided })
  })
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
  const card = inbox.getByRole('form', { name: 'Question: Which queue library?' })
  await expect(card).toContainText('Redis-backed')
  const answer = card.getByRole('button', { name: 'Answer', exact: true })
  await expect(answer).toBeDisabled()
  // A choice, then the user's own words instead of it.
  await card.getByRole('radio', { name: /BullMQ/ }).check()
  await card.getByRole('textbox', { name: 'Another answer: Which queue library?' }).fill('Whatever we already use')
  await expect(card.getByRole('radio', { name: /BullMQ/ })).not.toBeChecked()
  await expect(answer).toBeDisabled()
  await card.getByRole('checkbox', { name: 'Emails' }).check()
  await card.getByRole('checkbox', { name: 'Exports' }).check()
  await answer.click()
  await expect.poll(() => decided).toEqual({ workspaceId: 'demo', id: 'ask-1', decision: 'answer',
    answers: { 'Which queue library?': 'Whatever we already use', 'Which jobs retry?': 'Emails, Exports' } })
  await expect(card).toHaveCount(0)
})

test('a message goes as written; /plan asks for a plan first, for that message only', async () => {
  const sent: Array<{ note?: string; plan?: boolean }> = []
  await page.route(/\/api\/canvas\/send$/, async route => {
    const body = route.request().postDataJSON()
    sent.push(body)
    await route.fulfill({ json: { ...body, workspaceId: 'demo', status: 'queued', createdAt: 5 + sent.length } })
  })
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
  await agentMenu(inbox).choose('claude-code')
  const box = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
  await expect(inbox.getByRole('button', { name: /^Request type/ })).toHaveCount(0)
  await box.fill('/plan')
  await box.press('Enter')
  await expect(inbox.getByRole('button', { name: 'Plan first. Remove' })).toBeVisible()
  await inbox.getByRole('button', { name: 'Plan first. Remove' }).click()
  // Between words already written, which stay.
  await box.fill('Split checkout its own system')
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(15, 15))
  await box.pressSequentially('/pla')
  await expect(inbox.getByRole('listbox', { name: 'Commands' }).getByRole('option').first()).toContainText('/plan')
  // What was written stays in sight under the menu.
  const [menu, written] = await Promise.all([inbox.getByRole('listbox', { name: 'Commands' }).boundingBox(), box.boundingBox()])
  expect(menu!.y + menu!.height).toBeLessThanOrEqual(written!.y)
  await page.screenshot({ path: 'test-results/command-mid-message.png' })
  await box.press('Enter')
  await expect(inbox.getByRole('button', { name: 'Plan first. Remove' })).toBeVisible()
  await expect(box).toHaveValue('Split checkout its own system')
  await box.fill('Split checkout into its own system')
  await box.press('Enter')
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]).toMatchObject({ note: 'Split checkout into its own system', plan: true })
  await expect(inbox.getByRole('button', { name: 'Plan first. Remove' })).toHaveCount(0)
  await expect(inbox.locator('.ambio-inbox__turn-plan')).toHaveText(['Plan'])
  // The next message is ordinary again: sent exactly as typed, and not labelled.
  await box.fill('Go ahead with that')
  await box.press('Enter')
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1]).toMatchObject({ note: 'Go ahead with that' })
  expect(sent[1].plan).toBeUndefined()
  await expect(inbox.locator('.ambio-inbox__turn-plan')).toHaveText(['Plan'])
})

test(DICTATION_TEST, async () => {
  test.skip(process.platform === 'darwin', 'macOS requests microphone access through a native permission dialog.')
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
  const box = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
  const waveform = inbox.getByRole('status', { name: 'Recording', exact: true })
  const attach = inbox.getByRole('button', { name: 'Attach context', exact: true })
  const getUnrequestedMicrophone = () => page.evaluate(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach(track => track.stop())
      return 'granted'
    } catch (error) { return (error as DOMException).name }
  })
  await box.fill('Keep this draft.')
  expect(await getUnrequestedMicrophone()).toBe('NotAllowedError')
  await inbox.getByRole('button', { name: 'Dictate', exact: true }).click()
  await expect(waveform).toBeVisible()
  await expect(attach).toHaveCount(0)
  expect(await getUnrequestedMicrophone()).toBe('NotAllowedError')
  // Esc cancels dictation and keeps the draft as it was.
  await box.press('Escape')
  await expect(waveform).toHaveCount(0)
  await expect(attach).toBeVisible()
  await expect(box).toHaveValue('Keep this draft.')
  await inbox.getByRole('button', { name: 'Dictate', exact: true }).click()
  await expect(waveform).toBeVisible()
  await inbox.getByRole('button', { name: 'Finish dictation' }).click()
  await expect(inbox.getByText('No speech was heard.', { exact: false })).toBeVisible()
  await expect(box).toHaveValue('Keep this draft.')

  // Hold the final result so the normal composer has to appear while decoding is pending.
  const finalResultEvent = 'test:release-dictation-result'
  await app.evaluate(({ ipcMain }, event) => {
    ipcMain.removeHandler('dictation:transcribe')
    ipcMain.handle('dictation:transcribe', () => new Promise<string>(resolve => {
      ipcMain.once(event, () => resolve('Late transcript'))
    }))
  }, finalResultEvent)
  const dictate = inbox.getByRole('button', { name: 'Dictate', exact: true })
  await dictate.click()
  await expect(waveform).toBeVisible()
  await inbox.getByRole('button', { name: 'Finish dictation' }).click()
  await expect.poll(() => app.evaluate(({ ipcMain }, event) => ipcMain.listenerCount(event), finalResultEvent)).toBe(1)
  await expect(attach).toBeVisible()
  await expect(box).toBeEditable()
  await expect(inbox.getByText('Finalizing transcript…')).toHaveCount(0)
  await expect(inbox.getByRole('button', { name: 'Transcribing dictation', exact: true })).toBeDisabled()
  await box.fill('My edited draft.')
  await expect(inbox.getByRole('button', { name: 'Transcribing dictation', exact: true })).toHaveCount(0)
  await app.evaluate(({ ipcMain }, event) => { ipcMain.emit(event) }, finalResultEvent)
  await expect(dictate).toBeEnabled()
  await expect(box).toHaveValue('My edited draft.')
})

test(LIVE_DICTATION_TEST, async () => {
  test.skip(process.platform === 'darwin', 'macOS requests microphone access through a native permission dialog.')
  test.setTimeout(65_000)
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
  const box = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
  const waveform = inbox.getByRole('status', { name: 'Recording', exact: true })
  const start = async () => {
    await box.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(10, 17))
    await inbox.getByRole('button', { name: 'Dictate', exact: true }).click()
  }
  const visibleSpeech = /^Beginning .*fellow america.* ending$/i
  const draft = 'Beginning replace ending'
  await box.fill(draft)
  await start()
  await expect(waveform).toBeVisible()
  // A row above the center dots acquires ink only when the microphone has signal.
  await expect.poll(() => waveform.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext('2d')
    const pixels = context?.getImageData(0, Math.floor(canvas.height * 0.35), canvas.width, 1).data
    return pixels?.some((value, index) => index % 4 === 3 && value > 0)
  })).toBe(true)
  await expect(box).toHaveValue(visibleSpeech, { timeout: 16_000 })
  await expect(waveform).toBeVisible()
  await expect(box).toHaveValue(/^Beginning .*fellow america.*(?:not what|country).* ending$/i, { timeout: 16_000 })
  expect(await page.evaluate(() => localStorage.getItem('ambio:inbox-draft:demo'))).toBe(draft)
  // Esc cancels dictation and keeps the draft as it was.
  await box.press('Escape')
  await expect(box).toHaveValue(draft)

  await start()
  await expect(box).toHaveValue(visibleSpeech, { timeout: 16_000 })
  await inbox.getByRole('button', { name: 'Finish dictation' }).click()
  await expect(box).toBeEditable({ timeout: 16_000 })
  await expect(inbox.getByRole('button', { name: 'Dictate', exact: true })).toBeEnabled({ timeout: 16_000 })
  await expect(box).toHaveValue(visibleSpeech)
  expect((await box.inputValue()).match(/fellow america/gi)).toHaveLength(1)
})

test(INTERRUPTED_DICTATION_TEST, async () => {
  test.skip(process.platform === 'darwin', 'macOS requests microphone access through a native permission dialog.')
  test.setTimeout(65_000)
  const openAgent = () => page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const savedDraft = () => page.evaluate(() => localStorage.getItem('ambio:inbox-draft:demo'))
  await openAgent()
  const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
  const box = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
  const waveform = inbox.getByRole('status', { name: 'Recording', exact: true })
  const dictate = inbox.getByRole('button', { name: 'Dictate', exact: true })
  await box.fill('')
  await dictate.click()
  await expect(waveform).toBeVisible()

  const minimized = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())
  // CI's Linux display has no window manager, so nothing there can minimize a window.
  if (process.platform !== 'linux') {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize())
    await expect.poll(minimized).toBe(true)
  }
  // Playwright keeps a page reporting itself visible, so say what a minimized one says.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => box.inputValue(), { timeout: 16_000 }).toMatch(/fellow america/i)
  await page.evaluate(() => {
    delete (document as { hidden?: boolean }).hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.restore()
    window.webContents.send('app:open-conversation', { workspaceId: 'demo', threadId: 'another-conversation' })
  })
  await expect.poll(minimized).toBe(false)
  await page.waitForTimeout(500)
  await expect(waveform).toBeVisible()
  await expect(box).toHaveValue(/fellow america/i)

  // Closing the panel finishes the recording.
  await inbox.getByRole('button', { name: 'Close agent inbox' }).click()
  await expect.poll(savedDraft, { timeout: 16_000 }).toMatch(/fellow america/i)
  await openAgent()
  await expect(box).toHaveValue(/fellow america/i)

  // The page going away leaves no time for a final decode.
  await box.fill('')
  await dictate.click()
  await expect(box).toHaveValue(/fellow america/i, { timeout: 16_000 })
  expect(await savedDraft()).toBe('')
  await page.reload()
  expect(await savedDraft()).toMatch(/fellow america/i)
})

test('/worktree configures an eligible new conversation', async () => {
  await page.route(/\/api\/checkouts\?/, route => route.fulfill({ json: {
    workspaceId: 'demo', vcs: 'git', collisions: [], checkouts: [{
      rootId: 'root_demo', path: '/code/ambio', branch: 'main', headState: 'commit',
      isPrimary: true, isFocused: true, changedFiles: 0, ahead: 0, behind: 0, agents: [], overlay: [],
    }],
  } }))
  await page.evaluate(() => {
    window.dispatchEvent(new Event('ambio:checkouts-changed'))
    window.dispatchEvent(new Event('ambio:open-agent-dispatch'))
  })
  const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
  await agentMenu(inbox).choose('claude-code')
  const box = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
  const chip = inbox.getByRole('button', { name: 'Worktree. Remove' })
  await expect(chip).toHaveCount(0)
  await box.fill('/worktree')
  await expect(inbox.getByRole('option', { name: /^\/worktree/ })).toBeVisible()
  await box.press('Enter')
  await expect(box).toHaveValue('')
  await expect(chip).toBeVisible()
  await chip.click()
  await expect(chip).toHaveCount(0)
})

test('New System Here draws a planned system on a new sheet, ready to send', async () => {
  let planned: { kind?: string } | undefined
  page.on('request', request => {
    if (request.url().includes('/api/sheets/sheet_new/planned') && request.method() === 'POST') {
      planned = request.postDataJSON() as { kind?: string }
    }
  })
  await page.locator('.react-flow__pane').click({ button: 'right', position: { x: 900, y: 600 } })
  await page.getByRole('menuitem', { name: 'New System Here…' }).click()
  await expect.poll(() => planned?.kind).toBe('system')
})

test('wheel zoom continues over revealed file content through 100x', async () => {
  const node = await revealFileNode('file_canvas')
  await node.click({ position: { x: 12, y: 12 }, force: true })
  await expect(node).toHaveClass(/selected/)
  const box = await node.boundingBox()
  expect(box).not.toBeNull()
  if (!box) return

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < 50; i += 1) {
    await page.mouse.wheel(0, -100)
  }

  await expect.poll(canvasZoom, { timeout: 15_000 }).toBeGreaterThan(99.99)
  await expect(node).toBeVisible()
  await expectResizeChrome('file_canvas')

  // Selection mode is an interaction policy only. Toggling it must not
  // rebuild semantic-zoom visibility or permanently remove the current frame.
  const nodeCount = await page.locator('.react-flow__node').count()
  const beforeToggle = await node.boundingBox()
  for (let cycle = 0; cycle < 3; cycle += 1) {
    await page.getByRole('button', { name: 'Lasso Select' }).click()
    await expect(page.getByRole('button', { name: 'Lasso Select', pressed: true })).toBeVisible()
    await page.getByRole('button', { name: 'Lasso Select' }).click()
    await expect(page.getByRole('button', { name: 'Lasso Select', pressed: false })).toBeVisible()
  }
  await expect(page.locator('.react-flow__node')).toHaveCount(nodeCount)
  await expect(node).toBeVisible()
  await expect(node).toHaveCSS('pointer-events', 'all')
  const afterToggle = await node.boundingBox()
  expect(afterToggle?.x).toBeCloseTo(beforeToggle!.x, 1)
  expect(afterToggle?.y).toBeCloseTo(beforeToggle!.y, 1)
  expect(afterToggle?.width).toBeCloseTo(beforeToggle!.width, 1)
  expect(afterToggle?.height).toBeCloseTo(beforeToggle!.height, 1)
  await expectResizeChrome('file_canvas')
})

test('setup maps a codebase with an agent Ambio runs and follows it live', async () => {
  // Last in this file: it replaces the delivery handlers for the rest of the app's life.
  await app.evaluate(({ ipcMain }) => {
    const state = globalThis as unknown as { delivered: Array<{ workspaceId: string; messageId: string; hostId: string }> }
    state.delivered = []
    ipcMain.removeHandler('agent:delivery-hosts')
    ipcMain.handle('agent:delivery-hosts', () => [
      { id: 'claude-code', label: 'Claude Code CLI', route: 'run', available: true, detail: '' },
      { id: 'cursor-cli', label: 'Cursor CLI', route: 'run', available: true, detail: '' },
      { id: 'antigravity-cli', label: 'Antigravity CLI', route: 'run', available: true, detail: '' },
    ])
    ipcMain.removeHandler('agent:models')
    // Claude Code's levels, as agentModels.ts lists them (no default of its own).
    const effort = ['low', 'medium', 'high', 'xhigh', 'max'].map(id => ({ id, label: id === 'xhigh' ? 'Extra high' : id[0].toUpperCase() + id.slice(1) }))
    ipcMain.handle('agent:models', () => [{ id: 'fable', label: 'Fable (latest)', thinkingLevels: effort }, { id: 'opus', label: 'Opus (latest)', thinkingLevels: effort }])
    ipcMain.removeHandler('agent:deliver')
    ipcMain.handle('agent:deliver', (_event, request) => { state.delivered.push(request); return { detail: 'Agent launched.' } })
    ipcMain.removeHandler('agent:delivery-runs')
    const root = 'C:\\work\\demo'
    // Real times: the turn card says when a run has gone quiet for a minute.
    const started = Date.now()
    ipcMain.handle('agent:delivery-runs', () => state.delivered.map(request => ({ key: 'mapping-run', workspaceId: request.workspaceId, messageId: request.messageId, revision: 'initial', hostId: request.hostId, rootPath: root, state: 'running', detail: 'Agent launched.', logPath: '', startedAt: started })))
    ipcMain.removeHandler('agent:delivery-events')
    // Events arrive while the run goes on, the way the runner keeps them: an
    // item with an id (a tool call, the text being written) is updated in
    // place, so a later read can change a row that was already read.
    const log = [
      [0, { at: started + 5, id: 'claude:a', kind: 'tool', text: 'Ambio · get_architecture · overview', status: 'inProgress' }],
      [0, { at: started + 6, id: 'live:1', kind: 'text', text: 'I will look at the', live: true }],
      [1200, { at: started + 7, id: 'claude:a', kind: 'tool', text: 'Ambio · get_architecture · overview', status: 'completed' }],
      [1200, { at: started + 8, id: 'live:1', kind: 'text', text: 'I will look at the architecture first, then read the entry point.' }],
      [1200, { at: started + 9, id: 'claude:b', kind: 'tool', text: `Read · ${root}\\src\\app.ts`, status: 'inProgress' }],
      [2500, { at: started + 10, id: 'claude:b', kind: 'tool', text: `Read · ${root}\\src\\app.ts`, status: 'completed' }],
      [2500, { at: started + 11, id: 'claude:c', kind: 'tool', text: 'Subagent · Grep · TODO', status: 'completed' }],
      [2500, { at: started + 12, id: 'claude:d', kind: 'tool', text: 'Bash · npm test', status: 'failed', exitCode: 1, output: 'one test failed' }],
    ] as const
    ipcMain.handle('agent:delivery-events', (_event, _workspace, _key, after: number) => {
      const events: Array<{ id?: string }> = []
      for (const [delay, event] of log) {
        if (Date.now() - started < delay) continue
        const index = events.findIndex(item => item.id === event.id)
        if (index >= 0) events[index] = event; else events.push(event)
      }
      return events.slice(after)
    })
  })
  const mappingAttempt = { id: 'mapping-ui', workspaceId: 'demo', rootId: 'root_demo', state: 'mapping', proposalId: '', startedAt: Date.now(), endedAt: 0, systemCount: 0 }
  await page.route(/\/api\/mapping-attempts(?:\?|$)/, route => route.fulfill({ json: route.request().method() === 'POST' ? { attempt: mappingAttempt, token: 'fixture' } : [mappingAttempt] }))
  await page.route(/\/api\/mapping-attempts\/mapping-ui\?/, route => route.fulfill({ json: mappingAttempt }))
  // A historical proposal must never complete this new mapping attempt.
  await page.route(/\/api\/architecture-proposals\?/, route => route.fulfill({ json: [{ id: 'unrelated-proposal' }] }))
  const setupUrl = new URL(page.url())
  setupUrl.searchParams.set('connect', '1')
  setupUrl.searchParams.delete('blank')
  await page.goto(setupUrl.toString())
  await expect(page.getByRole('heading', { name: 'Set up an agent' })).toBeVisible()
  const agents = page.getByRole('group', { name: 'Agents', exact: true })
  const agentCard = (name: string) => page.getByRole('region', { name, exact: true })
  // Antigravity is handed Ambio with its run, so nothing is added first.
  await agents.getByRole('button', { name: /^Antigravity/ }).click()
  await expect(agentCard('Antigravity').getByText('Add Ambio to Antigravity', { exact: true })).toBeHidden()
  // Cursor's CLI only reaches Ambio through Cursor's own settings: that is its
  // first step, and mapping waits for it.
  await agents.getByRole('button', { name: /^Cursor/ }).click()
  await expect(agentCard('Cursor').getByRole('button', { name: 'Add Ambio to Cursor' })).toBeVisible()
  await expect(agentCard('Cursor').getByRole('button', { name: 'Map with Cursor' })).toHaveCount(0)
  await page.screenshot({ path: 'test-results/setup-cursor-required.png' })
  // Ambio chat is offered even before a model service exists, and leads to setting one up.
  await agents.getByRole('button', { name: /^Ambio chat/ }).click()
  await expect(agentCard('Ambio chat').getByRole('button', { name: 'Sign in with ChatGPT' })).toBeVisible()
  await agents.getByRole('button', { name: /^Claude Code/ }).click()
  const claude = agentCard('Claude Code')
  await expect(claude).toContainText('It sends the code it reads to Anthropic.')
  await expect(claude).toContainText('It runs with full access while mapping.')
  // Mapping from the person's own terminal is there too, with what to run and send.
  await claude.getByText('Map from my own terminal instead', { exact: true }).click()
  await expect(claude.getByText('Ask it to map the project', { exact: true })).toBeVisible()
  await claude.getByText('Map from my own terminal instead', { exact: true }).click()
  const mapWithClaude = claude.getByRole('button', { name: 'Map with Claude Code' })
  await page.screenshot({ path: 'test-results/setup-choose-agent.png' })
  // The model and its thinking level are chosen right beside the button that
  // starts the run, in the same control as the message box's (without its Client row).
  const picker = claude.getByRole('button', { name: /^Model and thinking:/ })
  await expect(picker).toHaveAccessibleName('Model and thinking: Default model')
  await picker.click()
  const pickerPanel = claude.getByRole('dialog', { name: 'Model and thinking' })
  await pickerPanel.getByRole('button', { name: /^Model: / }).click()
  await claude.getByRole('menu', { name: 'Model' }).getByRole('menuitemradio', { name: 'Opus (latest)', exact: true }).click()
  await pickerPanel.locator('.ambio-agent-setup__back').click()
  // Claude Code keeps its own thinking level until one is chosen.
  await expect(pickerPanel.getByRole('menuitemradio', { name: 'Thinking: Default' })).toHaveAttribute('aria-checked', 'true')
  await pickerPanel.getByRole('menuitemradio', { name: 'Thinking: High' }).click()
  await expect(pickerPanel.getByRole('menuitemradio', { name: 'Thinking: High' })).toHaveAttribute('aria-checked', 'true')
  await page.screenshot({ path: 'test-results/setup-model-thinking.png' })
  await picker.click()
  await expect(picker).toHaveAccessibleName('Model and thinking: Opus (latest), High thinking')
  await mapWithClaude.click()
  const activity = page.getByRole('region', { name: 'Mapping activity' })
  // The run is the agent's turn card, as in the conversation.
  const card = activity.locator('.ambio-turn')
  await expect(card).toHaveAttribute('aria-label', /^Claude Code CLI working/)
  const steps = activity.locator('.ambio-turn__tool')
  await expect(steps.filter({ hasText: 'Get architecture' })).toHaveCount(1)
  // A later event shows up without leaving the step, with the project's own path.
  const read = steps.filter({ has: page.locator('.ambio-turn__tool-name', { hasText: /^app\.ts$/ }) })
  await expect(read).toHaveCount(1, { timeout: 10_000 })
  await expect(read.locator('.ambio-turn__target')).toHaveText('src')
  // Rows already shown are updated in place: the text being written becomes
  // the whole message, and a tool call shows how it went.
  await expect(activity.locator('li[data-kind="text"]').filter({ hasText: 'I will look at the architecture first' })).toHaveCount(1)
  await expect(activity.locator('li[data-live="true"]')).toHaveCount(0)
  await expect(steps.filter({ hasText: 'Get architecture' }).locator('.ambio-turn__state')).toHaveCount(0)
  // Each step says what kind of work it was, a subagent's work is marked, and a failure is said.
  const tests = steps.filter({ hasText: 'npm test' })
  await expect(tests.locator('.ambio-turn__verb')).toHaveText('Run')
  await expect(tests.locator('.ambio-turn__state[data-failed]')).toHaveText('failed, exit 1')
  const grep = steps.filter({ hasText: 'TODO' })
  await expect(grep.locator('.ambio-turn__verb')).toHaveText('Search')
  await expect(grep.locator('.ambio-turn__subagent')).toHaveText('Subagent')
  await expect(activity).not.toContainText('C:\\work\\demo')
  await expect(card).not.toContainText('Nothing new for')
  await expect(page.getByRole('heading', { name: 'Project mapping with Claude Code CLI' })).toBeVisible()
  const delivered = await app.evaluate(() => (globalThis as unknown as { delivered: Array<{ hostId: string; model?: string; thinking?: string }> }).delivered)
  expect(delivered.map(request => [request.hostId, request.model, request.thinking])).toEqual([['claude-code', 'opus', 'high']])
  await page.screenshot({ path: 'test-results/setup-map-with-agent.png' })
  mappingAttempt.state = 'submitted'
  mappingAttempt.proposalId = 'mapping-ui'
  mappingAttempt.systemCount = 7
  await expect(activity).toContainText('Map submitted. Closing the agent session.')
  await expect(activity).toContainText('7 systems')
  await expect(page.getByRole('button', { name: 'Review architecture' })).toHaveCount(0)
  mappingAttempt.endedAt = Date.now()
  await expect(page.getByRole('heading', { name: 'Your architecture is ready' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Review architecture' })).toBeVisible()
  // The handoff is a stamped blueprint that says what the run produced and
  // leaves the systems to Review.
  const blueprint = page.getByRole('img', { name: /^Architecture map of .+ ready for review\. 7 systems proposed\.$/ })
  await expect(blueprint).toContainText('7 systems proposed')
  await expect(blueprint).toContainText('Claude Code CLI')
  await expect(page.locator('.ambio-connect__stage')).not.toContainText('Mapped Responsibility')
  await page.screenshot({ path: 'test-results/setup-mapping-settled.png' })
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Project mapping is complete' })).toBeVisible()
  await expect(activity).toContainText('Mapping session finished')
  await page.getByRole('button', { name: 'Review the map', exact: true }).click()
  const mappedProposal = {
    id: 'mapping-ui', workspaceId: 'demo', currentRevision: 1,
    round: { rationale: 'This exact mapping attempt.', systems: [{ systemKey: 'mapping', name: 'Mapped Responsibility', description: 'Owns the canvas.', parentRefType: 'scope', parentRefId: null, depth: 0, decision: 'pending', fileCount: 1, affectedFileCount: 1 }], memberships: [{ id: 'mapped-file', fileId: 'file_canvas', rootId: 'root_demo', filePath: 'src/renderer/canvas/AmbioCanvas.tsx', targetSystemKey: 'mapping', disposition: 'assign' }], layouts: [] },
  }
  await page.route(/\/api\/architecture-proposals\/mapping-ui\?/, route => route.fulfill({ json: mappedProposal }))
  await page.getByRole('button', { name: 'Review architecture' }).click()
  // Reopen Review to prove that its pin survives a renderer restart even
  // when another proposal is now first in the workspace list.
  setupUrl.searchParams.delete('connect')
  setupUrl.searchParams.set('review', '1')
  await page.goto(setupUrl.toString())
  await expect(page.getByRole('heading', { name: 'Review the architecture your agent found' })).toBeVisible()
  await expect(page.locator('.ambio-review__panel')).toContainText('Mapped Responsibility')
  await expect(page.locator('.ambio-review__panel')).toContainText('This exact mapping attempt.')
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('ambio:setup-mapping:')) localStorage.removeItem(key) })
})

test('a map drafted by an agent outside Ambio is offered for review as it arrives', async () => {
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('ambio:setup-mapping:')) localStorage.removeItem(key) })
  const proposal = (id: string, decision: string) => ({ id, workspaceId: 'demo', currentRevision: 1, createdBy: 'agent', round: { systems: [{ systemKey: id, name: `System ${id}`, decision }], memberships: [], layouts: [] } })
  let proposals = [proposal('earlier', 'approved')]
  let listed = 0
  await page.route(/\/api\/architecture-proposals\?/, route => { listed++; return route.fulfill({ json: proposals }) })
  const setupUrl = new URL(page.url())
  setupUrl.searchParams.set('connect', '1')
  for (const name of ['blank', 'review']) setupUrl.searchParams.delete(name)
  await page.goto(setupUrl.toString())
  await expect(page.getByRole('heading', { name: 'Set up an agent' })).toBeVisible()
  await expect.poll(() => listed).toBeGreaterThan(1)
  await expect(page.getByText('A map of this project is waiting for your review.')).toHaveCount(0)
  proposals = [proposal('from-terminal', 'pending'), ...proposals]
  await expect(page.getByRole('heading', { name: 'Your architecture is ready' })).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('img', { name: /1 system proposed/ })).toContainText('Drafted by your agent')
  // Going back keeps it on offer without taking the screen again.
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Set up an agent' })).toBeVisible()
  await expect(page.getByText('A map of this project is waiting for your review.')).toBeVisible()
  await page.route(/\/api\/architecture-proposals\/from-terminal\?/, route => route.fulfill({ json: proposals[0] }))
  await page.getByRole('button', { name: 'Review it', exact: true }).click()
  // `connect` holds this screen in the fixture, so Review opens on a reload.
  setupUrl.searchParams.delete('connect')
  setupUrl.searchParams.set('review', '1')
  await page.goto(setupUrl.toString())
  await expect(page.locator('.ambio-review__panel')).toContainText('System from-terminal')
})

test('an agent reply reads as formatted Markdown, with project files as chips', async () => {
  const { root, file } = await page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    return { root: state.currentProject.rootPath as string, file: state.files[0].relPath.replace(/\\/g, '/') as string }
  })
  const href = `file:///${root.replace(/\\/g, '/')}/${file}#L5-L9`
  // What agents wrote: a "\b" decoded into a backspace, a one-backtick fence,
  // file links, an inline project path, emphasis, a rule and a table.
  const body = [
    '## Analysis', '', `It re-exports \u0008uild_query. *Only* the **facade** changes.`, '',
    '`python', 'from .query_builder import build_query', '`', '',
    `- Consumer: [${file}](${href})`, `- Also see \`${file}\``, `- Written plainly: ${file}.`, '', '---', '',
    '| Symbol | Breaks |', '| --- | --- |', '| build_query | executor |', '',
    `**The \`${file}\` entry point**`,
  ].join('\n')
  const reply = { id: 'md-1', workspaceId: 'demo', sheetId: null, note: 'What depends on this?', selection: '[]', changeSummary: '', sheetContext: '', buildSpec: '',
    status: 'answered', threadId: 'md-1', createdAt: 50, deliveredTo: null, answerAnnotationId: null, reply: { agent: 'antigravity', body, createdAt: 51 } }
  await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({ json: { nextCursor: '', availableCount: 1, messages: [reply] } }))
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const prose = page.getByRole('complementary', { name: 'Agent inbox' }).locator('.ambio-inbox__reply .ambio-inbox__prose')
  await expect(prose.locator('h4')).toHaveText('Analysis')
  await expect(prose).toContainText('It re-exports build_query.')
  await expect(prose).not.toContainText('\u0008')
  await expect(prose.locator('em')).toHaveText('Only')
  await expect(prose.locator('strong').first()).toHaveText('facade')
  await expect(prose.locator('.ambio-inbox__code')).toContainText('from .query_builder import build_query')
  await expect(prose.locator('.ambio-inbox__code')).toContainText('python')
  await expect(prose.locator('.ambio-inbox__file-link')).toHaveText([`${file}:5–9`, file, file, file])
  // The index updating under a reply (an agent saving files) keeps its chips
  // as they are: the same elements, in the same place, never plain code for a moment.
  // Measured from the reply's own corner, so the panel settling into place is not mistaken for text moving.
  const placed = () => prose.locator('.ambio-inbox__file-link').evaluateAll(els => els.map(el => {
    const box = el.getBoundingClientRect(), frame = el.closest('.ambio-inbox__prose')!.getBoundingClientRect()
    return [Math.round(box.x - frame.x), Math.round(box.y - frame.y), Math.round(box.width)]
  }))
  const where = await placed()
  await prose.locator('.ambio-inbox__file-link').evaluateAll(els => els.forEach(el => { (el as any).__kept = true }))
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => { const store = (window as any).__ambioGraphStore; store.setState({ files: store.getState().files.map((file: object) => ({ ...file })) }) })
    await page.waitForTimeout(60)
  }
  expect(await prose.locator('.ambio-inbox__file-link').evaluateAll(els => els.map(el => !!(el as any).__kept))).toEqual([true, true, true, true])
  expect(await placed()).toEqual(where)
  // Inline code and a chip take the same room, so one becoming the other moves nothing.
  expect(await prose.evaluate(el => {
    const sample = document.createElement('code'); sample.textContent = 'x'
    el.querySelector('p')!.appendChild(sample)
    const link = el.querySelector('p .ambio-inbox__file-link, li .ambio-inbox__file-link')!
    const [code, chip] = [getComputedStyle(sample), getComputedStyle(link)]
    const box = (style: CSSStyleDeclaration) => ['paddingLeft', 'paddingRight', 'paddingTop', 'paddingBottom', 'borderLeftWidth', 'borderRightWidth', 'borderTopWidth', 'borderBottomWidth'].map(side => style[side as any])
    const same = JSON.stringify(box(code)) === JSON.stringify(box(chip))
    sample.remove()
    return same
  })).toBe(true)
  // A chip inside a bold phrase keeps the phrase's type and weight, so the title reads as one.
  const titled = prose.locator('strong').last()
  expect(await titled.locator('.ambio-inbox__file-link').evaluate(el => {
    const own = getComputedStyle(el), parent = getComputedStyle(el.closest('strong')!)
    return [own.fontFamily === parent.fontFamily, own.fontWeight === parent.fontWeight, own.fontSize === parent.fontSize]
  })).toEqual([true, true, true])
  await expect(prose).not.toContainText('file:///')
  await expect(prose.locator('hr')).toHaveCount(1)
  await expect(prose.locator('table td')).toHaveText(['build_query', 'executor'])
  await page.screenshot({ path: 'test-results/agent-markdown.png' })
  // A chip with a line opens the file's source there.
  await page.route(/\/api\/files\/[^/]+\/source\?/, route => route.fulfill({ json: { relPath: file, language: 'plaintext', content: Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') } }))
  await prose.locator('.ambio-inbox__file-link').first().click()
  const source = page.getByRole('region', { name: `${file} in ${file}` })
  await expect(source.locator('.source-preview-line-highlighted')).toHaveCount(5)
  await expect(source.locator('.source-preview-line-highlighted').first()).toContainText('line 5')
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(source).toHaveCount(0)
  await page.unroute(/\/api\/files\/[^/]+\/source\?/)
  // A chip without one selects its file and brings the map to it.
  const viewport = page.locator('.react-flow__viewport')
  const before = await viewport.getAttribute('style')
  await prose.locator('.ambio-inbox__file-link').nth(1).click()
  await expect.poll(() => page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    return state.selectedNodeId === state.files[0].id
  })).toBe(true)
  await expect.poll(() => viewport.getAttribute('style'), { timeout: 5_000 }).not.toBe(before)
  // It lands in the middle of the map you can see, not under the open panel.
  await expect.poll(() => page.evaluate(() => {
    const id = (window as any).__ambioGraphStore.getState().files[0].id
    const card = document.querySelector(`.react-flow__node[data-id="${id}"]`)!.getBoundingClientRect()
    const map = document.querySelector('.react-flow')!.getBoundingClientRect()
    const panel = document.querySelector('.ambio-inbox')!.getBoundingClientRect()
    return Math.abs(map.right - panel.left) < 2 && Math.abs((card.left + card.right) / 2 - (map.left + map.right) / 2) < 8
  }), { timeout: 5_000 }).toBe(true)
  await page.unroute(/\/api\/canvas\/history\?/)
})

test('clicking a document file chip in an agent reply opens it in Documents', async () => {
  await page.evaluate(() => {
    const store = (window as any).__ambioGraphStore
    const state = store.getState()
    const root = String(state.currentProject.rootPath).replace(/\\/g, '/')
    store.setState({
      files: [
        ...state.files,
        {
          id: 'file_infra_readme',
          rootId: 'root_demo',
          path: `${root}/infra/README.md`,
          relPath: 'infra/README.md',
          language: 'markdown',
          systemId: null,
          lineCount: 3,
        },
      ],
    })
  })
  const reply = {
    id: 'doc-1', workspaceId: 'demo', sheetId: null, note: 'Where is infra documented?', selection: '[]', changeSummary: '', sheetContext: '', buildSpec: '',
    status: 'answered', threadId: 'doc-1', createdAt: 60, deliveredTo: null, answerAnnotationId: null,
    reply: { agent: 'antigravity', body: 'See `infra/README.md` for deployment notes.', createdAt: 61 },
  }
  await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({ json: { nextCursor: '', availableCount: 1, messages: [reply] } }))
  await page.route(/\/api\/files\/file_infra_readme\/source\?/, route => route.fulfill({
    json: { relPath: 'infra/README.md', language: 'markdown', content: '# Infrastructure\n\nDeploy from this folder.' },
  }))
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const prose = page.getByRole('complementary', { name: 'Agent inbox' }).locator('.ambio-inbox__reply .ambio-inbox__prose')
  const chip = prose.locator('.ambio-inbox__file-link', { hasText: 'infra/README.md' })
  await expect(chip).toHaveAttribute('title', 'Open infra/README.md')
  await chip.click()

  const documents = page.getByRole('region', { name: 'Documents' })
  await expect(documents).toBeVisible()
  await expect(documents.getByText('infra/README.md')).toBeVisible()
  await expect(documents.getByRole('heading', { name: 'Infrastructure' })).toBeVisible()
  await expect(documents.getByText('Deploy from this folder.')).toBeVisible()
  await documents.getByRole('button', { name: 'Close' }).click()
  await page.unroute(/\/api\/files\/file_infra_readme\/source\?/)
  await page.unroute(/\/api\/canvas\/history\?/)
})

test('a README in Documents shows its images and HTML, and its links open documents, code and anchors', async () => {
  const root = await page.evaluate(() => {
    const store = (window as any).__ambioGraphStore
    const state = store.getState()
    const root = String(state.currentProject.rootPath).replace(/\\/g, '/')
    const file = (id: string, relPath: string, language: string) => ({ id, rootId: 'root_demo', path: `${root}/${relPath}`, relPath, language, systemId: null, lineCount: 40 })
    store.setState({
      files: [
        ...state.files,
        file('file_readme_links', 'README.md', 'markdown'),
        file('file_guide_links', 'docs/GUIDE.md', 'markdown'),
        file('file_app_links', 'src/app.ts', 'typescript'),
      ],
    })
    return root
  })
  // A 1x1 PNG the README shows from the project, as a repository would.
  mkdirSync(join(root, 'docs'), { recursive: true })
  const image = join(root, 'docs', 'readme-diagram.png')
  writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  const readme = [
    '# Recast',
    '',
    '<p align="center"><img src="docs/readme-diagram.png" alt="System architecture" width="40"></p>',
    '',
    '[![build](https://img.example/badge.svg)](https://ci.example)',
    '',
    'Read [the guide](docs/GUIDE.md#setup), open [the app](src/app.ts#L3-L5) or jump to [usage](#usage).',
    '',
    '<details><summary>More</summary>',
    '',
    '- [x] nested',
    '  - list',
    '',
    '</details>',
    '',
    '> [!NOTE]',
    '> Notes are callouts.',
    '',
    'Ship it :rocket:',
    '',
    '```mermaid',
    'flowchart LR',
    '  Upload --> Recast',
    '```',
    '',
    ...Array.from({ length: 40 }, (_, index) => `Filler paragraph ${index}.\n`),
    '## Usage',
    '',
    'Run it.',
    '<script>window.__readmeRan = true</script>',
  ].join('\n')
  await page.route(/\/api\/files\/file_readme_links\/source\?/, route => route.fulfill({ json: { relPath: 'README.md', language: 'markdown', content: readme } }))
  await page.route(/\/api\/files\/file_guide_links\/source\?/, route => route.fulfill({ json: { relPath: 'docs/GUIDE.md', language: 'markdown', content: '# Guide\n\n## Setup\n\nSet it up.' } }))
  try {
    await page.evaluate(() => (window as any).__ambioGraphStore.getState().openDocument('file_readme_links'))
    const documents = page.getByRole('region', { name: 'Documents' })
    await expect(documents.getByRole('heading', { name: 'Recast' })).toBeVisible()

    // The repository's image is drawn; the web badge is its words, inside its link.
    const diagram = documents.getByRole('img', { name: 'System architecture' })
    await expect(diagram).toBeVisible()
    await expect(diagram).toHaveAttribute('src', /^data:image\/png;base64,/)
    await expect(documents.locator('a[href="https://ci.example"]')).toHaveText('build')
    await expect(documents.locator('.ambio-md__alert[data-alert="note"]')).toContainText('Notes are callouts.')
    await expect(documents.getByText('Ship it 🚀')).toBeVisible()
    // A Mermaid diagram is drawn as a picture, not left as its source.
    await expect(documents.getByRole('img', { name: 'Diagram' })).toHaveAttribute('src', /^data:image\/svg\+xml/, { timeout: 15000 })
    await expect(documents.getByText('Upload --> Recast')).toHaveCount(0)
    await documents.getByText('More', { exact: true }).click()
    await expect(documents.getByRole('checkbox')).toBeChecked()
    expect(await page.evaluate(() => (window as any).__readmeRan)).toBeUndefined()

    // An anchor scrolls the reader to its heading.
    await documents.getByRole('link', { name: 'usage' }).click()
    await expect(documents.getByRole('heading', { name: 'Usage' })).toBeInViewport()

    // A source file opens in the code view at GitHub's lines.
    await documents.getByRole('link', { name: 'the app' }).click()
    await expect.poll(() => page.evaluate(() => {
      const state = (window as any).__ambioSourcePreviewStore.getState()
      const tab = state.tabs.find((entry: any) => entry.id === state.recent[state.recent.length - 1])
      return state.visible && tab?.kind === 'file' ? [tab.request.fileId, tab.request.lineStart, tab.request.lineEnd] : null
    })).toEqual(['file_app_links', 3, 5])
    await page.evaluate(() => (window as any).__ambioSourcePreviewStore.getState().hide())

    // Another document opens in the reader.
    await documents.getByRole('link', { name: 'the guide' }).click()
    await expect(documents.getByText('docs/GUIDE.md')).toBeVisible()
    await expect(documents.getByRole('heading', { name: 'Setup' })).toBeVisible()
    await documents.getByRole('button', { name: 'Close' }).click()
  } finally {
    rmSync(image, { force: true })
    await page.unroute(/\/api\/files\/file_readme_links\/source\?/)
    await page.unroute(/\/api\/files\/file_guide_links\/source\?/)
  }
})


async function seedSensorInvestigation() {
  await page.evaluate(() => {
    const store = (window as any).__ambioGraphStore.getState()
    const at = Date.now() - 20_000
    store.applyCaseEvent('investigation:started', {id:'case_sensor', name:'Helios sensor reconnect causes duplicate updates', origin:'agent'}, at)
    for (let n=1; n<=8; n++) {
      const hypothesis = {id:`H${n}`, text:`An interrupted reconnect during asynchronous permission checks can attach sensor listeners after cleanup. Experiment ${n} distinguishes leftover subscriptions from duplicate sockets and delayed callbacks.`, status:'open', createdAt:at+n, anchors:[{fileId:'file_canvas',relPath:'src/renderer/canvas/AmbioCanvas.tsx',symbol:'startMotion'}]}
      store.applyCaseEvent('investigation:hypothesis', {hypothesis}, at+n)
      store.applyCaseEvent('investigation:run', {run:{id:`r${n}`, n, command:`node offline-sensor-repro.cjs --experiment ${n}`,exitCode:n===2?2:0,timedOut:false,durationMs:1300,headline:'Offline experiment completed',hypothesisId:`H${n}`,findings:n===1 ? Array.from({length:6},(_,i)=>({kind:'repeat',severity:'medium',text:`Observation ${i+1}: an old callback remains attached`,anchor:{fileId:'file_canvas'}})) : [],watched:n===3 ? [{anchor:{fileId:'file_canvas',symbol:'startMotion'},calls:2,errors:0,returns:'subscription',samples:[{call:1,args:'enabled=true',returned:'listener 1',mutated:['activeListeners']}]}] : [], calls:[],outputTail:`CONTROL: 1 listener, 1 packet\nINTERRUPTED: 2 listeners, 2 packets\n${'offline trace output\n'.repeat(18)}`}},at+n+10)
      store.applyCaseEvent('investigation:note', {text:`Experiment ${n} compared the same samples under two startup schedules. ${'Both schedules use one connected socket. '.repeat(5)}`}, at+n+11)
    }
  })
}

test('investigation steps swipe forward on arrival and pause while browsing', async () => {
  await page.clock.install()
  await page.mouse.move(100,500)
  await page.evaluate(()=>{
    const store=(window as any).__ambioGraphStore.getState()
    store.applyCaseEvent('investigation:started',{id:'follow_case',name:'Sensor startup race',origin:'agent'})
    store.applyCaseEvent('investigation:hypothesis',{hypothesis:{id:'H1',text:'Startup outlives cleanup.',status:'open',createdAt:Date.now()}})
  })
  const card=page.getByRole('complementary',{name:'Investigation: Sensor startup race'})
  const slide=card.locator('.ambio-case__step')
  await expect(slide).toContainText('A possible cause')
  await expect(card.getByRole('button',{name:'Pause following'})).toHaveAttribute('aria-pressed','true')
  // Hover, focus and ordinary content presses must not turn following off.
  await slide.hover(); await slide.focus(); await slide.click()
  await expect(card.getByRole('button',{name:'Pause following'})).toHaveAttribute('aria-pressed','true')
  await page.evaluate(()=> (window as any).__ambioGraphStore.getState().applyCaseEvent('investigation:run_started',{command:'node sensor-race.cjs',hypothesisId:'H1',watches:[]}))
  await expect(card.locator('.ambio-case__step-index')).toHaveAttribute('aria-label','Investigation step 1 of 2, show all steps')
  await expect(card.getByRole('button',{name:'Latest step →'})).toBeVisible()
  await page.clock.fastForward(4000)
  await expect(slide).toContainText('Testing the code')
  await expect(slide).toHaveCSS('animation-name','ambioStepForward')
  await page.evaluate(()=> (window as any).__ambioGraphStore.getState().applyCaseEvent('investigation:run',{run:{id:'r1',n:1,command:'node sensor-race.cjs',exitCode:0,durationMs:1300,headline:'The interrupted schedule leaves two listeners.',findings:[],watched:[],calls:[],outputTail:'control=1 race=2'}}))
  await expect(slide).toContainText('The experiment finished')
  await card.getByRole('button',{name:'Previous investigation step'}).click()
  await page.mouse.move(100,500)
  await expect(slide).toContainText('A possible cause')
  await expect(card.getByRole('button',{name:'Resume following'})).toBeVisible()
  await page.evaluate(()=>{
    const store=(window as any).__ambioGraphStore.getState()
    store.applyCaseEvent('investigation:note',{text:'The socket is shared by both listeners.'})
    store.applyCaseEvent('investigation:verdict',{hypothesis:{id:'H1',text:'Startup outlives cleanup.',status:'confirmed',verdict:'Only interrupted startup duplicates the listener.',createdAt:1}})
    store.applyCaseEvent('investigation:conclusion',{conclusion:{rootCause:'Late startup attaches a listener after cleanup.',fix:'Cancel pending startup before attaching listeners.',at:Date.now()}})
  })
  await page.clock.fastForward(30000)
  await expect(slide).toContainText('Startup outlives cleanup.')
  await expect(card.getByRole('button',{name:'Latest step →'})).toHaveText('+5')
  await card.getByRole('button',{name:'Resume following'}).click()
  // Resume must work while the pointer stays over the controls.
  await expect(slide).toContainText('The experiment finished')
  await slide.locator('.ambio-case__run > summary').click()
  await slide.focus()
  await expect(card.getByRole('button',{name:'Pause following'})).toHaveAttribute('aria-pressed','true')
  await page.clock.fastForward(4000)
  await expect(slide).toContainText('A new observation')
  await page.clock.fastForward(4000)
  await expect(slide).toContainText('The hypothesis is supported')
  await page.clock.fastForward(4000)
  await expect(slide).toContainText('What’s causing it')
  await page.screenshot({animations:'disabled',path:'test-results/investigation-carousel-finding.png'})
  await page.clock.fastForward(4000)
  await expect(slide.getByRole('heading',{name:'Suggested fix'})).toBeVisible()
  // Repeated pause/resume at the live edge still follows the next arrival.
  await card.getByRole('button',{name:'Pause following'}).click()
  await card.getByRole('button',{name:'Resume following'}).click()
  await page.evaluate(()=> (window as any).__ambioGraphStore.getState().applyCaseEvent('investigation:note',{text:'A follow-up check has arrived.'}))
  await slide.hover(); await slide.click()
  await page.clock.fastForward(4000)
  await expect(slide).toContainText('A follow-up check has arrived.')
  await card.getByRole('button',{name:'Previous investigation step'}).click()
  await expect(slide).toContainText('No fix verification recorded')
  await page.screenshot({animations:'disabled',path:'test-results/investigation-carousel-fix.png'})
})

test('a growing investigation carousel keeps evidence and navigation in one bounded reader', async () => {
  await seedSensorInvestigation()
  const card=page.getByRole('complementary', {name:'Investigation: Helios sensor reconnect causes duplicate updates'})
  const slide=card.locator('.ambio-case__step')
  await expect(card).toBeVisible()
  await expect(card.getByRole('textbox')).toHaveCount(0)
  await expect(card).toHaveCSS('transform','none')
  const initialBox=(await card.boundingBox())!
  const binsBox=(await page.locator('.ambio-canvas-bins-panel').boundingBox())!
  expect(initialBox.height).toBeGreaterThan(650)
  expect(binsBox.y-(initialBox.y+initialBox.height)).toBeGreaterThanOrEqual(10)
  expect(binsBox.y-(initialBox.y+initialBox.height)).toBeLessThanOrEqual(15)
  expect((await card.locator('.ambio-case__viewport').boundingBox())!.height).toBeGreaterThan(480)
  expect((await card.locator('.ambio-case__header').boundingBox())!.height).toBeLessThan(110)
  expect((await card.locator('.ambio-case__controls').boundingBox())!.height).toBeLessThan(90)
  await page.screenshot({animations:'disabled',path:'test-results/investigation-carousel-live.png'})
  await card.locator('.ambio-case__step-index').click()
  const list=card.getByRole('list',{name:'All investigation steps'})
  await expect(list.getByRole('button')).toHaveCount(24)
  await list.getByRole('button').first().click()
  await expect(slide.getByRole('button',{name:'Continue reading'})).toHaveCount(0)
  await expect(slide).toContainText('delayed callbacks.')
  await page.screenshot({animations:'disabled',path:'test-results/investigation-full-height-question.png'})
  await slide.locator('.ambio-case__anchor').first().click()
  await expect(page.locator('.react-flow__node[data-id="file_canvas"]')).toBeVisible()
  await page.waitForFunction(canvasViewportSettled)
  await card.getByRole('button',{name:'Next investigation step'}).click()
  await slide.locator('.ambio-case__run > summary').click()
  await expect(slide.locator('.ambio-case__finding')).toHaveCount(6)
  await slide.getByText('Program output',{exact:true}).click()
  await expect(slide.locator('pre')).toContainText('INTERRUPTED: 2 listeners, 2 packets')
  expect(await slide.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true)
  await slide.evaluate(el=>{el.scrollTop=130})
  const position=await slide.evaluate(el=>el.scrollTop)
  await page.evaluate(()=> (window as any).__ambioGraphStore.getState().applyCaseEvent('investigation:note',{text:'New evidence arrived while reading an earlier experiment.'}))
  await expect(slide).toHaveAttribute('aria-label',/Step 2 of 25/)
  expect(await slide.evaluate(el=>el.scrollTop)).toBe(position)
  await page.screenshot({animations:'disabled',path:'test-results/investigation-carousel-evidence.png'})
  await page.emulateMedia({reducedMotion:'reduce'})
  await card.getByRole('button',{name:'Latest step →'}).click()
  await expect(slide).toHaveCSS('animation-name','none')
  await expect(slide).toContainText('New evidence arrived')
  await page.evaluate(()=> (window as any).__ambioGraphStore.getState().applyCaseEvent('investigation:run_started',{command:'node offline-sensor-repro.cjs --late-start',hypothesisId:'H1',watches:[{fileId:'file_canvas',symbol:'startMotion'}]}))
  await card.getByRole('button',{name:'Latest step →'}).click()
  await expect(slide).toContainText('Running experiment')
  await page.setViewportSize({width:900,height:600})
  await card.getByRole('button',{name:'Reply in chat'}).click()
  await expect(page.getByRole('complementary',{name:'Agent inbox'})).toBeVisible()
  await expect(page.locator('.ambio-case-chip')).toBeVisible()
  await expect(card).toHaveCount(0)
  await page.locator('.ambio-case-chip').click()
  await expect(card).toBeVisible()
  const box=(await card.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x+box.width).toBeLessThanOrEqual(900)
  expect(box.y+box.height).toBeLessThanOrEqual(600)
  await expect(card.getByRole('button',{name:'Next investigation step'})).toBeVisible()
  await page.screenshot({animations:'disabled',path:'test-results/investigation-carousel-narrow.png'})
  await page.evaluate(()=> (window as any).__ambioGraphStore.getState().applyCaseEvent('investigation:stopped',{id:'case_sensor'}))
  const latest=card.getByRole('button',{name:'Latest step →'})
  if(await latest.count()) await latest.click()
  await expect(slide).toContainText('Ended without a conclusion')
  await page.emulateMedia({reducedMotion:'no-preference'})
})

test('investigation steering uses chat, preserves failed drafts and cannot spill into another case', async () => {
  const turn={id:'sensor_turn',workspaceId:'demo',sheetId:null,note:'Diagnose sensor reconnect',selection:'[]',changeSummary:'',sheetContext:'',buildSpec:'',status:'delivered',leaseExpiresAt:Date.now()+600_000,agent:'antigravity-cli',createdAt:5,deliveredTo:'client',answerAnnotationId:null,threadId:'sensor_turn'}
  await page.route(/\/api\/canvas\/history\?/,route=>route.fulfill({json:{nextCursor:'',availableCount:0,messages:[turn]}}))
  let fail=true
  const requests: Record<string,unknown>[]=[]
  await page.route(/\/api\/investigation\/message$/,async route=>{
    const request=route.request().postDataJSON();requests.push(request)
    if(fail){fail=false;await route.fulfill({status:503,body:'Could not queue feedback'});return}
    await route.fulfill({json:{message:{id:'feedback1',text:request.text,at:Date.now()}}})
  })
  await seedSensorInvestigation()
  const card=page.getByRole('complementary',{name:'Investigation: Helios sensor reconnect causes duplicate updates'})
  await card.getByRole('button',{name:'Reply in chat'}).click()
  const inbox=page.getByRole('complementary',{name:'Agent inbox'})
  const input=inbox.getByRole('textbox',{name:'Instruction for your agent'})
  await expect(input).toBeEnabled()
  await expect(inbox.getByLabel('Investigation reply target')).toContainText('Helios sensor reconnect')
  await input.fill('Check whether the first listener survives unmount.')
  await input.press('Enter')
  await expect(inbox).toContainText('Could not queue feedback')
  await expect(input).toHaveValue('Check whether the first listener survives unmount.')
  await inbox.getByRole('button',{name:'Send to investigation'}).click()
  await expect(input).toHaveValue('')
  expect(requests).toHaveLength(2)
  expect(requests[1]).toEqual({workspaceId:'demo',caseId:'case_sensor',text:'Check whether the first listener survives unmount.'})
  await expect(inbox.getByLabel('Investigation message')).toContainText('Queued for the agent’s next investigation step')
  await page.evaluate(()=> (window as any).__ambioGraphStore.getState().applyCaseEvent('investigation:message_delivered',{ids:['feedback1']}))
  await expect(inbox.getByLabel('Investigation message')).toContainText('Delivered to the investigating agent')
  await page.screenshot({animations:'disabled',path:'test-results/investigation-chat-feedback.png'})
  await input.fill('Keep this unsent draft.')
  await page.evaluate(()=>{
    const store=(window as any).__ambioGraphStore.getState()
    store.applyCaseEvent('investigation:conclusion',{conclusion:{rootCause:'A late permission result attaches the old listener after cleanup.',fix:'Cancel pending startup before registering a subscription.',at:Date.now()}})
    store.applyCaseEvent('investigation:stopped',{id:'saved_sensor'})
  })
  await expect(input).toBeDisabled()
  await expect(input).toHaveValue('Keep this unsent draft.')
  await card.getByRole('button',{name:'Latest step →'}).click()
  await expect(card.locator('.ambio-case__step')).toContainText('No fix verification recorded')
  await expect(card.getByRole('button',{name:'Watch the replay'})).toBeVisible()
  await page.screenshot({animations:'disabled',path:'test-results/investigation-closed.png'})
  await page.evaluate(()=> (window as any).__ambioGraphStore.getState().applyCaseEvent('investigation:started',{id:'replacement',name:'Another agent’s case',origin:'agent'}))
  await expect(input).toBeDisabled()
  await inbox.locator('form').evaluate(form=>(form as HTMLFormElement).requestSubmit())
  expect(requests).toHaveLength(2)
  await page.reload()
  await page.getByRole('button',{name:/^Message agent/}).click()
  await expect(inbox.getByLabel('Investigation reply target')).toContainText('Investigation ended or changed')
  await expect(input).toHaveValue('Keep this unsent draft.')
  await expect(input).toBeDisabled()
  await expect(inbox.getByRole('button',{name:'Send to investigation'})).toBeDisabled()
  expect(requests).toHaveLength(2)
  await inbox.getByRole('button',{name:'Return to conversation'}).click()
  // The ordinary conversation's open turn has no agent working on it, so the message box is free again.
  await expect(input).toBeEnabled()
})


test('saved investigation cards navigate and play the full eight-event recording', async () => {
  await page.clock.install()
  const name='Helios sensor reconnect causes duplicate updates'
  const hypothesis={id:'H1',text:'A startup promise resolves after cleanup and attaches an old sensor listener.',status:'confirmed',verdict:'The interrupted schedule leaves two listeners; the control leaves one.',createdAt:1,anchors:[{fileId:'file_canvas',symbol:'startMotion'}]}
  const rootCause='Late sensor startup attaches an orphaned listener. Reconnect adds another, so both send telemetry.'
  await page.route(/\/api\/investigation\/saved_sensor\?/,route=>route.fulfill({json:{id:'saved_sensor',name,createdAt:Date.now()-60_000,durationMs:5000,events:[
    {type:'agent:activity',offsetMs:0,payload:{message:'Preparing the offline reproduction',level:'info'}},
    {type:'investigation:hypothesis',offsetMs:100,payload:{caseId:'original-live-case',hypothesis:{...hypothesis,status:'open'}}},
    {type:'investigation:run_started',offsetMs:500,payload:{caseId:'original-live-case',command:'node sensor-race.cjs',hypothesisId:'H1',watches:[]}},
    {type:'investigation:run',offsetMs:1000,payload:{caseId:'original-live-case',run:{id:'saved_r1',n:1,command:'node sensor-race.cjs',exitCode:0,durationMs:1300,timedOut:false,findings:[],watched:[],calls:[],outputTail:'CONTROL listeners=1 packets=1\nRACE listeners=2 packets=2'}}},
    {type:'investigation:note',offsetMs:2000,payload:{caseId:'original-live-case',text:'The control has one listener; the interrupted schedule leaves two.'}},
    {type:'investigation:verdict',offsetMs:2500,payload:{caseId:'original-live-case',hypothesis}},
    {type:'investigation:conclusion',offsetMs:4000,payload:{caseId:'original-live-case',conclusion:{rootCause,fix:'Cancel pending startup.',at:4000}}},
    {type:'investigation:message_delivered',offsetMs:4500,payload:{caseId:'original-live-case',ids:[]}}
  ]}}))
  await seedSensorInvestigation()
  await page.evaluate(rootCause=>{
    const store=(window as any).__ambioGraphStore.getState()
    store.applyCaseEvent('investigation:conclusion',{conclusion:{rootCause,fix:'Cancel pending startup.',at:Date.now()}})
    store.applyCaseEvent('investigation:stopped',{id:'saved_sensor'})
  },rootCause)
  const card=page.getByRole('complementary',{name:`Investigation: ${name}`})
  const slide=card.locator('.ambio-case__step')
  await card.getByRole('button',{name:'Watch the replay'}).click()
  const cursor=()=>page.evaluate(()=>(window as any).__ambioGraphStore.getState().replay?.cursor)
  await expect(card.locator('.ambio-case__mode')).toHaveText('Replay')
  await expect(page.getByRole('slider',{name:'Investigation timeline'})).toHaveCount(0)
  await expect(slide).toContainText('A possible cause')
  await expect.poll(cursor).toBe(1)
  await expect(card.locator('.ambio-case__step-index')).toHaveAttribute('aria-label','Investigation step 1 of 7, show all steps')
  const dots=card.getByRole('group',{name:'Investigation pagination'})
  await expect(dots.getByRole('button')).toHaveCount(7)
  await expect(card.getByRole('button',{name:'Next investigation step'})).toBeEnabled()
  await card.locator('.ambio-case__step-index').click()
  const list=card.getByRole('list',{name:'All investigation steps'})
  await expect(list.getByRole('button')).toHaveCount(7)
  await expect(list).toContainText('Suggested fix')
  await page.screenshot({animations:'disabled',path:'test-results/investigation-saved-full-index.png'})
  await list.getByRole('button',{name:/The experiment finished/}).click()
  await expect.poll(cursor).toBe(3)
  await slide.locator('.ambio-case__run > summary').click()
  await slide.getByText('Program output',{exact:true}).click()
  await expect(slide.locator('.ambio-case__output pre')).toContainText('RACE listeners=2 packets=2')
  await dots.getByRole('button',{name:'Go to step 1: A possible cause'}).click()
  await expect.poll(cursor).toBe(1)
  await expect(slide).toContainText('A possible cause')
  await card.getByRole('button',{name:'Next investigation step'}).click()
  await expect.poll(cursor).toBe(2)
  await expect(slide).toContainText('Recorded command')
  await expect(slide).not.toContainText('Running experiment')
  await slide.focus();await slide.press('End')
  await expect(slide.getByRole('heading',{name:'Suggested fix'})).toBeVisible()
  await card.getByRole('button',{name:'Previous investigation step'}).click()
  await expect(slide).toContainText('Late sensor startup attaches an orphaned listener.')
  await card.getByRole('button',{name:'Next investigation step'}).click()
  await expect(slide).toContainText('No fix verification recorded') // finding/fix are separate cards from one event
  await dots.getByRole('button',{name:'Go to step 3: The experiment finished'}).click()
  // Play and Pause live on the card itself.
  await card.getByRole('button',{name:'Play',exact:true}).click()
  await expect(card.getByRole('button',{name:'Pause',exact:true})).toBeVisible()
  await page.clock.fastForward(5000)
  await expect(slide).toContainText('The control has one listener')
  await expect.poll(cursor).toBe(4)
  await page.clock.fastForward(3000)
  await expect(slide).toContainText('The hypothesis is supported')
  await card.getByRole('button',{name:'Pause',exact:true}).click()
  await page.clock.fastForward(10000)
  await expect.poll(cursor).toBe(5)
  await card.locator('.ambio-case__step-index').click()
  await expect(list.getByRole('button')).toHaveCount(7)
  await list.getByRole('button',{name:/What’s causing it/}).click()
  await expect.poll(cursor).toBe(6)
  await expect(card.getByRole('button',{name:'Reply in chat'})).toHaveCount(0)
  await expect(card).not.toContainText('Read-only replay')
  const controls=card.locator('.ambio-case__controls')
  expect((await controls.boundingBox())!.height).toBeLessThan(52)
  const pagination=(await dots.boundingBox())!
  const previous=(await card.getByRole('button',{name:'Previous investigation step'}).boundingBox())!
  const next=(await card.getByRole('button',{name:'Next investigation step'}).boundingBox())!
  expect(pagination.x-previous.x-previous.width).toBeLessThanOrEqual(12)
  expect(next.x-pagination.x-pagination.width).toBeLessThanOrEqual(12)

  await page.screenshot({animations:'disabled',path:'test-results/investigation-replay-linked.png'})
  const active=dots.locator('[aria-current="step"]')
  await expect.poll(()=>active.evaluate(el=>getComputedStyle(el,'::after').width)).toBe('21px')
  await page.setViewportSize({width:900,height:600})
  const chip=page.locator('.ambio-case-chip')
  if(await chip.count()) await chip.click()
  expect((await card.locator('.ambio-case__viewport').boundingBox())!.height).toBeGreaterThan(150)
  await expect(card.getByRole('group',{name:'Investigation pagination'})).toBeVisible()
  await page.screenshot({animations:'disabled',path:'test-results/investigation-replay-linked-narrow.png'})
})

test('a function an agent names opens at its definition; an ambiguous name stays code', async () => {
  const { file, fileId } = await page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    return { file: state.files[0].relPath.replace(/\\/g, '/') as string, fileId: state.files[0].id as string }
  })
  const hit = (id: string, name: string, kind: string, lineStart: number, lineEnd: number) => ({ id, fileId, name, kind, lineStart, lineEnd, relPath: file })
  await page.route(/\/api\/symbols\/search\?/, route => {
    const name = new URL(route.request().url()).searchParams.get('q')
    const symbols = name === 'evaluate_scene' ? [hit('s1', 'evaluate_scene', 'function', 3, 6)]
      : name === 'update' ? [hit('s2', 'update', 'method', 8, 9), hit('s3', 'update', 'method', 10, 11)] : []
    return route.fulfill({ json: { symbols } })
  })
  await page.route(/\/api\/files\/[^/]+\/source\?/, route => route.fulfill({ json: { fileId, relPath: file, language: 'plaintext', lineCount: 12, content: Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') } }))
  const body = 'The knob is dead: `evaluate_scene()` hardcodes `0.1`, and `update` is called twice.'
  const reply = { id: 'sym-1', workspaceId: 'demo', sheetId: null, note: 'Why?', selection: '[]', changeSummary: '', sheetContext: '', buildSpec: '',
    status: 'answered', threadId: 'sym-1', createdAt: 60, deliveredTo: null, answerAnnotationId: null, reply: { agent: 'claude-code', body, createdAt: 61 } }
  await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({ json: { nextCursor: '', availableCount: 1, messages: [reply] } }))
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const prose = page.getByRole('complementary', { name: 'Agent inbox' }).locator('.ambio-inbox__reply .ambio-inbox__prose').filter({ hasText: 'The knob is dead' })
  await expect(prose.locator('.ambio-inbox__file-link')).toHaveText(['evaluate_scene()'])
  await expect(prose.locator('code')).toHaveText(['0.1', 'update'])
  await prose.getByRole('button', { name: 'evaluate_scene()' }).click()
  const source = page.getByRole('region', { name: `evaluate_scene in ${file}` })
  await expect(source.locator('.source-preview-line-highlighted')).toHaveCount(4)
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(source).toHaveCount(0)
  await page.unroute(/\/api\/canvas\/history\?/)
  await page.unroute(/\/api\/files\/[^/]+\/source\?/)
  await page.unroute(/\/api\/symbols\/search\?/)
})

test('the editor marks what changed since the commit, whose change it is, and can revert it', async () => {
  const { file, fileId } = await page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    return { file: state.files[0].relPath.replace(/\\/g, '/') as string, fileId: state.files[0].id as string }
  })
  const content = 'speed = read()\nmoving = speed > config.limit\nwait()\nstop()\nlog()\n'
  await page.route(/\/api\/files\/[^/]+\/source\?/, route => route.fulfill({ json: { fileId, relPath: file, language: 'python', lineCount: 4, content, hash: 'h1', editable: true } }))
  await page.route(/\/api\/files\/[^/]+\/committed\?/, route => route.fulfill({ json: {
    repository: true, tracked: true, content: 'speed = read()\nmoving = speed > 0.1\nwait()\nlog()\n',
    authors: [{ actor: 'agent', agent: 'codex', goal: 'Fix threshold', lastAt: Date.now() - 4 * 60_000, saves: 2 }],
  } }))
  const reply = { id: 'marks-1', workspaceId: 'demo', sheetId: null, note: 'What changed?', selection: '[]', changeSummary: '', sheetContext: '', buildSpec: '',
    status: 'answered', threadId: 'marks-1', createdAt: 80, deliveredTo: null, answerAnnotationId: null, reply: { agent: 'codex', body: `Codex changed \`${file}:2\`.`, createdAt: 81 } }
  await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({ json: { nextCursor: '', availableCount: 1, messages: [reply] } }))
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const prose = page.getByRole('complementary', { name: 'Agent inbox' }).locator('.ambio-inbox__reply .ambio-inbox__prose').filter({ hasText: 'Codex changed' })
  await prose.getByRole('button', { name: `${file}:2` }).click()
  const dialog = page.getByRole('region', { name: `${file} in ${file}` })

  // Codex changed line 2 and added line 4, so both are marked as an agent's.
  const marks = dialog.locator('.cm-change-mark')
  await expect(marks).toHaveCount(2)
  await expect(dialog.locator('.cm-change-modified.cm-change-by-agent')).toHaveAttribute('title', /Changed\. Changed since the last commit by Codex \("Fix threshold"\), 4 min ago/)
  await expect(dialog.locator('.cm-change-added.cm-change-by-agent')).toHaveCount(1)
  await expect(dialog.locator('.cm-overview-mark.cm-overview-by-agent')).toHaveCount(2)
  await expect(dialog.locator('.cm-overview-target')).toHaveCount(1)
  // On the scrollbar a change stands out over the pointed-at lines, which may span a whole function.
  const lanes = await dialog.evaluate(element => {
    const box = (selector: string) => {
      const mark = element.querySelector(selector)!
      return { width: mark.getBoundingClientRect().width, height: mark.getBoundingClientRect().height, z: Number(getComputedStyle(mark).zIndex) }
    }
    return { target: box('.cm-overview-target'), change: box('.cm-overview-modified') }
  })
  expect(lanes.change.width).toBeGreaterThan(lanes.target.width * 3)
  expect(lanes.change.height).toBeGreaterThanOrEqual(4)
  expect(lanes.change.z).toBeGreaterThan(lanes.target.z)

  // A line the person types is theirs; the agent's line beside it stays the agent's.
  await dialog.locator('.cm-line', { hasText: 'log()' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' # mine')
  await expect(dialog.locator('.cm-change-by-mine')).toHaveCount(1)
  await expect(dialog.locator('.cm-change-by-mine')).toHaveAttribute('title', /Changed by you in this editor/)
  await expect(dialog.locator('.cm-change-by-agent')).toHaveCount(2)
  await page.screenshot({ path: 'test-results/source-editor-changes.png' })

  // Alt+F5 steps to the next change; clicking a mark shows the committed lines, and Revert puts them back.
  await page.keyboard.press('ControlOrMeta+Home')
  await page.keyboard.press('Alt+F5')
  await expect(dialog.locator('.cm-activeLine')).toHaveText('moving = speed > config.limit')
  await dialog.locator('.cm-change-by-agent').first().click()
  const peek = dialog.getByRole('group', { name: 'Committed lines' })
  await expect(peek).toContainText('moving = speed > 0.1')
  await peek.getByRole('button', { name: 'Revert' }).click()
  await expect(peek).toHaveCount(0)
  await expect(dialog.locator('.cm-content')).toContainText('moving = speed > 0.1')
  await expect(dialog.locator('.cm-change-mark')).toHaveCount(2)
  await expect(dialog.getByRole('img', { name: 'Unsaved changes' }).first()).toBeVisible()

  // Right-click offers the usual editing commands and this viewer's own; Escape closes only the menu.
  await dialog.locator('.cm-line', { hasText: 'wait()' }).click({ button: 'right' })
  const codeMenu = page.getByRole('menu', { name: 'Code' })
  await expect(codeMenu.getByRole('menuitem', { name: /^Copy / }).first()).toBeDisabled()
  await expect(codeMenu.getByRole('menuitem', { name: /^Paste/ })).toBeEnabled()
  await expect(codeMenu.getByRole('menuitem', { name: /^Ask Agent About This/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(codeMenu).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await dialog.locator('.cm-line', { hasText: 'wait()' }).click({ button: 'right' })
  await codeMenu.getByRole('menuitem', { name: /^Select All/ }).click()
  await expect(dialog.locator('.source-preview-statusline')).toContainText('selected')
  await dialog.locator('.cm-line', { hasText: 'wait()' }).click({ button: 'right' })
  await expect(codeMenu.getByRole('menuitem', { name: /^Cut/ })).toBeEnabled()
  await page.screenshot({ path: 'test-results/source-editor-menu.png' })
  await page.keyboard.press('Escape')

  // Ctrl+I attaches the selected lines beside the message, leaving the text for the question.
  // Code stays open beside chat, with the unsaved edits in their tab.
  const composer = page.getByRole('textbox', { name: 'Instruction for your agent' })
  await composer.fill('')
  await dialog.locator('.cm-line', { hasText: 'wait()' }).click()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+End')
  await page.keyboard.press('ControlOrMeta+I')
  await expect(page.locator('.source-preview-dialog')).toBeVisible()
  await expect(composer).toHaveValue('')
  const attached = page.locator('.ambio-inbox__attachments').getByRole('button', { name: `${file}:3-4`, exact: true })
  await expect(attached).toHaveAttribute('title', 'Open these lines')
  await page.locator('.ambio-inbox__compose, .ambio-inbox form').first().screenshot({ path: 'test-results/agent-code-attachment.png' })
  // Removing is its own button beside the chip; clicking the chip opens it.
  await page.locator('.ambio-inbox__attachments').getByRole('button', { name: `Remove ${file}:3-4 from message` }).click()
  await expect(attached).toHaveCount(0)

  // Opening the file again brings its tab back, edits and all; closing its tab asks about them.
  await prose.getByRole('button', { name: `${file}:2` }).click()
  await expect(dialog.getByRole('img', { name: 'Unsaved changes' }).first()).toBeVisible()
  await expect(dialog.locator('.cm-content')).toContainText('moving = speed > 0.1')
  await page.getByRole('button', { name: `Close ${file.split('/').pop()}`, exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText(`Save your changes to ${file}?`)
  await dialog.getByRole('button', { name: 'Discard' }).click()
  await expect(page.locator('.source-preview-empty')).toBeVisible()
  await page.unroute(/\/api\/canvas\/history\?/)
  await page.unroute(/\/api\/files\/[^/]+\/source\?/)
  await page.unroute(/\/api\/files\/[^/]+\/committed\?/)
})

test('Code fills the workspace and keeps both right sidebars across Map switches', async ({}, testInfo) => {
  test.setTimeout(90000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(/\/api\/checkouts\/changes\?/, route => route.fulfill({ json: { branch: 'codex/code-workspace', files: [], ignored: [] } }))
  await page.route(/\/api\/checkouts\?/, route => route.fulfill({ json: {
    workspaceId: 'demo', vcs: 'git', collisions: [], checkouts: [{
      rootId: 'root_demo', path: '/code/ambio', branch: 'codex/code-workspace', headCommit: 'abc123', headState: 'commit',
      isPrimary: true, isFocused: true, changedFiles: 1, ahead: 0, behind: 0, agents: [], touchedSystems: 0, collidingSystems: 0, overlay: [],
    }],
  } }))
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:checkouts-changed')))
  await page.route(/\/api\/files\/[^/]+\/source\?/, route => {
    const fileId = new URL(route.request().url()).pathname.split('/')[3]
    return route.fulfill({ json: { fileId, relPath: fileId === 'file_canvas' ? 'src/renderer/canvas/AmbioCanvas.tsx' : `src/${fileId}.ts`,
      language: 'typescript', lineCount: 2, content: 'export const workspace = true\n', hash: 'workspace-base', editable: true } })
  })
  const toolbar = page.locator('.ambio-toolbar')
  const code = toolbar.getByRole('button', { name: 'Code', exact: true })
  const map = toolbar.getByRole('button', { name: 'Map', exact: true })
  const branch = toolbar.getByRole('button', { name: /^Branches and worktrees:/ })
  await expect(branch).toContainText('codex/code-workspace')
  const canvas = page.locator('[data-ambio-canvas]').first()
  const camera = () => canvas.evaluate(element => {
    const viewport = element.querySelector('.react-flow__viewport')!
    const transform = new DOMMatrixReadOnly(getComputedStyle(viewport).transform)
    return {
      zoom: transform.a,
      x: Math.round(element.getBoundingClientRect().width / 2 - transform.e),
      y: Math.round(element.getBoundingClientRect().height / 2 - transform.f),
    }
  })
  const initialCamera = await camera()
  await code.click()
  const workspace = page.locator('#ambio-code-workspace')
  await expect(workspace).toBeVisible()
  const explorer = workspace.getByRole('complementary', { name: 'Editor explorer' })
  const fileTabs = workspace.getByRole('tablist', { name: 'Open files', exact: true })
  const overflow = workspace.getByRole('button', { name: 'List open files', exact: true })
  await expect(explorer).toBeVisible()
  await expect(toolbar.getByRole('tab')).toHaveCount(0)
  await expect(map.locator('svg')).toBeVisible()
  const explorerWidth = async () => (await explorer.boundingBox())!.width
  const originalWidth = await explorerWidth()
  const handle = explorer.getByRole('separator', { name: 'Editor explorer width' })
  const drag = (await handle.boundingBox())!
  await page.mouse.move(drag.x + drag.width / 2, drag.y + 140)
  await page.mouse.down()
  await page.mouse.move(drag.x + drag.width / 2 + 70, drag.y + 140)
  await page.mouse.up()
  await expect.poll(explorerWidth).toBe(originalWidth + 70)
  await handle.press('ArrowLeft')
  const savedExplorerWidth = originalWidth + 46
  await expect.poll(explorerWidth).toBe(savedExplorerWidth)
  const lists = workspace.getByRole('group', { name: 'Left sidebar' })
  await lists.getByRole('button', { name: 'Systems' }).click()
  await expect(handle).toBeHidden()
  await lists.getByRole('button', { name: 'Systems' }).click()
  await expect.poll(explorerWidth).toBe(savedExplorerWidth)
  await expect(page.locator('.ambio-sheet-rail')).toBeHidden()
  await expect(toolbar.getByRole('group', { name: 'Canvas tool' })).toHaveCount(0)
  await expect(toolbar.getByRole('button', { name: /^Switch project,/ })).toBeVisible()
  await expect(code).toHaveAttribute('aria-pressed', 'true')
  const area = (await page.locator('.ambio-workspace').boundingBox())!
  const full = (await workspace.boundingBox())!
  expect(full).toEqual(area)
  await page.evaluate(() => (window as any).__ambioSourcePreviewStore.getState().open({
    fileId: 'file_canvas', workspaceId: 'demo', name: 'AmbioCanvas.tsx', lineStart: 1, wholeFile: true,
  }))
  const editor = workspace.locator('.cm-content:visible')
  await expect(editor).toContainText('export const workspace = true')
  await expect(overflow).toBeHidden()
  await editor.click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('// my draft')
  await page.evaluate(() => { (window as any).__workspaceEditor = document.querySelector('.cm-content') })
  await page.keyboard.press('Escape')
  await expect(workspace).toBeVisible()
  await editor.press('ControlOrMeta+I')
  const agent = page.getByRole('complementary', { name: 'Agent inbox' })
  const composer = agent.getByRole('textbox', { name: 'Instruction for your agent' })
  await expect(agent).toBeVisible()
  await composer.fill('Keep this conversation draft')
  await page.emulateMedia({ colorScheme: null })
  await page.evaluate(() => window.ambio.setSettings({ theme: 'dark' }))
  await expect(workspace.locator('.cm-editor:visible')).toHaveCSS('background-color', 'rgb(31, 31, 31)')
  await expect(composer).toBeFocused()
  await expect(composer).toHaveValue('Keep this conversation draft')
  expect(await page.evaluate(() => (window as any).__workspaceEditor === document.querySelector('.cm-content'))).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('code-with-agent-dark.png') })
  await page.evaluate(() => window.ambio.setSettings({ theme: 'light' }))
  await expect(agent).toHaveCSS('box-shadow', 'none')
  await expect(editor).toContainText('// my draft')
  await expect.poll(async () => Math.abs((await workspace.boundingBox())!.x + (await workspace.boundingBox())!.width - (await agent.boundingBox())!.x)).toBeLessThan(1)
  await page.screenshot({ path: testInfo.outputPath('code-with-agent.png') })
  await map.click(); await expect(workspace).toBeHidden(); await expect(agent).toBeVisible()
  await expect(agent).not.toHaveCSS('box-shadow', 'none')
  await expect(page.locator('.ambio-sheet-rail').getByRole('separator', { name: 'Editor explorer width' })).toHaveCount(0)
  await expect.poll(camera).toEqual(initialCamera)
  await code.click(); await expect(editor).toContainText('// my draft')
  expect(await page.evaluate(() => (window as any).__workspaceEditor === document.querySelector('.cm-content'))).toBe(true)
  await expect(composer).toHaveValue('Keep this conversation draft')
  await expect.poll(explorerWidth).toBe(savedExplorerWidth)
  await page.keyboard.press('Control+Backquote')
  const terminal = page.getByRole('complementary', { name: 'Terminal', exact: true })
  await expect(terminal).toBeVisible(); await expect(agent).toBeVisible()
  await expect(terminal).toHaveCSS('box-shadow', 'none')
  await expect.poll(async () => {
    const codeBounds = (await workspace.boundingBox())!
    const agentBounds = (await agent.boundingBox())!
    const terminalBounds = (await terminal.boundingBox())!
    return [
      Math.round(agentBounds.x - codeBounds.x - codeBounds.width),
      Math.round(terminalBounds.x - agentBounds.x - agentBounds.width),
    ]
  }).toEqual([0, 0])
  await expect(terminal.getByRole('tab')).toHaveCount(1, { timeout: 15000 })
  const shell = await terminal.getByRole('tab').getAttribute('id')
  await terminal.locator('textarea').focus()
  await page.keyboard.type('echo CODE_WORKSPACE_SHELL'); await page.keyboard.press('Enter')
  await expect(terminal).toContainText('CODE_WORKSPACE_SHELL', { timeout: 15000 })
  await page.keyboard.press('Escape'); await expect(workspace).toBeVisible(); await expect(terminal).toBeVisible(); await expect(agent).toBeVisible()
  await map.click(); await code.click()
  await expect(terminal.getByRole('tab')).toHaveAttribute('id', shell!)
  await expect(editor).toContainText('// my draft')
  await page.screenshot({ path: testInfo.outputPath('code-with-terminal.png') })
  await expect(composer).toHaveValue('Keep this conversation draft')
  await composer.focus(); await page.keyboard.press('Escape'); await expect(workspace).toBeVisible()
  await expect(agent).toBeHidden()
  await expect(terminal).toBeVisible()
  await toolbar.getByRole('button', { name: /^Message agent/ }).click()
  await lists.getByRole('button', { name: 'Files', exact: true }).click()
  for (const name of ['src', 'renderer', 'store', 'graphStore.ts']) {
    await explorer.getByRole('button', { name, exact: true }).click()
  }
  await expect(workspace.getByRole('tab', { name: 'file_store.ts', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(agent).toBeVisible()
  // Arrow navigation, Ctrl+Tab, the open-files menu and overflowing tabs share one selection.
  await workspace.getByRole('tab', { name: 'file_store.ts', exact: true }).press('ArrowLeft')
  await expect(workspace.getByRole('tab', { name: 'AmbioCanvas.tsx', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(workspace.getByRole('tab', { name: 'AmbioCanvas.tsx', exact: true })).toBeFocused()
  await page.keyboard.press('Control+Tab')
  await expect(workspace.getByRole('tab', { name: 'file_store.ts', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.evaluate(() => {
    for (let index = 0; index < 9; index++) (window as any).__ambioSourcePreviewStore.getState().open({
      fileId: `long_workspace_filename_${index}`, workspaceId: 'demo', name: `long_workspace_filename_${index}.ts`, lineStart: 1,
    })
  })
  await expect(fileTabs.getByRole('tab')).toHaveCount(11)
  expect(await fileTabs.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  await overflow.click()
  await page.getByRole('menu', { name: 'Open files', exact: true }).getByRole('menuitem', { name: 'AmbioCanvas.tsx (unsaved)', exact: true }).click()
  await expect(editor).toContainText('// my draft')
  await page.setViewportSize({ width: 900, height: 700 })
  await expect(toolbar.getByRole('button', { name: 'Code', exact: true })).toBeInViewport()
  await expect(toolbar.getByRole('button', { name: /^Message agent/ })).toBeInViewport()
  await expect(branch).toBeInViewport()
  await expect.poll(explorerWidth).toBeLessThan(savedExplorerWidth)
  await page.screenshot({ path: testInfo.outputPath('code-narrow.png') })
  // Hidden map keyboard handlers never act on a selected map item from the file tabs.
  const selectedSystem = await page.evaluate(() => {
    const graph = (window as any).__ambioGraphStore.getState()
    graph.setSelectedNode(graph.systems[0].id)
    return graph.systems[0].id
  })
  const hiddenCamera = await canvas.locator('.react-flow__viewport').getAttribute('style')
  await workspace.getByRole('tab', { name: 'AmbioCanvas.tsx', exact: true }).focus()
  await page.keyboard.press('Delete'); await page.keyboard.down('w')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await page.keyboard.up('w')
  expect(await page.evaluate(() => (window as any).__ambioGraphStore.getState().selectedNodeId)).toBe(selectedSystem)
  expect(await canvas.locator('.react-flow__viewport').getAttribute('style')).toBe(hiddenCamera)
  await expect(workspace).toBeVisible()
  await workspace.getByRole('tab', { name: 'AmbioCanvas.tsx', exact: true }).click({ button: 'right' })
  await page.getByRole('menu', { name: 'Tab', exact: true }).getByRole('menuitem', { name: 'Close All', exact: true }).click()
  await expect(workspace.getByRole('alert')).toContainText('Save your changes')
  await workspace.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(workspace.locator('.source-preview-empty')).toBeVisible()
  await expect(overflow).toBeHidden()
  await page.setViewportSize({ width: 1400, height: 900 })
  await terminal.getByRole('button', { name: 'Hide terminal' }).click()
  await expect.poll(explorerWidth).toBe(savedExplorerWidth)
  await expect(workspace).toBeVisible()
  expect(errors).toEqual([])
})

test('the editor explorer switches between systems and folders without losing either tree', async ({}, testInfo) => {
  await page.evaluate(() => {
    const graph = (window as any).__ambioGraphStore
    graph.setState(({ files }: any) => ({ files: [...files, {
      ...files[0], id: 'file_docs', relPath: 'docs/ARCHITECTURE.md', language: 'markdown', systemId: null,
    }] }))
  })
  await page.locator('.ambio-toolbar').getByRole('button', { name: 'Code', exact: true }).click()
  const dialog = page.locator('.source-preview-dialog')
  const explorer = dialog.getByRole('complementary', { name: 'Editor explorer' })
  const lists = dialog.getByRole('group', { name: 'Left sidebar' })
  const systemsTab = lists.getByRole('button', { name: 'Systems' })
  const filesTab = lists.getByRole('button', { name: 'Files' })
  const systems = explorer.getByRole('region', { name: 'Systems' })
  const system = systems.getByRole('button', { name: 'Canvas Renderer', exact: true })
  await expect(systemsTab).toHaveAttribute('aria-expanded', 'true')
  await system.click()
  await systems.getByRole('button', { name: 'AmbioCanvas.tsx', exact: true }).click()
  const editorTabs = page.getByRole('tablist', { name: 'Open files', exact: true })
  await expect(editorTabs.getByRole('tab')).toHaveText(['AmbioCanvas.tsx'])

  await filesTab.click()
  await expect(filesTab).toHaveAttribute('aria-expanded', 'true')
  await expect(systemsTab).toHaveAttribute('aria-expanded', 'false')
  const files = explorer.getByRole('region', { name: 'Files' })
  const pathRow = (name: string) => files.getByRole('button', { name, exact: true })
  await expect(pathRow('Canvas Renderer')).toHaveCount(0)
  await expect(pathRow('Documents')).toHaveCount(0)
  await pathRow('docs').click()
  await expect(pathRow('ARCHITECTURE.md')).toBeVisible()
  for (const folder of ['src', 'renderer', 'canvas']) await pathRow(folder).click()
  await expect(pathRow('store')).toBeVisible()
  await expect(pathRow('graphStore.ts')).toHaveCount(0)
  await pathRow('AmbioCanvas.tsx').click()
  await expect(editorTabs.getByRole('tab')).toHaveCount(1)
  await systemsTab.click()
  await expect(system).toHaveAttribute('aria-expanded', 'true')
  await expect(systems.getByRole('button', { name: 'Documents', exact: true })).toBeVisible()
  await filesTab.click()
  await expect(pathRow('canvas')).toHaveAttribute('aria-expanded', 'true')
  await expect(pathRow('AmbioCanvas.tsx')).toHaveAttribute('aria-current', 'true')
  await pathRow('ARCHITECTURE.md').click()
  await expect(editorTabs.getByRole('tab', { name: 'ARCHITECTURE.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(dialog.locator('.cm-content').filter({ visible: true })).toContainText('The renderer consumes indexed source only.')
  await page.screenshot({ path: testInfo.outputPath('editor-files.png') })
})

test('editor explorer menus reveal the same file in either tree and run row actions', async () => {
  const code = page.locator('.ambio-toolbar').getByRole('button', { name: 'Code', exact: true })
  await code.click()
  const dialog = page.locator('.source-preview-dialog')
  const explorer = dialog.getByRole('complementary', { name: 'Editor explorer' })
  const system = explorer.getByRole('button', { name: 'Canvas Renderer', exact: true })
  const row = explorer.getByRole('button', { name: 'AmbioCanvas.tsx', exact: true })
  const action = (name: string) => dialog.getByRole('menuitem', { name, exact: true })
  await system.click({ button: 'right' })
  await action('Expand All').click()
  await expect(explorer.getByRole('button', { name: 'Node Components', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await row.click({ button: 'right' })
  await action('Show in Files').click()
  await expect(dialog.getByRole('button', { name: 'Files', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(row).toBeFocused()
  await expect(explorer.getByRole('button', { name: 'canvas', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('tablist', { name: 'Open files' }).getByRole('tab')).toHaveCount(0)

  await row.press('Shift+F10')
  await action('Copy Relative Path').click()
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('src/renderer/canvas/AmbioCanvas.tsx')
  const folder = explorer.getByRole('button', { name: 'renderer', exact: true })
  await folder.click({ button: 'right' })
  await action('Copy Relative Path').click()
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('src/renderer')
  await row.click({ button: 'right' })
  await action('Open').click()
  await expect(page.getByRole('tablist', { name: 'Open files' }).getByRole('tab')).toHaveText(['AmbioCanvas.tsx'])
  await row.click({ button: 'right' })
  await action('Show in Systems').click()
  await expect(dialog.getByRole('button', { name: 'Systems', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(row).toBeFocused()
  await row.press('Shift+F10')
  await expect(action('Open')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(row).toBeFocused()
  await expect(dialog).toBeVisible()
  await row.click({ button: 'right' })
  await action('Show on Map').click()
  await expect(dialog).toBeHidden()
  await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().selectedNodeId)).toBe('file_canvas')
  await code.click()
  await system.click({ button: 'right' })
  await action('Properties').click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('complementary', { name: 'System properties' }).getByRole('heading', { name: 'Canvas Renderer' })).toBeVisible()
})

test('the packaged editor updates grammar and bracket colors as source changes', async ({}, testInfo) => {
  const csharp = [
    'using System.Collections.Generic;',
    '',
    'namespace ProjectRadial.World.Zones',
    '{',
    '    public class StorageFilter',
    '    {',
    '        public HashSet<ItemCategory> AllowedCategories = new HashSet<ItemCategory>();',
    '',
    '        public bool Allows(ItemDefinition item)',
    '        {',
    '            if (AllowedCategories.Contains(item.Category)) return true;',
    '            return false;',
    '        }',
    '    }',
    '}',
  ].join('\r\n')
  await page.route(/\/api\/files\/file_canvas\/source\?/, route => route.fulfill({ json: {
    fileId: 'file_canvas', relPath: 'Assets/Scripts/StorageFilter.cs', language: 'csharp',
    content: csharp, hash: 'csharp', editable: true,
  } }))
  await page.route(/\/api\/files\/file_store\/source\?/, route => route.fulfill({ json: {
    fileId: 'file_store', relPath: 'src/Greeting.kt', language: 'kotlin',
    content: 'fun greet(name: String): String {\n    return "Hello, $name"\n}', hash: 'kotlin', editable: true,
  } }))
  const open = (fileId: string, name: string) => page.evaluate(({ fileId, name }) => {
    const workspaceId = (window as any).__ambioGraphStore.getState().currentProject.id
    ;(window as any).__ambioSourcePreviewStore.getState().open({ workspaceId, fileId, name, lineStart: 1, wholeFile: true })
  }, { fileId, name })
  const editor = page.locator('.source-preview-panel:visible .cm-content')
  await open('file_canvas', 'StorageFilter.cs')
  await expect(editor.getByText('using', { exact: true })).toHaveCSS('color', 'rgb(197, 134, 192)')
  await expect(editor.getByText('HashSet', { exact: true }).first()).toHaveCSS('color', 'rgb(78, 201, 176)')
  await expect(editor.getByText('Contains', { exact: true })).toHaveCSS('color', 'rgb(220, 220, 170)')
  await expect(editor.locator('.cm-line').nth(3).getByText('{', { exact: true })).toHaveCSS('color', 'rgb(255, 215, 0)')
  await page.screenshot({ path: testInfo.outputPath('editor-csharp-colors.png') })

  await editor.press('ControlOrMeta+a')
  await page.keyboard.insertText('public class StorageFilter { public bool Allows() { return true; } }')
  await expect(editor.getByText('Allows', { exact: true })).toHaveCSS('color', 'rgb(220, 220, 170)')
  await expect(editor.getByText('return', { exact: true })).toHaveCSS('color', 'rgb(197, 134, 192)')
  await open('file_store', 'Greeting.kt')
  await expect(editor.getByText('greet', { exact: true })).toHaveCSS('color', 'rgb(220, 220, 170)')
  await expect(editor.getByText('String', { exact: true }).first()).toHaveCSS('color', 'rgb(78, 201, 176)')
  await page.getByRole('tab', { name: 'StorageFilter.cs', exact: true }).click()
  await expect(editor).toContainText('public bool Allows()')
  await expect(editor.getByText('return', { exact: true })).toHaveCSS('color', 'rgb(197, 134, 192)')
})

test('the editor shows where you are, follows definitions, reloads disk changes and shows the file on the map', async () => {
  await page.evaluate(() => (window as any).__ambioSourcePreviewStore.getState().close())
  const workspaceId = await page.evaluate(() => (window as any).__ambioGraphStore.getState().currentProject.id as string)
  const canvasSource = (content: string, hash: string) => ({ fileId: 'file_canvas', relPath: 'src/renderer/canvas/AmbioCanvas.tsx', language: 'tsx', lineCount: 7, content, hash, editable: true })
  const original = "import React from 'react'\n\nexport function renderCanvas() {\n  const ready = true\n  const canvas = <Canvas />\n  return ready ? canvas : null\n}\n"
  await page.route(/\/api\/files\/file_canvas\/source\?/, route => route.fulfill({ json: canvasSource(original, 'h1') }))
  await page.route(/\/api\/files\/[^/]+\/committed\?/, route => route.fulfill({ json: { repository: false, tracked: false, content: '', authors: [] } }))
  await page.route(/\/api\/symbols\/search\?/, route => {
    const name = new URL(route.request().url()).searchParams.get('q')
    return route.fulfill({ json: { symbols: name === 'Canvas' ? [{ id: 'sym_canvas', fileId: 'file_docs', name: 'Canvas', kind: 'class', lineStart: 2, lineEnd: 3, relPath: 'docs/ARCHITECTURE.md' }] : [] } })
  })
  const reply = { id: 'nav-1', workspaceId, sheetId: null, note: 'Where?', selection: '[]', changeSummary: '', sheetContext: '', buildSpec: '',
    status: 'answered', threadId: 'nav-1', createdAt: 90, deliveredTo: null, answerAnnotationId: null, reply: { agent: 'codex', body: 'See `src/renderer/canvas/AmbioCanvas.tsx:5`.', createdAt: 91 } }
  await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({ json: { nextCursor: '', availableCount: 1, messages: [reply] } }))
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const prose = page.getByRole('complementary', { name: 'Agent inbox' }).locator('.ambio-inbox__reply .ambio-inbox__prose').filter({ hasText: 'See' })
  await prose.getByRole('button', { name: 'src/renderer/canvas/AmbioCanvas.tsx:5' }).click()
  const dialog = page.getByRole('region', { name: /in src\/renderer\/canvas\/AmbioCanvas\.tsx$/ })

  // Where the cursor is: inside renderCanvas, line 5; the file indents by two spaces.
  const crumbs = dialog.getByRole('navigation', { name: 'Where the cursor is' })
  await expect(crumbs.getByRole('button', { name: 'renderCanvas' })).toBeVisible()
  const statusLine = dialog.locator('.source-preview-statusline')
  await expect(statusLine).toContainText('Ln 5, Col 1')
  await expect(statusLine).toContainText('TSX')
  await expect(statusLine).toContainText('LF')
  await expect(statusLine).toContainText('Spaces: 2')
  await page.screenshot({ path: 'test-results/source-editor-navigation.png' })

  // Ctrl+click: a name defined in this file goes there; one defined elsewhere opens that file, and Back returns.
  await dialog.locator('.cm-line:visible', { hasText: 'import React' }).click()
  await expect(crumbs).toHaveCount(0)
  await dialog.locator('.cm-line:visible', { hasText: 'export function' }).getByText('renderCanvas').click({ modifiers: ['ControlOrMeta'] })
  await expect(dialog.locator('.source-preview-notice:visible')).toHaveText('This is where renderCanvas is defined.')
  await dialog.locator('.cm-line:visible', { hasText: '<Canvas />' }).getByText('Canvas', { exact: true }).click({ modifiers: ['ControlOrMeta'] })
  const docs = page.getByRole('region', { name: 'Canvas in docs/ARCHITECTURE.md' })
  await expect(docs.locator('.source-preview-line-highlighted:visible')).toHaveCount(2)

  // The file it came from stays open in a tab of its own; Ctrl+Tab and the tabs move between them.
  const tabs = page.getByRole('tablist', { name: 'Open files' })
  await expect(tabs.getByRole('tab')).toHaveText(['AmbioCanvas.tsx', 'ARCHITECTURE.md'])
  await expect(tabs.getByRole('tab', { name: 'ARCHITECTURE.md' })).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Control+Tab')
  await expect(dialog).toBeVisible()
  await expect(docs).toBeHidden()
  await page.getByRole('tablist', { name: 'Open files' }).getByRole('tab', { name: 'ARCHITECTURE.md' }).click()
  await expect(docs).toBeVisible()
  await page.screenshot({ path: 'test-results/source-editor-tabs.png' })
  await docs.getByRole('button', { name: 'Back' }).click()
  await expect(dialog.locator('.source-preview-statusline:visible')).toContainText('Ln 5')
  await expect(dialog.getByRole('button', { name: 'Back' })).toHaveCount(0)
  // Closing a tab leaves the others open.
  await page.getByRole('button', { name: 'Close ARCHITECTURE.md', exact: true }).click()
  await expect(page.getByRole('tablist', { name: 'Open files' }).getByRole('tab')).toHaveText(['AmbioCanvas.tsx'])
  await expect(dialog).toBeVisible()

  // An agent rewrites the file: the untouched editor shows the new version without losing its place.
  await page.route(/\/api\/files\/file_canvas\/source\?/, route => route.fulfill({ json: canvasSource(original.replace('  const ready = true\n', '  const ready = isReady()\n'), 'h2') }))
  await page.evaluate(() => (window as any).__ambioGraphStore.setState((state: any) => ({ files: state.files.map((file: any) => file.id === 'file_canvas' ? { ...file } : file) })))
  await expect(dialog.locator('.cm-content:visible')).toContainText('const ready = isReady()')
  await expect(dialog.locator('.source-preview-notice:visible')).toHaveText('src/renderer/canvas/AmbioCanvas.tsx changed on disk; showing it now.')
  await expect(dialog.getByRole('status')).toHaveCount(0)

  // With unsaved edits, a disk change is announced at once instead of on save.
  await dialog.locator('.cm-line:visible', { hasText: 'return ready' }).click()
  await page.keyboard.type('// mine ')
  await page.route(/\/api\/files\/file_canvas\/source\?/, route => route.fulfill({ json: canvasSource(original.replace('null', 'undefined'), 'h3') }))
  await page.evaluate(() => (window as any).__ambioGraphStore.setState((state: any) => ({ files: state.files.map((file: any) => file.id === 'file_canvas' ? { ...file } : file) })))
  await expect(dialog.getByRole('alert')).toHaveText(/AmbioCanvas\.tsx changed on disk while you were editing\./)
  await expect(dialog.getByRole('alert')).not.toContainText('Nothing was saved')
  await dialog.getByRole('button', { name: 'Use the file on disk' }).click()
  await expect(dialog.locator('.cm-content:visible')).toContainText('return ready ? canvas : undefined')

  // Show on map closes the editor and frames the file.
  await dialog.locator('.cm-content:visible').click({ button: 'right' })
  await page.getByRole('menu', { name: 'Code', exact: true }).getByRole('menuitem', { name: 'Show on Map', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (window as any).__ambioGraphStore.getState().selectedNodeId)).toBe('file_canvas')
  await page.evaluate(() => (window as any).__ambioSourcePreviewStore.getState().close())

  await page.unroute(/\/api\/canvas\/history\?/)
  await page.unroute(/\/api\/files\/file_canvas\/source\?/)
  await page.unroute(/\/api\/files\/[^/]+\/committed\?/)
  await page.unroute(/\/api\/symbols\/search\?/)
})

test('unsaved edits survive the editor closing unexpectedly and are offered back', async () => {
  const workspaceId = await page.evaluate(() => (window as any).__ambioGraphStore.getState().currentProject.id as string)
  const key = `ambio.sourceDraft.${workspaceId}.file_canvas`
  await page.route(/\/api\/files\/file_canvas\/source\?/, route => route.fulfill({ json: { fileId: 'file_canvas', relPath: 'src/renderer/canvas/AmbioCanvas.tsx', language: 'tsx', lineCount: 1, content: 'const a = 1\n', hash: 'h1', editable: true } }))
  await page.route(/\/api\/files\/[^/]+\/committed\?/, route => route.fulfill({ json: { repository: false, tracked: false, content: '', authors: [] } }))
  const reply = { id: 'draft-1', workspaceId, sheetId: null, note: 'Draft', selection: '[]', changeSummary: '', sheetContext: '', buildSpec: '',
    status: 'answered', threadId: 'draft-1', createdAt: 95, deliveredTo: null, answerAnnotationId: null, reply: { agent: 'codex', body: 'Open `src/renderer/canvas/AmbioCanvas.tsx:1`.', createdAt: 96 } }
  await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({ json: { nextCursor: '', availableCount: 1, messages: [reply] } }))
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const chip = page.getByRole('complementary', { name: 'Agent inbox' }).locator('.ambio-inbox__reply .ambio-inbox__prose').filter({ hasText: 'Open' })
    .getByRole('button', { name: 'src/renderer/canvas/AmbioCanvas.tsx:1' })
  await chip.click()
  const dialog = page.getByRole('region', { name: /in src\/renderer\/canvas\/AmbioCanvas\.tsx$/ })

  // Typing keeps a draft; losing the window (simulated by dropping the viewer without asking) leaves it.
  await dialog.locator('.cm-line').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' // draft')
  await expect.poll(() => page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? 'null')?.content, key)).toBe('const a = 1 // draft\n')
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(dialog).toBeHidden()

  await page.reload()
  await page.waitForFunction(() => (window as any).__ambioGraphStore?.getState().files.length > 0)
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  await chip.click()
  const bar = dialog.getByRole('alert')
  await expect(bar).toContainText('You have unsaved changes to src/renderer/canvas/AmbioCanvas.tsx from')
  await bar.getByRole('button', { name: 'Restore them' }).click()
  await expect(dialog.locator('.cm-content')).toHaveText('const a = 1 // draft')
  await expect(dialog.getByRole('img', { name: 'Unsaved changes' }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Close AmbioCanvas.tsx', exact: true }).click()
  await dialog.getByRole('button', { name: 'Discard' }).click()
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toBeNull()

  await page.unroute(/\/api\/canvas\/history\?/)
  await page.unroute(/\/api\/files\/file_canvas\/source\?/)
  await page.unroute(/\/api\/files\/[^/]+\/committed\?/)
})

test('source opened from a reply can be edited, saved, and never overwrites a newer file', async () => {
  const { file, fileId } = await page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    return { file: state.files[0].relPath.replace(/\\/g, '/') as string, fileId: state.files[0].id as string }
  })
  const original = 'speed = read()\r\nmoving = speed > 0.1\r\nstop()\r\n'
  const source = (content: string, hash: string) => ({ fileId, relPath: file, language: 'python', lineCount: 3, content, hash, editable: true })
  await page.route(/\/api\/files\/[^/]+\/source\?/, route => route.fulfill({ json: source(original, 'hash-1') }))
  const saves: Array<{ content: string; baseHash: string }> = []
  let conflictNext = false
  await page.route(/\/api\/files\/[^/]+\/source$/, route => {
    const body = route.request().postDataJSON()
    saves.push(body)
    if (conflictNext) return route.fulfill({ status: 409, json: { error: 'changed', current: source('speed = read()\r\nmoving = speed > config.limit\r\nstop()\r\n', 'hash-agent') } })
    return route.fulfill({ json: source(body.content, `hash-${saves.length + 1}`) })
  })
  const reply = { id: 'edit-1', workspaceId: 'demo', sheetId: null, note: 'Fix it', selection: '[]', changeSummary: '', sheetContext: '', buildSpec: '',
    status: 'answered', threadId: 'edit-1', createdAt: 70, deliveredTo: null, answerAnnotationId: null, reply: { agent: 'codex', body: `The threshold is hardcoded at \`${file}:2\`.`, createdAt: 71 } }
  await page.route(/\/api\/canvas\/history\?/, route => route.fulfill({ json: { nextCursor: '', availableCount: 1, messages: [reply] } }))
  await page.evaluate(() => window.dispatchEvent(new Event('ambio:open-agent-dispatch')))
  const prose = page.getByRole('complementary', { name: 'Agent inbox' }).locator('.ambio-inbox__reply .ambio-inbox__prose').filter({ hasText: 'The threshold is hardcoded' })
  await prose.getByRole('button', { name: `${file}:2` }).click()
  const dialog = page.getByRole('region', { name: `${file} in ${file}` })
  const editor = dialog.locator('.cm-content')
  await expect(dialog.locator('.source-preview-line-highlighted')).toHaveText('moving = speed > 0.1')
  await editor.click({ button: 'right' })
  const saveMenu = page.getByRole('menu', { name: 'Code', exact: true }).getByRole('menuitem', { name: /^Save/ })
  await expect(saveMenu).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.screenshot({ path: 'test-results/source-editor.png' })

  // Edit the cited line and save with the keyboard: the file's CRLF endings are kept.
  await dialog.locator('.source-preview-line-highlighted').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Shift+ControlOrMeta+ArrowLeft')
  await page.keyboard.type('limit')
  await expect(dialog.getByRole('img', { name: 'Unsaved changes' }).first()).toBeVisible()
  await page.keyboard.press('ControlOrMeta+S')
  await expect(dialog.getByRole('status')).toHaveText('saved')
  expect(saves).toEqual([{ workspaceId: 'demo', baseHash: 'hash-1', content: 'speed = read()\r\nmoving = speed > 0.limit\r\nstop()\r\n' }])

  // An agent wrote the file meanwhile: nothing is overwritten, and the person chooses.
  conflictNext = true
  await editor.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('# mine')
  await editor.click({ button: 'right' })
  await saveMenu.click()
  const bar = dialog.getByRole('alert')
  await expect(bar).toContainText('changed on disk while you were editing')
  expect(saves[1].baseHash).toBe('hash-2')
  await bar.getByRole('button', { name: 'Show differences' }).click()
  await expect(dialog.locator('.cm-deletedChunk').filter({ hasText: 'config.limit' })).toHaveCount(1)
  await page.screenshot({ path: 'test-results/source-editor-conflict.png' })
  await bar.getByRole('button', { name: 'Use the file on disk' }).click()
  await expect(bar).toHaveCount(0)
  await expect(editor).toContainText('moving = speed > config.limit')
  await expect(editor).not.toContainText('# mine')
  await expect(dialog.getByRole('status')).toHaveCount(0)

  // Closing the editor keeps unsaved changes; closing the file's tab asks first.
  await editor.click()
  await page.keyboard.type('x')
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(dialog).toBeHidden()
  await prose.getByRole('button', { name: `${file}:2` }).click()
  await page.getByRole('button', { name: `Close ${file.split('/').pop()}`, exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText(`Save your changes to ${file}?`)
  await dialog.getByRole('button', { name: 'Discard' }).click()
  await expect(dialog).toHaveCount(0)
  expect(saves).toHaveLength(2)

  await page.unroute(/\/api\/canvas\/history\?/)
  await page.unroute(/\/api\/files\/[^/]+\/source\?/)
  await page.unroute(/\/api\/files\/[^/]+\/source$/)
})

test('the Note tool draws a sized note or places the default on click, then hands back Select', async () => {
  await page.setViewportSize({ width: 1400, height: 900 })
  // Search stays clear of the buttons beside it.
  const search = await page.getByRole('button', { name: 'Search the project', exact: true }).boundingBox()
  const investigations = await page.locator('.ambio-command-strip__start').boundingBox()
  expect(investigations!.x + investigations!.width).toBeLessThanOrEqual(search!.x)

  const created: { positionX: number; positionY: number; width?: number; height?: number }[] = []
  await page.route(/\/api\/annotations$/, async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    const placement = route.request().postDataJSON()
    created.push(placement)
    await route.fulfill({ json: { id: `placed-note-${created.length}`, workspaceId: 'demo', sheetId: null, kind: 'note',
      body: 'New note', author: 'user', width: 260, height: 180, revision: 1, ...placement } })
  })
  const note = page.getByRole('group', { name: 'Canvas tool' }).getByRole('button', { name: /^Note/ })
  const select = page.getByRole('button', { name: 'Select', exact: true })
  const pane = page.locator('.react-flow__pane')
  const preview = page.locator('.ambio-note-placement-preview')
  const bounds = (await pane.boundingBox())!
  const start = { x: bounds.x + 700, y: bounds.y + 500 }
  await expect.poll(() => page.evaluate(canvasViewportSettled)).toBe(true)
  const camera = () => page.locator('.react-flow__viewport').evaluate(element => {
    const transform = new DOMMatrix(getComputedStyle(element).transform)
    return { zoom: transform.a, x: transform.e, y: transform.f }
  })
  const before = await camera()
  const dragWidth = Math.round(80 * before.zoom)
  const dragHeight = Math.round(52 * before.zoom)
  const end = { x: start.x - dragWidth, y: start.y - dragHeight }
  await note.click()
  await expect(note).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 6 })
  await expect(preview).toBeVisible()
  const width = dragWidth / before.zoom
  const height = dragHeight / before.zoom
  const drawn = (await preview.boundingBox())!
  expect(drawn.x + drawn.width).toBeCloseTo(start.x, 0)
  expect(drawn.y + drawn.height).toBeCloseTo(start.y, 0)
  expect(drawn.width).toBeCloseTo(width * before.zoom, 0)
  expect(drawn.height).toBeCloseTo(height * before.zoom, 0)
  expect(created).toHaveLength(0)
  await page.mouse.up()
  await expect.poll(() => created.length).toBe(1)
  expect(created[0].width).toBeCloseTo(width, 2)
  expect(created[0].height).toBeCloseTo(height, 2)
  expect(created[0].positionX).toBeCloseTo((start.x - bounds.x - before.x) / before.zoom - width, 1)
  expect(created[0].positionY).toBeCloseTo((start.y - bounds.y - before.y) / before.zoom - height, 1)
  expect(await camera()).toEqual(before)
  await expect(preview).toBeHidden()
  await expect(select).toHaveAttribute('aria-pressed', 'true')

  const empty = { x: start.x + 90, y: start.y + 90 }
  await note.click()
  await page.mouse.move(empty.x, empty.y)
  await page.mouse.down()
  await page.mouse.move(empty.x + 90, empty.y + 75, { steps: 4 })
  await expect(preview).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(preview).toBeHidden()
  await page.mouse.up()
  await expect(select).toHaveAttribute('aria-pressed', 'true')
  expect(created).toHaveLength(1)

  await note.click()
  await page.mouse.click(empty.x, empty.y)
  await expect.poll(() => created.length).toBe(2)
  expect(created[1].width).toBeUndefined()
  expect(created[1].height).toBeUndefined()
  await expect(select).toHaveAttribute('aria-pressed', 'true')
  await page.unroute(/\/api\/annotations$/)
})

/** A mapping review whose API runs in a Docker container that Railway deploys. */
async function openHostReview() {
  const proposalBody = {
    id: 'proposal-hosts',
    workspaceId: 'demo',
    currentRevision: 1,
    createdAt: Date.now(),
    round: {
      rationale: 'Services by what runs them.',
      evidenceSummary: '',
      systems: [{
        systemKey: 'api', name: 'Order API', description: 'Serves orders.', parentRefType: 'scope', parentRefId: null,
        hostRefId: 'docker_api', depth: 0, decision: 'pending', fileCount: 1, affectedFileCount: 1,
      }],
      memberships: [{
        id: 'member-api', fileId: 'file_canvas', rootId: 'root_demo', filePath: 'src/renderer/canvas/AmbioCanvas.tsx',
        targetSystemKey: 'api', disposition: 'assign', rationale: '',
      }],
      layouts: [] as Array<Record<string, any>>,
    },
  }
  const saves: Array<Array<Record<string, any>>> = []
  const infraDecisions: Array<[string, string]> = []
  const systemDecisions: Array<[string, string]> = []
  const approvedFrames: Array<Array<Record<string, any>>> = []
  await page.route(/\/api\/architecture-proposals\?workspace=demo/, route => route.fulfill({ json: [{ id: 'proposal-hosts' }] }))
  await page.route(/\/api\/architecture-proposals\/proposal-hosts\?workspace=demo/, route => route.fulfill({ json: proposalBody }))
  await page.route(/\/api\/architecture-proposals\/proposal-hosts\/layouts/, async route => {
    const { layouts } = route.request().postDataJSON() as { layouts: Array<Record<string, any>> }
    saves.push(layouts)
    proposalBody.round.layouts = [
      ...proposalBody.round.layouts.filter(previous => !layouts.some(layout => layout.nodeType === previous.nodeType && layout.nodeKey === previous.nodeKey)),
      ...layouts.map(({ hostRefId: _host, ...layout }) => layout),
    ]
    for (const layout of layouts) {
      const system = proposalBody.round.systems.find(item => layout.nodeType === 'system' && item.systemKey === layout.nodeKey)
      if (system && layout.hostRefId !== undefined) system.hostRefId = layout.hostRefId
    }
    await route.fulfill({ json: proposalBody })
  })
  await page.route(/\/api\/architecture-proposals\/proposal-hosts\/systems\/[^/]+\/decision/, async route => {
    const key = decodeURIComponent(route.request().url().split('/systems/')[1].split('/')[0])
    const { decision, hostFrames } = route.request().postDataJSON() as { decision: string; hostFrames?: Array<Record<string, any>> }
    // Approving a system confirms its host, so it goes before the host does.
    if (decision === 'approved') expect(infraDecisions.some(([, status]) => status === 'confirmed')).toBe(false)
    systemDecisions.push([key, decision])
    approvedFrames.push(hostFrames ?? [])
    const system = proposalBody.round.systems.find(item => item.systemKey === key)
    if (system) system.decision = decision
    await route.fulfill({ json: proposalBody })
  })
  await page.route(/\/api\/infra\/(docker_api|railway)$/, async route => {
    const { status, subtitle } = route.request().postDataJSON() as { status?: string; subtitle?: string }
    infraDecisions.push([route.request().url().split('/api/infra/')[1], status ?? `subtitle: ${subtitle}`])
    await route.fulfill({ json: { ok: true } })
  })
  const contents = [{ id: 'runs_api', workspaceId: 'demo', infraId: 'railway', kind: 'hosts', name: 'api via api', detail: { dir: 'api', via: 'docker/docker#api' }, source: 'parser' }]
  await page.route(/\/api\/infra\?workspace=demo/, route => route.fulfill({ json: { contents, requirements: [], unresolved: [] } }))
  const reviewUrl = new URL(page.url())
  reviewUrl.searchParams.set('review', '1')
  await page.goto(reviewUrl.toString())
  await expect(page.getByRole('heading', { name: 'Review the architecture your agent found' })).toBeVisible()
  await page.evaluate(() => {
    const host = (id: string, name: string, service: string, instance?: string) => ({
      id, workspaceId: 'demo', name, infraType: '', category: 'platform', provider: '', service, subtype: '',
      status: 'proposed', detectedBy: instance ? { instance } : {}, positionX: 0, positionY: 0,
    })
    ;(window as any).__ambioGraphStore.setState({ infraNodes: [host('docker_api', 'API container', 'docker/docker', 'api'), host('railway', 'Railway', 'railway/railway')] })
  })
  const canvas = page.locator('.ambio-review__canvas')
  const done = async () => {
    for (const pattern of [/\/api\/architecture-proposals\?workspace=demo/, /\/api\/architecture-proposals\/proposal-hosts\?workspace=demo/,
      /\/api\/architecture-proposals\/proposal-hosts\/layouts/, /\/api\/architecture-proposals\/proposal-hosts\/systems\/[^/]+\/decision/,
      /\/api\/infra\/(docker_api|railway)$/, /\/api\/infra\?workspace=demo/]) await page.unroute(pattern)
  }
  return {
    proposalBody, saves, infraDecisions, systemDecisions, approvedFrames, done,
    panel: page.getByRole('complementary', { name: 'Proposed architecture' }),
    // Hosting frames are drawn exactly as systems are.
    container: canvas.locator('.react-flow__node-system[data-id="docker_api"]'),
    railway: canvas.locator('.react-flow__node-system[data-id="railway"]'),
    api: canvas.locator('.react-flow__node-system[data-id="proposal:proposal-hosts:api"]'),
  }
}

const insideBox = async (inner: Locator, outer: Locator) => {
  const a = await inner.boundingBox()
  const b = await outer.boundingBox()
  return !!a && !!b && a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width + 1 && a.y + a.height <= b.y + b.height + 1
}

test('a mapping review shows systems inside the hosts the agent chose, and dropping one out clears its host', async () => {
  const { panel, container, railway, api, saves, done, proposalBody } = await openHostReview()
  await expect(railway).toBeVisible()
  // The list matches the canvas: Railway holds the container, which holds
  // the API, all folded at first.
  await expect(panel.locator('.ambio-proposal__item[data-kind="host"] .ambio-proposal__name').filter({ hasText: 'Railway' })).toBeVisible()
  await expect(panel.locator('.ambio-proposal__item[data-kind="host"] .ambio-proposal__name').filter({ hasText: 'API container' })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Expand Railway' }).click()
  await panel.getByRole('button', { name: 'Expand API container' }).click()
  // Choosing the system in the list brings the camera to it.
  await panel.getByText('Order API', { exact: true }).click()
  await expect(container).toBeVisible()
  await expect(api).toBeVisible()
  await expect.poll(() => insideBox(api, container)).toBe(true)
  await expect.poll(() => insideBox(container, railway)).toBe(true)
  // The first layout save keeps the host. It names docker_api when the host
  // frames were drawn before it, and says nothing about hosts when it came
  // first (see translateLayouts); either way no save takes the API out.
  await expect.poll(() => saves.flat().some(layout => layout.nodeKey === 'api')).toBe(true)
  expect(saves.flat().some(layout => layout.nodeKey === 'api' && layout.hostRefId === '')).toBe(false)
  expect(proposalBody.round.systems.find(system => system.systemKey === 'api')?.hostRefId).toBe('docker_api')

  // The depth and fit controls are beside the minimap here, as on the Floor.
  const viewControls = page.locator('.ambio-review__canvas').getByRole('group', { name: 'Canvas view' })
  await expect(viewControls.getByRole('button', { name: 'Fit view' })).toBeVisible()
  // A host frame is moved like a system: dragging it moves the frame, not the camera.
  const reviewViewport = page.locator('.ambio-review__canvas .react-flow__viewport')
  const zoomedInTransform = await reviewViewport.getAttribute('style')
  await viewControls.getByRole('button', { name: 'Fit view' }).click()
  await expect.poll(() => reviewViewport.getAttribute('style')).not.toBe(zoomedInTransform)
  const placed = () => railway.evaluate(node => (node as HTMLElement).style.transform)
  await expect.poll(async () => (await railway.boundingBox())?.width ?? 0).toBeLessThan(700)
  const frameAt = await placed()
  const grip = await railway.boundingBox()
  await page.mouse.move(grip!.x + 12, grip!.y + 12)
  await page.mouse.down()
  await page.mouse.move(grip!.x + 72, grip!.y + 52, { steps: 6 })
  await page.mouse.move(grip!.x + 132, grip!.y + 92, { steps: 6 })
  await page.mouse.up()
  await expect.poll(placed).not.toBe(frameAt)
  await expect.poll(() => insideBox(api, container)).toBe(true)
  // Back to the system, at the zoom the list brings it to.
  await panel.getByText('Railway', { exact: true }).click()
  await panel.getByText('Order API', { exact: true }).click()
  await expect.poll(async () => (await api.boundingBox())?.width ?? 0).toBeGreaterThan(120)

  // The reviewer takes the API out of every host: its host is cleared, and
  // with nothing left to hold, the frames go.
  const from = await api.boundingBox()
  const frame = await railway.boundingBox()
  expect(from && frame).toBeTruthy()
  await page.mouse.move(from!.x + 20, from!.y + 10)
  await page.mouse.down()
  await page.mouse.move(frame!.x + frame!.width + 300, frame!.y + 40, { steps: 12 })
  await page.mouse.up()
  await expect.poll(() => saves.flat().some(layout => layout.nodeKey === 'api' && layout.hostRefId === '')).toBe(true)
  await expect(container).toHaveCount(0)
  await expect(railway).toHaveCount(0)
  await expect(panel.locator('.ambio-proposal__item[data-kind="host"] .ambio-proposal__name').filter({ hasText: 'Railway' })).toHaveCount(0)
  await done()
})

test('hosts are reviewed in the list: dismissing one keeps what it ran, keeping one approves it', async () => {
  const { panel, container, railway, api, infraDecisions, systemDecisions, approvedFrames, done } = await openHostReview()
  await expect(railway).toBeVisible()
  await panel.getByRole('button', { name: 'Dismiss Railway' }).click()
  await expect.poll(() => infraDecisions).toEqual([['railway', 'dismissed']])
  // The container and its API stay; only the frame around them goes.
  await expect(railway).toHaveCount(0)
  await expect(panel.locator('.ambio-proposal__item[data-kind="host"] .ambio-proposal__name').filter({ hasText: 'Railway' })).toHaveCount(0)
  await expect(panel.locator('.ambio-proposal__item[data-kind="host"] .ambio-proposal__name').filter({ hasText: 'API container' })).toBeVisible()
  await panel.getByRole('button', { name: 'Expand API container' }).click()
  await panel.getByText('Order API', { exact: true }).click()
  await expect.poll(() => insideBox(api, container)).toBe(true)

  await panel.getByRole('button', { name: 'Keep API container' }).click()
  await expect.poll(() => infraDecisions).toEqual([['railway', 'dismissed'], ['docker_api', 'confirmed']])
  await expect.poll(() => systemDecisions).toEqual([['api', 'approved']])
  // The approval carries the frame on screen, which archd saves with the system.
  expect(approvedFrames[0]).toEqual([expect.objectContaining({ hostId: 'docker_api', parentHostId: '' })])
  expect(approvedFrames[0][0].width).toBeGreaterThan(0)
  await expect(panel.locator('.ambio-proposal__item[data-kind="host"]').getByText('✓ Kept')).toBeVisible()
  await expect(panel.locator('.ambio-proposal__item[data-kind="system"]').getByText('✓ Approved')).toBeVisible()

  // The list only reads: no host tag, no prompt to name a host, no key hints.
  // A host's subtitle is set by the agent or in the inspector on the canvas.
  await expect(panel.locator('.ambio-proposal__kind')).toHaveCount(0)
  await expect(panel.getByText('add a subtitle')).toHaveCount(0)
  await expect(panel.getByRole('button', { name: /^Rename / })).toHaveCount(0)
  await expect(panel.locator('.ambio-proposal__footer')).toHaveCount(0)
  // A row inside a host carries a line for each level it sits in.
  await expect(panel.locator('.ambio-proposal__item[data-kind="system"] .ambio-proposal__guide')).toHaveCount(1)
  await done()
})
