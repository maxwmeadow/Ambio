import assert from 'node:assert/strict'
import test from 'node:test'
import { fitImage, placeImage, wheelZoom, zoomImage } from './imageView.ts'

const stage = { width: 1000, height: 600 }

test('an image opens whole and in the middle, whatever its shape, and a small one at its own size', () => {
  assert.deepEqual(fitImage({ width: 1200, height: 1200 }, stage), { zoom: 0.5, x: 200, y: 0 })
  assert.deepEqual(fitImage({ width: 4000, height: 1000 }, stage), { zoom: 0.25, x: 0, y: 175 })
  assert.deepEqual(fitImage({ width: 100, height: 100 }, stage), { zoom: 1, x: 450, y: 250 })
})

test('zooming keeps the spot under the pointer, and stops at the whole image and at the limit', () => {
  const image = { width: 2000, height: 1200 }
  const fitted = fitImage(image, stage)
  const point = { x: 700, y: 200 }
  const near = zoomImage(fitted, 1, point, image, stage)
  assert.equal(near.zoom, 1)
  assert.equal((point.x - near.x) / near.zoom, (point.x - fitted.x) / fitted.zoom)
  assert.equal((point.y - near.y) / near.zoom, (point.y - fitted.y) / fitted.zoom)
  assert.deepEqual(zoomImage(near, 0.01, point, image, stage), fitted)
  assert.equal(zoomImage(near, 100, point, image, stage).zoom, 8)
})

test('a zoomed image moves until its edge meets the viewer', () => {
  const image = { width: 2000, height: 500 }
  assert.deepEqual(placeImage({ zoom: 1, x: 80, y: -40 }, image, stage), { zoom: 1, x: 0, y: 50 })
  assert.deepEqual(placeImage({ zoom: 1, x: -5000, y: 0 }, image, stage), { zoom: 1, x: -1000, y: 50 })
})

test('scrolling up zooms in, and one large event never jumps far', () => {
  assert.ok(wheelZoom({ deltaY: -100, deltaMode: 0, ctrlKey: false }) > 1.1)
  assert.ok(wheelZoom({ deltaY: 100, deltaMode: 0, ctrlKey: false }) < 0.9)
  assert.ok(wheelZoom({ deltaY: -5000, deltaMode: 0, ctrlKey: false }) < 1.3)
})
