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

const { MIN_WORKSPACE_WIDTH, fitSidebarLayout, openSidebar, widthBudget } = module.exports

test('widthBudget reserves workspace room for Map, Code explorer, and Review Changes', () => {
  assert.deepEqual(widthBudget(900, MIN_WORKSPACE_WIDTH), { min: { agent: 360, terminal: 180 }, max: 640 })
  assert.deepEqual(widthBudget(460, MIN_WORKSPACE_WIDTH), { min: { agent: 153, terminal: 76 }, max: 230 })

  // In Code view with Systems/Files (530) or Review Changes (580), sidebars stop before squishing/covering them.
  assert.equal(widthBudget(1440, 530).max, 910)
  assert.equal(widthBudget(1440, 580).max, 860)
  assert.equal(widthBudget(1600, 580).max, 1020)
})

test('fitSidebarLayout clamps wide sidebars for Code view without losing preferred widths', () => {
  let layout = {
    order: ['agent', 'terminal'],
    open: [],
    terminalMounted: false,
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
