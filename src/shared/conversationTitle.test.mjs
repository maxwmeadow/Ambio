import assert from 'node:assert/strict'
import test from 'node:test'
import { cleanTitle, hideTitle, TITLE_INSTRUCTION } from './conversationTitle.ts'

test('a reply loses its title line and keeps everything else as written', () => {
  const reply = '<ambio-title>Add item quantity route</ambio-title>\nAdded `PATCH /items/:name`.\n\n- returns 404'
  assert.deepEqual(hideTitle(reply), { text: 'Added `PATCH /items/:name`.\n\n- returns 404', title: 'Add item quantity route' })
})

test('text with no title is returned untouched, angle brackets and all', () => {
  for (const text of ['a < b and b > c', 'Use <div> here', 'plain']) assert.deepEqual(hideTitle(text), { text })
})

test('a title anywhere in the text, or wrapped in markdown, is taken out', () => {
  assert.deepEqual(hideTitle('Done.\n`<ambio-title>**Fix login**</ambio-title>`\nMore.'), { text: 'Done.\nMore.', title: 'Fix login' })
  assert.deepEqual(hideTitle('<AMBIO-TITLE> "Fix  the\nbuild." </AMBIO-TITLE> ok'), { text: 'ok', title: 'Fix the build' })
})

test('a title still being written never shows, down to its first character', () => {
  for (const partial of ['<', '<amb', '<ambio-title', '<ambio-title>Add ite', '`<ambio-title>Add item quantity'])
    assert.equal(hideTitle(partial, true).text, '', partial)
  assert.equal(hideTitle('Working on it <ambio-ti', true).text, 'Working on it ')
  // Finished text keeps a trailing "<", which is only held back while streaming.
  assert.equal(hideTitle('x <', false).text, 'x <')
  assert.deepEqual(hideTitle('<ambio-title>Add item</ambio-title>\nAdd', true), { text: 'Add', title: 'Add item' })
})

test('titles are one short line', () => {
  assert.equal(cleanTitle('  # Rename the   thing.  '), 'Rename the thing')
  assert.ok(cleanTitle('word '.repeat(40)).length <= 80)
  assert.match(TITLE_INSTRUCTION, /<ambio-title>Title here<\/ambio-title>/)
})
