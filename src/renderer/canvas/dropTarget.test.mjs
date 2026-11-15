import assert from 'node:assert/strict'
import test from 'node:test'
import { dropFrameAt } from './dropTarget.ts'

const outer = { id: 'model-evaluation', x: 0, y: 0, width: 800, height: 400 }
const inner = { id: 'score-benchmark', x: 20, y: 40, width: 380, height: 320 }
const deepest = { id: 'metrics', x: 40, y: 80, width: 120, height: 80 }

test('a drop lands in the smallest frame under the cursor', () => {
  assert.equal(dropFrameAt([outer, inner, deepest], { x: 100, y: 100 }), 'metrics')
  assert.equal(dropFrameAt([outer, inner, deepest], { x: 300, y: 300 }), 'score-benchmark')
  assert.equal(dropFrameAt([outer, inner, deepest], { x: 700, y: 100 }), 'model-evaluation')
  assert.equal(dropFrameAt([outer, inner, deepest], { x: 900, y: 100 }), null)
})

test('a frame folded away inside a closed system is not a target', () => {
  const closed = [outer, { ...inner, hidden: true }, { ...deepest, hidden: true }]
  assert.equal(dropFrameAt(closed, { x: 100, y: 100 }), 'model-evaluation')
  // One level shown: its systems take the drop, what they hold does not.
  const oneLevel = [outer, inner, { ...deepest, hidden: true }]
  assert.equal(dropFrameAt(oneLevel, { x: 100, y: 100 }), 'score-benchmark')
})
