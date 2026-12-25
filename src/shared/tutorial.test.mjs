import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { COMMANDS } from './appMenu.ts'
import { TOUR_CHAPTERS, TOUR_STOPS, clampStop, fillShortcuts, shortcutPlaceholders } from './tutorial.ts'

test('every stop has a unique id, a title and short text', () => {
  const ids = new Set()
  for (const stop of TOUR_STOPS) {
    assert.ok(!ids.has(stop.id), `duplicate stop ${stop.id}`)
    ids.add(stop.id)
    assert.ok(stop.title.length > 0)
    assert.ok(stop.body.length >= 1 && stop.body.length <= 3, `${stop.id} has ${stop.body.length} paragraphs`)
    for (const paragraph of stop.body) assert.ok(paragraph.length <= 260, `${stop.id} paragraph is too long`)
  }
})

test('the tour text never uses the middle dot as a separator', () => {
  for (const stop of TOUR_STOPS) {
    for (const text of [stop.title, ...stop.body]) assert.ok(!text.includes('·'), stop.id)
  }
})

test('every shortcut placeholder names a command that has a shortcut', () => {
  for (const stop of TOUR_STOPS) {
    for (const id of stop.body.flatMap(shortcutPlaceholders)) {
      assert.ok(COMMANDS[id], `${stop.id} names unknown command ${id}`)
      assert.ok(COMMANDS[id].accelerator, `${stop.id} names ${id}, which has no shortcut`)
    }
  }
})

test('chapters run in order, each with its stops together', () => {
  const order = TOUR_STOPS.map(stop => TOUR_CHAPTERS.indexOf(stop.chapter))
  assert.deepEqual(order, [...order].sort((a, b) => a - b))
  assert.equal(new Set(order).size, TOUR_CHAPTERS.length)
})

// A renamed or removed marker would leave a stop pointing at nothing: the
// whole window dims and the lesson says "click this" about no visible thing.
test('everything a stop points at is marked somewhere in the app', () => {
  const root = fileURLToPath(new URL('../renderer/', import.meta.url))
  const source = readdirSync(root, { recursive: true }).filter(name => name.endsWith('.tsx') && !name.endsWith('TourCard.tsx'))
    .map(name => readFileSync(join(root, name), 'utf8')).join('\n')
  for (const stop of TOUR_STOPS) {
    for (const target of [...(stop.targets ?? []), ...(stop.also ?? [])]) {
      assert.ok(source.includes(`'${target}'`) || source.includes(`"${target}"`), `${stop.id} points at ${target}, which nothing is marked as`)
    }
  }
})

test('positions are kept inside the tour', () => {
  assert.equal(clampStop(-3), 0)
  assert.equal(clampStop(2.7), 2)
  assert.equal(clampStop(999), TOUR_STOPS.length - 1)
  assert.equal(clampStop(Number.NaN), 0)
})

test('shortcuts are filled in, and an unknown one is left readable', () => {
  const filled = fillShortcuts('Search ({view.search}) or ({nope.none})', id => id === 'view.search' ? 'Ctrl+K' : undefined)
  assert.equal(filled, 'Search (Ctrl+K) or ({nope.none})')
})
