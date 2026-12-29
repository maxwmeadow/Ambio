import assert from 'node:assert/strict'
import test from 'node:test'
import { onPixel } from './pixelSnap.ts'

test('what is drawn over the map lands on the screen\u2019s pixels, wherever its layer starts', () => {
  for (const density of [1, 1.25, 1.5, 2]) for (const origin of [0, 48.4]) for (const value of [10.3, -7.77, 512.5]) {
    const at = onPixel(value, origin, density), device = (at + origin) * density
    assert.ok(Math.abs(device - Math.round(device)) < 1e-6)
    assert.ok(Math.abs(at - value) <= 0.5 / density + 1e-9)
  }
})
