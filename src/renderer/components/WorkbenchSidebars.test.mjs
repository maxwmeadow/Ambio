import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import React from 'react'

const bundled = await build({
  entryPoints: [fileURLToPath(new URL('./WorkbenchSidebars.tsx', import.meta.url))],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  packages: 'external',
})

const module = { exports: {} }
const require = createRequire(import.meta.url)
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
  name => (name === 'react' ? React : require(name)),
  module,
  module.exports,
)

const { MIN_WORKSPACE_WIDTH, fitSidebarLayout, openSidebar, closeSidebar, restoreMapLayout, resizeSidebar, widthBudget } = module.exports

test('widthBudget reserves workspace room for Map, Code explorer, and Review Changes', () => {
  assert.deepEqual(widthBudget(900, MIN_WORKSPACE_WIDTH), { min: { agent: 360, terminal: 180, browser: 320 }, max: 640 })
  assert.deepEqual(widthBudget(460, MIN_WORKSPACE_WIDTH), { min: { agent: 153, terminal: 76, browser: 136 }, max: 230 })

  // In Code view with Systems/Files (530) or Review Changes (580), sidebars stop before squishing/covering them.
  assert.equal(widthBudget(1440, 530).max, 910)
  assert.equal(widthBudget(1440, 580).max, 860)
  assert.equal(widthBudget(1600, 580).max, 1020)
})

test('fitSidebarLayout clamps wide sidebars for Code view without losing preferred widths', () => {
  let layout = {
    order: ['agent', 'terminal'],
    open: [],
    terminalMounted: false, mapCollapsed: false,
    windowWidth: 1440,
    minWorkspace: MIN_WORKSPACE_WIDTH,
    widths: { agent: 560, terminal: 560 },
    preferred: { agent: 560, terminal: 560 },
  }
  layout = openSidebar(layout, 'agent')
  layout = openSidebar(layout, 'terminal')
  assert.equal(layout.widths.agent + layout.widths.terminal, 1120)

  const inCodeReview = fitSidebarLayout(layout, 1440, 580)
  assert.ok(inCodeReview.widths.agent + inCodeReview.widths.terminal <= 860)
  assert.ok(1440 - (inCodeReview.widths.agent + inCodeReview.widths.terminal) >= 580)
  assert.deepEqual(inCodeReview.preferred, { agent: 560, terminal: 560 })
  assert.deepEqual(inCodeReview.order, layout.order)

  const backOnMap = fitSidebarLayout(inCodeReview, 1440, MIN_WORKSPACE_WIDTH)
  assert.deepEqual(backOnMap.widths, { agent: 560, terminal: 560 })
})

function workspace() {
  const preferred = { agent: 560, terminal: 400 }
  return {
    windowWidth: 1440, minWorkspace: MIN_WORKSPACE_WIDTH, order: ['agent', 'terminal'],
    open: [], widths: preferred, preferred, mapCollapsed: false, terminalMounted: false,
  }
}

for (const first of ['agent', 'terminal']) {
  const second = first === 'agent' ? 'terminal' : 'agent'
  test(`${first} collapses Map, splits the remaining space and restores the preferred widths`, () => {
    const original = openSidebar(workspace(), first)
    const collapsed = resizeSidebar(original, first, 1430)
    assert.equal(collapsed.widths[first], 1440)
    assert.deepEqual(collapsed.preferred, original.preferred)
    const both = openSidebar(collapsed, second)
    const split = resizeSidebar(both, second, 650)
    assert.equal(split.widths[second], 650)
    assert.equal(split.widths[first], 1440 - 650)
    const wider = fitSidebarLayout(split, 1920, MIN_WORKSPACE_WIDTH)
    assert.equal(wider.widths[first] + wider.widths[second], 1920)
    assert.equal(wider.widths[second], 650)
    const restored = restoreMapLayout(wider)
    assert.equal(restored.mapCollapsed, false)
    assert.deepEqual(restored.widths, original.preferred)
    const single = closeSidebar(split, first)
    assert.equal(single.widths[second], 1440)
    assert.equal(closeSidebar(single, second).mapCollapsed, false)
    const code = fitSidebarLayout(split, 1440, 580)
    assert.equal(code.mapCollapsed, false)
    assert.ok(code.widths[first] + code.widths[second] <= 860)
    assert.equal(resizeSidebar(code, first, 1440).mapCollapsed, false)
  })
}

test('pulling the edge back still reveals Map with a minimum-width leading panel', () => {
  const both = openSidebar(openSidebar(workspace(), 'agent'), 'terminal')
  const collapsed = resizeSidebar(both, 'agent', 1050)
  const narrow = resizeSidebar(collapsed, 'terminal', 1300)
  assert.equal(narrow.widths.agent, 360)
  const restored = resizeSidebar(narrow, 'agent', 360 - 300)
  assert.equal(restored.mapCollapsed, false)
  assert.equal(restored.widths.agent, 360)
  assert.equal(1440 - restored.widths.agent - restored.widths.terminal, 300)
  const normal = resizeSidebar(both, 'agent', 10)
  assert.equal(normal.widths.terminal, both.widths.terminal)
  assert.equal(normal.widths.agent, 360)
})

function threePanels() {
  const preferred = { agent: 560, terminal: 400, browser: 640 }
  return {
    windowWidth: 1600, minWorkspace: MIN_WORKSPACE_WIDTH, order: ['agent', 'terminal', 'browser'],
    open: [], widths: preferred, preferred, mapCollapsed: false, terminalMounted: false, browserMounted: false,
  }
}

test('a third panel opens on the right and squeezes the panel beside the map first', () => {
  let layout = openSidebar(openSidebar(threePanels(), 'agent'), 'terminal')
  layout = openSidebar(layout, 'browser')
  assert.deepEqual(layout.open, ['agent', 'terminal', 'browser'])
  assert.deepEqual(layout.order, ['agent', 'terminal', 'browser'])
  assert.equal(layout.browserMounted, true)
  const { min, max } = widthBudget(1600, MIN_WORKSPACE_WIDTH, layout.open)
  const total = layout.widths.agent + layout.widths.terminal + layout.widths.browser
  assert.ok(total <= max)
  assert.equal(layout.widths.terminal, 400)
  assert.ok(layout.widths.agent >= min.agent && layout.widths.browser >= min.browser)
  assert.deepEqual(layout.preferred, threePanels().preferred)

  // Reopening a panel moves it to the right end.
  const moved = openSidebar(closeSidebar(layout, 'agent'), 'agent')
  assert.deepEqual(moved.open, ['terminal', 'browser', 'agent'])
  assert.deepEqual(moved.order, ['terminal', 'browser', 'agent'])
})

test('three panels share the window and keep their widths when one closes', () => {
  let layout = openSidebar(openSidebar(openSidebar(threePanels(), 'agent'), 'terminal'), 'browser')
  const collapsed = resizeSidebar(layout, 'agent', 1590)
  assert.equal(collapsed.mapCollapsed, true)
  const total = panels => panels.reduce((sum, item) => sum + collapsed.widths[item], 0)
  assert.equal(total(collapsed.open), 1600)

  const wideBrowser = resizeSidebar(collapsed, 'browser', 800)
  assert.equal(wideBrowser.widths.browser, 800)
  assert.equal(wideBrowser.widths.terminal, collapsed.widths.terminal)
  assert.equal(wideBrowser.widths.agent, 1600 - 800 - collapsed.widths.terminal)

  // Too wide for everyone: the browser gives way only down to the others' minimums.
  const huge = resizeSidebar(wideBrowser, 'browser', 1590)
  const { min } = widthBudget(1600, MIN_WORKSPACE_WIDTH, huge.open)
  assert.equal(huge.widths.agent, min.agent)
  assert.equal(huge.widths.terminal, min.terminal)
  assert.equal(huge.widths.browser, 1600 - min.agent - min.terminal)

  const closed = closeSidebar(wideBrowser, 'terminal')
  assert.equal(closed.widths.browser, 800)
  assert.equal(closed.widths.agent + closed.widths.browser, 1600)

  const restored = restoreMapLayout(wideBrowser)
  assert.equal(restored.mapCollapsed, false)
  assert.deepEqual(restored.open, ['agent', 'terminal', 'browser'])
})

test('opening the drawer takes its room from the panels, and closing it gives the room back', () => {
  const wide = resizeSidebar(openSidebar(workspace(), 'agent'), 'agent', 1430)
  const beside = fitSidebarLayout(wide, 1440 - 250, MIN_WORKSPACE_WIDTH)
  assert.equal(beside.mapCollapsed, true, 'the map stays tucked away')
  assert.equal(beside.widths.agent, 1190)
  assert.equal(fitSidebarLayout(beside, 1440, MIN_WORKSPACE_WIDTH).widths.agent, 1440)
  // Beside the map, the map keeps its least width whatever the drawer takes.
  const small = fitSidebarLayout(openSidebar(workspace(), 'agent'), 1000 - 250, MIN_WORKSPACE_WIDTH)
  assert.ok(750 - small.widths.agent >= MIN_WORKSPACE_WIDTH)
  assert.equal(fitSidebarLayout(small, 1000, MIN_WORKSPACE_WIDTH).widths.agent, 560)
})
