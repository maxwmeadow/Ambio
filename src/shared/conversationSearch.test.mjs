import assert from 'node:assert/strict'
import test from 'node:test'
import { findMatches, foldText, markedText, searchSnippet } from './conversationSearch.ts'

const lit = (text, query) => findMatches(text, query).map(ranges => ranges.map(([start, end]) => text.slice(start, end)))

test('case, accents and white space do not matter, and ranges point at the original text', () => {
  assert.deepEqual(lit('The Usage\n  reset is due; usage reset again', 'usage RESET'), [['Usage\n  reset'], ['usage reset']])
  assert.deepEqual(lit('Un café très cher', 'cafe tres'), [['café très']])
  assert.deepEqual(lit('Un cafe\u0301 noir', 'café'), [['cafe\u0301']])
  assert.deepEqual(lit('İstanbul 😀 plan', '😀 plan'), [['😀 plan']])
  assert.equal(foldText('会話を検索').text, '会話を検索')
})

test('a message with every word but not the phrase is one match', () => {
  assert.deepEqual(lit('Reset the counter when usage refills', 'usage reset'), [['Reset', 'usage']])
  assert.deepEqual(lit('Only usage here', 'usage reset'), [])
  assert.deepEqual(lit('anything', '   '), [])
})

test('a snippet keeps the match whole, near its start, and says where it was cut', () => {
  const text = `${'before '.repeat(60)}the usage reset is due ${'after '.repeat(60)}`
  const snippet = searchSnippet(text, 'usage reset')
  assert.match(snippet, /^…before .*usage reset is due after.*…$/)
  assert.ok(snippet.length < 210)
  assert.equal(searchSnippet('Short\n\ntext', 'text'), 'Short text')
})

test('marked text puts the pieces back together', () => {
  assert.deepEqual(markedText('a usage b', 'usage'), [{ text: 'a ', hit: false }, { text: 'usage', hit: true }, { text: ' b', hit: false }])
  assert.deepEqual(markedText('none', 'usage'), [{ text: 'none', hit: false }])
})
