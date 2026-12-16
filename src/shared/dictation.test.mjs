import assert from 'node:assert/strict'
import test from 'node:test'
import { dictatedDraft } from './dictation.ts'

const at = (text, start, end = start) => ({ text, start, end })

test('dictation goes where the cursor was, spaced from the words around it', () => {
  assert.equal(dictatedDraft('', 'Fix the login', at('', 0)).value, 'Fix the login')
  assert.equal(dictatedDraft('Fix it', 'on the server', at('Fix it', 6)).value, 'Fix it on the server')
  assert.equal(dictatedDraft('Fix it please', 'now', at('Fix it please', 6)).value, 'Fix it now please')
  // Punctuation after the cursor needs no space before it.
  assert.equal(dictatedDraft('Fix it.', 'quickly', at('Fix it.', 6)).value, 'Fix it quickly.')
  // A selection is replaced.
  assert.deepEqual(dictatedDraft('Fix the bug', 'crash', at('Fix the bug', 8, 11)), { value: 'Fix the crash', caret: 13, truncated: false })
})

test('a draft that changed since dictation began gets the words at its end, and a full draft takes what fits', () => {
  assert.equal(dictatedDraft('Fix it now', 'please', at('Fix it', 3)).value, 'Fix it now please')
  assert.deepEqual(dictatedDraft('abcd', 'efgh', at('abcd', 4), 7), { value: 'abcd ef', caret: 7, truncated: true })
  assert.equal(dictatedDraft('abcdefg', 'more', at('abcdefg', 7), 7), undefined)
})
