import assert from 'node:assert/strict'
import test from 'node:test'
import { minimapScene, minimapView, minimapWidth } from './minimapGeometry.ts'

test('minimap resolves admitted marks through canonical absolute geometry, skipping hidden nodes', () => {
  const nodes = [
    { id: 'parent', hidden: true, data: {} },
    { id: 'file', type: 'file', data: {}, selected: true },
    { id: 'infra', type: 'infra', data: { color: '#123456' } },
    { id: 'pending', data: {} },
    ...Array.from({ length: 100000 }, (_, i) => ({ id: `off-${i}`, hidden: true, data: {} })),
  ]
  const calls = []
  const scene = minimapScene(nodes, id => {
    calls.push(id)
    return id === 'pending' ? undefined : { x: id === 'file' ? 120 : -40, y: 60, width: 100, height: 50 }
  })
  assert.deepEqual(calls, ['file', 'infra', 'pending'])
  assert.deepEqual(scene.bounds, { x: -40, y: 60, width: 260, height: 50 })
  assert.equal(scene.rects[0].selected, true)
  assert.equal(scene.rects[0].color, '#6C757D')
  assert.equal(scene.rects[1].color, '#123456')
  assert.equal(scene.rects.length, 2)
})

test('minimap fits nodes plus camera with five-unit padding', () => {
  const view = minimapView({ x: -100, y: -50, width: 200, height: 100 }, { x: 0, y: 0, width: 300, height: 200 }, 160)
  assert.deepEqual(view, { x: -112.5, y: -62.5, width: 425, height: 275, offset: 12.5, panelWidth: 160 })
  assert.deepEqual(minimapView(null, { x: 50, y: 60, width: 160, height: 100 }, 160),
    { x: 45, y: 55, width: 170, height: 110, offset: 5, panelWidth: 160 })
})

test('minimap takes the shape of the map on screen, within a usable width', () => {
  assert.equal(minimapWidth({ width: 1200, height: 800 }), 150)
  assert.equal(minimapWidth({ width: 600, height: 800 }), 75)
  assert.equal(minimapWidth({ width: 3000, height: 800 }), 200)
  assert.equal(minimapWidth({ width: 300, height: 900 }), 56)
  assert.equal(minimapWidth({ width: 0, height: 0 }), 160)
  // A view alone fills it, with nothing but the margin beside it.
  const viewport = { x: 0, y: 0, width: 600, height: 800 }
  const view = minimapView(null, viewport, minimapWidth(viewport))
  assert.equal(view.width - viewport.width, view.offset * 2)
  assert.equal(view.height - viewport.height, view.offset * 2)
})
