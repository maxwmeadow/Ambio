import assert from 'node:assert/strict'
import test from 'node:test'
import { COLUMN_MAX, COLUMN_MIN, columnWidths } from './tableWidths.ts'

test('a column is as wide as its longest cell needs, within limits', () => {
  assert.deepEqual(columnWidths([['Mode', 'Where orders execute'], ['Practice trading', 'x'.repeat(80)]], 10, 16), [176, COLUMN_MAX])
  assert.deepEqual(columnWidths([['a']], 10, 16), [COLUMN_MIN])
})

test('rows with fewer or more cells than the header, and wide scripts', () => {
  assert.deepEqual(columnWidths([['a', 'b'], ['c'], ['d', 'e', 'f']], 10, 16), [COLUMN_MIN, COLUMN_MIN, COLUMN_MIN])
  assert.deepEqual(columnWidths([['設定設定設定']], 10, 16), [136])
  assert.deepEqual(columnWidths([], 10, 16), [])
})
