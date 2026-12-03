import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const bundled = await build({
  entryPoints: [fileURLToPath(new URL('./ConnectorLogo.tsx', import.meta.url))],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  packages: 'external',
  loader: { '.svg': 'dataurl' },
})

function loadConnectorLogo(mockImage) {
  const module = { exports: {} }
  const require = createRequire(import.meta.url)
  const previousImage = globalThis.Image
  if (mockImage) globalThis.Image = mockImage
  try {
    new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(
      name => (name === 'react' ? React : require(name)),
      module,
      module.exports,
    )
    return module.exports
  } finally {
    if (previousImage === undefined) delete globalThis.Image
    else globalThis.Image = previousImage
  }
}

test('renders connector logos with inline svg data urls and synchronous decoding', () => {
  const { ConnectorLogo } = loadConnectorLogo()
  const claudeHtml = renderToStaticMarkup(React.createElement(ConnectorLogo, { clientId: 'claude-code' }))
  assert.match(claudeHtml, /<img class="ambio-choose__logo" src="data:image\/svg\+xml/)
  assert.match(claudeHtml, /decoding="sync"/)
  assert.match(claudeHtml, /loading="eager"/)

  const antigravityHtml = renderToStaticMarkup(React.createElement(ConnectorLogo, { clientId: 'antigravity-cli' }))
  assert.match(antigravityHtml, /<img class="ambio-choose__logo" src="data:image\/svg\+xml/)

  const fallbackHtml = renderToStaticMarkup(React.createElement(ConnectorLogo, { clientId: 'unknown-client' }))
  assert.match(fallbackHtml, /<span class="ambio-choose__logo" aria-hidden="true">◇<\/span>/)
})

test('preloads unique connector and Ambio logos once when Image is available', () => {
  const created = []
  class FakeImage {
    constructor() {
      this.decoding = ''
      this.src = ''
      this.decodeCalls = 0
      created.push(this)
    }
    decode() {
      this.decodeCalls += 1
      return Promise.resolve()
    }
  }

  const { preloadConnectorLogos } = loadConnectorLogo(FakeImage)
  const initialCount = created.length
  assert.equal(initialCount, 14)
  assert.ok(created.every(img => img.decoding === 'sync' && img.src.startsWith('data:image/svg+xml') && img.decodeCalls === 1))
  assert.equal(new Set(created.map(img => img.src)).size, initialCount)

  preloadConnectorLogos()
  assert.equal(created.length, initialCount)
})
