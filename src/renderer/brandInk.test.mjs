import assert from 'node:assert/strict'
import test from 'node:test'
import { brandInk, liftForDark } from './brandInk.ts'

test('a black brand without a dark colour is lifted until it reads on dark stock', () => {
  const lifted = liftForDark('#000000')
  assert.notEqual(lifted, '#000000')
  assert.equal(brandInk({ color: '#000000' }), `light-dark(#000000, ${lifted})`)
})

test('a registry dark colour wins over the computed lift', () => {
  assert.equal(brandInk({ color: '#000000', darkColor: '#FFFFFF' }), 'light-dark(#000000, #FFFFFF)')
})

test('a brand that already reads on dark stock keeps its colour in both themes', () => {
  assert.equal(brandInk({ color: '#FF9900' }), '#FF9900')
})

test('colours that are not hex pass through', () => {
  assert.equal(brandInk({ color: 'var(--infra-accent)' }), 'var(--infra-accent)')
})
