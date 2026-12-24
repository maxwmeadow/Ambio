import assert from 'node:assert/strict'
import test from 'node:test'
import { changedWords, instructionParts, keepsAmbioBlocks, readSavedNotes, savedNoteLabel } from './memory.ts'

test('only the words that changed are marked', () => {
  const marked = (before, after) => changedWords(before, after).filter(part => part.changed).map(part => part.text.trim())
  assert.deepEqual(marked('Make a commit instead.', 'Make a WIP commit instead.'), ['WIP'])
  assert.deepEqual(marked('Same text.', 'Same text.'), [])
  assert.equal(changedWords('one two', 'one\n three').map(part => part.text).join(''), 'one\n three')
})

test('a file comes apart around what Ambio wrote and goes back together whole', () => {
  const block = '<!-- ambio:draw-first:v1 sha256=00 -->\r\nUse Ambio.\r\n<!-- /ambio:draw-first -->'
  for (const text of ['', 'Mine only', block, `Before\r\n\r\n${block}\r\nAfter`]) {
    const parts = instructionParts(text)
    assert.equal(parts.map(part => part.text).join(''), text)
    assert.equal(parts.length % 2, 1)
    assert.ok(parts.every((part, index) => part.ambio === (index % 2 === 1)))
  }
  assert.ok(keepsAmbioBlocks(`Before\r\n${block}`, `Changed\n${block.replaceAll('\r\n', '\n')}`))
  assert.ok(!keepsAmbioBlocks(block, block.replace('Use', 'Skip')))
})

test('a turn’s saved notes read safely from any receipt', () => {
  assert.deepEqual(readSavedNotes(undefined), [])
  assert.deepEqual(readSavedNotes([null, { id: 1 }, { id: 'a', title: 'A', change: 'added' }]), [{ id: 'a', title: 'A', change: 'added' }])
  assert.equal(savedNoteLabel({ id: 'a', title: 'A', change: 'added' }, 'Claude Code'), 'Saved for Claude Code only')
})
