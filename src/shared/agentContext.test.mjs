import assert from 'node:assert/strict'
import test from 'node:test'
import { compactionNote, contextLevel, contextLine, contextPercent, contextReading, contextRows, tokenCount } from './agentContext.ts'

test('a reading needs both numbers, and a session that has said nothing yet has none', () => {
  assert.equal(contextReading(0, 1_048_576), undefined)
  assert.equal(contextReading(9931, null), undefined)
  assert.equal(contextReading(undefined, 200_000), undefined)
  assert.deepEqual(contextReading(9931, 1_048_576), { used: 9931, window: 1_048_576 })
})

test('token counts stay short at every size', () => {
  assert.deepEqual([840, 999.6, 6100, 12_000, 156_400, 999_400, 999_600, 1_000_000, 1_048_576].map(tokenCount), ['840', '1000', '6.1K', '12K', '156K', '999K', '1M', '1M', '1M'])
})

test('it warns near where the agent compacts, not near the end of the window', () => {
  const at = (used, more) => ({ used, window: 200_000, ...more })
  assert.equal(contextLevel(at(149_000, { compactsAt: 167_000 })), 'normal')
  assert.equal(contextLevel(at(156_000, { compactsAt: 167_000 })), 'high')
  assert.equal(contextLevel(at(156_000)), 'normal')
  assert.equal(contextLevel(at(165_000)), 'high')
  assert.equal(contextLevel(at(200_000)), 'full')
  assert.equal(contextPercent(at(210_000)), 100)
  assert.equal(contextLine(at(156_000, { compactsAt: 167_000 }), 'Claude Code'), 'Compacts by itself at 167K.')
  assert.equal(contextLine(at(200_000), 'Codex'), 'Full. Codex needs to compact to continue.')
  assert.equal(contextLine(at(10), 'Codex'), undefined)
})

test('rows are the parts and what is free, or the last call, or nothing', () => {
  const reading = { used: 30, window: 100 }
  assert.deepEqual(contextRows({ ...reading, parts: [{ id: 'messages', label: 'Messages', tokens: 30 }] }).map(row => [row.label, row.tokens]), [['Messages', 30], ['Free', 70]])
  assert.deepEqual(contextRows({ ...reading, last: { input: 25, cached: 20, output: 5 } }).map(row => row.tokens), [25, 20, 5])
  assert.deepEqual(contextRows(reading), [])
})

test('a compaction says its sizes only when it knows both', () => {
  assert.equal(compactionNote('Claude Code', { before: 171_000, after: 22_000 }), 'Claude Code compacted the conversation: 171K to 22K tokens')
  assert.equal(compactionNote('Codex', { before: 171_000 }), 'Codex compacted the conversation')
})
