import assert from 'node:assert/strict'
import test from 'node:test'
import { landing, markPieces, matchKey, turnMatches } from './turnMatches.ts'

const plain = text => text.replaceAll('*', '')
const turn = (id, text, answer, items = []) => ({ id, at: 1, route: { client: 'codex' }, request: { text }, items, ended: { outcome: 'completed', answer } })

test('a turn’s matches come in reading order: the request, its activity, the answer', () => {
  const items = [
    { id: 'why', kind: 'thinking', text: 'The usage reset is hidden here' },
    { id: 'say', kind: 'text', text: 'Looking for the usage reset, the usage reset.' },
  ]
  const matches = turnMatches(turn('t1', '> Codex wrote:\n> usage reset\n\nWhen is the usage reset?', 'The **usage** reset is at noon. Usage reset!', items), 'usage reset', plain)
  assert.deepEqual(matches.map(match => [match.part, match.nth, match.row]), [['request', 0, undefined], ['step', 0, 'say'], ['reply', 0, undefined], ['reply', 1, undefined]])
  assert.equal(new Set(matches.map(matchKey)).size, 4)
})

test('a result opens at the part that matched, else at its turn, else nowhere', () => {
  const matches = [...turnMatches(turn('t1', 'reset', 'reset'), 'reset', plain), ...turnMatches(turn('t2', 'reset', 'done'), 'reset', plain)]
  assert.deepEqual(landing(matches, 't1', 'reply'), { turnId: 't1', part: 'reply', nth: 0 })
  assert.deepEqual(landing(matches, 't2', 'step'), { turnId: 't2', part: 'request', nth: 0 })
  assert.equal(landing(matches, 't3', 'reply'), undefined)
})

test('a match running through several pieces is lit in each, and the pieces keep their text', () => {
  const pieces = ['The ', 'usage', ' reset is due.', '\n', 'Usage reset']
  const marked = markPieces(pieces, 'usage reset')
  assert.deepEqual(marked.map(runs => runs.map(run => run.text).join('')), pieces)
  assert.deepEqual(marked.flat().filter(run => run.nth !== undefined), [{ text: 'usage', nth: 0 }, { text: ' reset', nth: 0 }, { text: 'Usage reset', nth: 1 }])
  assert.deepEqual(markPieces([''], 'x'), [[{ text: '' }]])
})
