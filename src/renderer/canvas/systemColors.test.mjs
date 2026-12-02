import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CURATED_SYSTEM_COLORS,
  MAX_COLOR_HISTORY,
  SYSTEM_PALETTE,
  hsvToRgb,
  loadColorHistory,
  normalizeHexColor,
  rememberCustomColor,
  resolveSystemColor,
  rgbToHex,
  rgbToHsv,
} from './systemColors.ts'

test('normalizeHexColor normalizes 3-digit and 6-digit hex and rejects invalid values', () => {
  assert.equal(normalizeHexColor('#3AF'), '#33aaff')
  assert.equal(normalizeHexColor('  #3B6EA5 '), '#3b6ea5')
  assert.equal(normalizeHexColor('3b6ea5'), '#3b6ea5')
  assert.equal(normalizeHexColor(''), null)
  assert.equal(normalizeHexColor(null), null)
  assert.equal(normalizeHexColor('not-a-color'), null)
  assert.equal(normalizeHexColor('#12345'), null)
})

test('hsvToRgb and rgbToHsv round-trip saturated colors cleanly', () => {
  const original = { r: 59, g: 110, b: 165 }
  const hsv = rgbToHsv(original.r, original.g, original.b)
  const back = hsvToRgb(hsv.h, hsv.s, hsv.v)
  assert.ok(Math.abs(back.r - original.r) <= 1)
  assert.ok(Math.abs(back.g - original.g) <= 1)
  assert.ok(Math.abs(back.b - original.b) <= 1)
  assert.equal(rgbToHex(back.r, back.g, back.b), '#3b6ea5')
})

test('resolveSystemColor handles explicit tints, tonal inheritance, overrides, and depth fallbacks', () => {
  const systems = new Map([
    ['billing', { id: 'billing', parentId: null, color: '#3b6ea5' }],
    ['stripe', { id: 'stripe', parentId: 'billing', color: null }],
    ['webhook', { id: 'webhook', parentId: 'stripe', color: null }],
    ['override', { id: 'override', parentId: 'billing', color: '#b0513c' }],
    ['storage', { id: 'storage', parentId: null, color: null }],
    ['storage-child', { id: 'storage-child', parentId: 'storage', color: null }],
  ])

  const billing = resolveSystemColor('billing', systems, 0)
  assert.deepEqual(billing, {
    color: '#3b6ea5',
    colorRgb: '59, 110, 165',
    hasCustomTint: true,
    inherited: false,
    tintPercent: 15,
  })

  const stripe = resolveSystemColor('stripe', systems, 1)
  assert.deepEqual(stripe, {
    color: '#3b6ea5',
    colorRgb: '59, 110, 165',
    hasCustomTint: true,
    inherited: true,
    tintPercent: 22,
  })

  const webhook = resolveSystemColor('webhook', systems, 2)
  assert.equal(webhook.tintPercent, 26)
  assert.equal(webhook.inherited, true)

  const override = resolveSystemColor('override', systems, 1)
  assert.equal(override.color, '#b0513c')
  assert.equal(override.inherited, false)
  assert.equal(override.tintPercent, 15)

  const storage = resolveSystemColor('storage', systems, 0)
  assert.equal(storage.color, SYSTEM_PALETTE[0])
  assert.equal(storage.hasCustomTint, false)
  assert.equal(storage.tintPercent, 0)

  const storageChild = resolveSystemColor('storage-child', systems, 1)
  assert.equal(storageChild.color, SYSTEM_PALETTE[1])
  assert.equal(storageChild.hasCustomTint, false)
})

test('rememberCustomColor deduplicates, excludes curated swatches, and caps history', () => {
  const previous = globalThis.localStorage
  const store = new Map()
  globalThis.localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key),
    clear: () => store.clear(),
  }
  try {
    assert.deepEqual(rememberCustomColor(CURATED_SYSTEM_COLORS[0].hex), [])
    for (let i = 0; i < MAX_COLOR_HISTORY + 3; i += 1) {
      rememberCustomColor(`#10203${i.toString(16)}`)
    }
    const history = loadColorHistory()
    assert.equal(history.length, MAX_COLOR_HISTORY)
    assert.equal(history[0], '#10203a')

    rememberCustomColor('#102035')
    assert.equal(loadColorHistory()[0], '#102035')
    assert.equal(loadColorHistory().length, MAX_COLOR_HISTORY)
  } finally {
    if (previous === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previous
  }
})
