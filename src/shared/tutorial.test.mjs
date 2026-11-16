import assert from 'node:assert/strict'
import test from 'node:test'

import { COMMANDS } from './appMenu.ts'
import { TOUR_STOPS, clampStop, fillShortcuts, shortcutPlaceholders } from './tutorial.ts'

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

test('a reveal command exists and the stop has a target for it to show', () => {
  for (const stop of TOUR_STOPS.filter(item => item.reveal)) {
    assert.ok(COMMANDS[stop.reveal], `${stop.id} reveals unknown command ${stop.reveal}`)
    assert.ok(stop.targets?.length, `${stop.id} reveals something it does not point at`)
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
