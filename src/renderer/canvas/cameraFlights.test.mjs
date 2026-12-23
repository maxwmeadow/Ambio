import assert from 'node:assert/strict'
import test from 'node:test'
import { endingFlights } from './cameraFlights.ts'

const at = { x: 0, y: 0, zoom: 1 }
const never = new Promise(() => {})

test('a flight cut short ends when its time is up', async () => {
  const fly = endingFlights(() => never)
  const started = performance.now()
  await fly(at, { duration: 40 })
  assert.ok(performance.now() - started >= 40)
})

test('a replaced flight ends with the one that replaced it, not before', async () => {
  let land
  const fly = endingFlights((_viewport, options) => options.duration === 20 ? never : new Promise(resolve => { land = resolve }))
  let first = false
  const replaced = fly(at, { duration: 20 }).then(() => { first = true })
  const newer = fly(at, { duration: 5000 })
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.equal(first, false)
  land()
  await Promise.all([replaced, newer])
})

test('a move without a flight passes straight through', async () => {
  const fly = endingFlights(async viewport => viewport)
  assert.deepEqual(await fly(at), at)
})
