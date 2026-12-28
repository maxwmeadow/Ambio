import assert from 'node:assert/strict'
import test from 'node:test'
import { LineReader } from './lineReader.ts'

const never = () => assert.fail('no line was too long')

test('lines come out whole however they were cut, with either line ending and characters split between chunks', () => {
  const text = 'first\r\n\nznaków ✓\nlast'
  for (const size of [1, 2, 3, 7, 100]) {
    const reader = new LineReader(never), bytes = Buffer.from(text), lines = []
    for (let at = 0; at < bytes.length; at += size) lines.push(...reader.push(bytes.subarray(at, at + size)))
    assert.deepEqual(lines, ['first', '', 'znaków ✓'])
    assert.deepEqual(reader.end(), ['last'])
    assert.deepEqual(reader.end(), [])
  }
})

test('a line of many megabytes is kept, and so is what follows it', () => {
  const reader = new LineReader(never), long = 'x'.repeat(8 * 1024 * 1024), bytes = Buffer.from(`${long}\nnext\n`), lines = []
  for (let at = 0; at < bytes.length; at += 65536) lines.push(...reader.push(bytes.subarray(at, at + 65536)))
  assert.equal(lines.length, 2)
  assert.ok(lines[0] === long)
  assert.equal(lines[1], 'next')
})

test('a line over the limit is reported once and left out, and the next one is read', () => {
  let reported = 0
  const reader = new LineReader(() => { reported++ }, 10)
  assert.deepEqual(reader.push(Buffer.from('0123456789\n01234567')), ['0123456789'])
  assert.deepEqual(reader.push(Buffer.from('89a')), [])
  assert.deepEqual(reader.push(Buffer.from('still the same line')), [])
  assert.equal(reported, 1)
  assert.deepEqual(reader.push(Buffer.from('end of it\nnext\n')), ['next'])
  assert.equal(reported, 1)
  reader.push(Buffer.from('another line too long'))
  assert.deepEqual(reader.end(), [])
  assert.equal(reported, 2)
})
