import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chooseClosestLivingBoundaryAnchors,
  chooseLivingAnchorPair,
  livingAnchorPoint,
} from './livingEdgeGeometry.ts'

const rect = (x, y, width = 100, height = 80) => ({ x, y, width, height })

test('living anchors use opposing nearest horizontal faces in both directions', () => {
  assert.deepEqual(chooseLivingAnchorPair(rect(0, 0), rect(300, 0)), {
    sourceSide: 'right',
    targetSide: 'left',
    sourceHandle: 'source-right',
    targetHandle: 'target-left',
  })
  assert.deepEqual(chooseLivingAnchorPair(rect(300, 0), rect(0, 0)), {
    sourceSide: 'left',
    targetSide: 'right',
    sourceHandle: 'source-left',
    targetHandle: 'target-right',
  })
})

test('living anchors use opposing nearest vertical faces in both directions', () => {
  assert.deepEqual(chooseLivingAnchorPair(rect(0, 0), rect(0, 300)), {
    sourceSide: 'bottom',
    targetSide: 'top',
    sourceHandle: 'source-bottom',
    targetHandle: 'target-top',
  })
  assert.deepEqual(chooseLivingAnchorPair(rect(0, 300), rect(0, 0)), {
    sourceSide: 'top',
    targetSide: 'bottom',
    sourceHandle: 'source-top',
    targetHandle: 'target-bottom',
  })
})

test('living anchor points land on the exact selected face', () => {
  const target = rect(20, 40, 100, 80)
  assert.deepEqual(livingAnchorPoint(target, 'top'), { x: 70, y: 40 })
  assert.deepEqual(livingAnchorPoint(target, 'right'), { x: 120, y: 80 })
  assert.deepEqual(livingAnchorPoint(target, 'bottom'), { x: 70, y: 120 })
  assert.deepEqual(livingAnchorPoint(target, 'left'), { x: 20, y: 80 })
})

test('traces stop at the nearest overlapping span of offset nodes', () => {
  assert.deepEqual(
    chooseClosestLivingBoundaryAnchors(
      rect(0, 0, 100, 100),
      rect(220, 40, 100, 100),
    ),
    {
      sourceSide: 'right',
      targetSide: 'left',
      sourceHandle: 'source-right',
      targetHandle: 'target-left',
      source: { x: 100, y: 70 },
      target: { x: 220, y: 70 },
    },
  )
})

test('traces use the nearest corners for diagonal nodes', () => {
  assert.deepEqual(
    chooseClosestLivingBoundaryAnchors(
      rect(0, 0, 100, 80),
      rect(220, 180, 100, 80),
    ),
    {
      sourceSide: 'right',
      targetSide: 'left',
      sourceHandle: 'source-right',
      targetHandle: 'target-left',
      source: { x: 100, y: 80 },
      target: { x: 220, y: 180 },
    },
  )
})

test('closest living anchors never land inside either node', () => {
  const source = rect(300, 100, 160, 120)
  const target = rect(20, 130, 100, 60)
  const anchors = chooseClosestLivingBoundaryAnchors(source, target)

  assert.equal(anchors.source.x, source.x)
  assert.equal(anchors.target.x, target.x + target.width)
  assert.equal(anchors.source.y, 160)
  assert.equal(anchors.target.y, 160)
})
