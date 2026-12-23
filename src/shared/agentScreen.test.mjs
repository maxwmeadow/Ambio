import assert from 'node:assert/strict'
import test from 'node:test'
import { fileTarget, namedTarget, terminalTail } from './agentScreen.ts'

test('a terminal is read from its last line, without the empty screen below the prompt', () => {
  assert.deepEqual(terminalTail(['$ npm test   ', 'failed', '$ ', '', '  ']), { text: '$ npm test\nfailed\n$', earlier: 0 })
  assert.deepEqual(terminalTail(['a', 'b', 'c'], 2), { text: 'b\nc', earlier: 1 })
  assert.deepEqual(terminalTail([]), { text: '', earlier: 0 })
  const many = terminalTail(Array.from({ length: 900 }, (_, i) => `line ${i}`), 9999)
  assert.equal(many.text.split('\n').length, 500)
  assert.ok(many.text.endsWith('line 899'))
})

test('a very long terminal is cut from the start, and its last line always shows', () => {
  const { text, earlier } = terminalTail(['old', 'x'.repeat(20_000), 'y'.repeat(20_000)])
  assert.equal(earlier, 2)
  assert.equal(text, 'y'.repeat(20_000))
  assert.equal(terminalTail(['z'.repeat(90_000)]).text.length, 24_000)
})

test('a name finds one thing; two of the same name are the agent\'s to choose between', () => {
  const systems = [{ id: 'a', name: 'Billing' }, { id: 'b', name: 'Storage', within: 'Billing' }, { id: 'c', name: 'Storage', within: 'Platform > Sync' }]
  assert.equal(namedTarget(systems, 'billing', 'system').id, 'a')
  assert.equal(namedTarget(systems, 'c', 'system').id, 'c')
  assert.equal(namedTarget(systems, 'Billing>Storage', 'system').id, 'b')
  assert.equal(namedTarget(systems, 'Sync > Storage', 'system').id, 'c')
  assert.throws(() => namedTarget(systems, 'Storage', 'system'), /More than one system.*b \(in Billing\), c \(in Platform > Sync\)/)
  assert.throws(() => namedTarget(systems, 'Nope', 'system'), /no system named "Nope"/)
})

test('a file is found by its path, or by the end of it when one fits', () => {
  const files = [{ relPath: 'src\\app.ts' }, { relPath: 'web/src/app.ts' }, { relPath: 'web/index.ts' }]
  assert.equal(fileTarget(files, './src/app.ts'), files[0])
  assert.equal(fileTarget(files, 'index.ts'), files[2])
  assert.equal(fileTarget(files, 'gone.ts'), undefined)
  assert.throws(() => fileTarget(files, 'app.ts'), /More than one file/)
})
