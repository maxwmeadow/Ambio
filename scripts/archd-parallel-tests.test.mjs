import assert from 'node:assert/strict'
import test from 'node:test'
import { batches, finishedTests, shardOf } from './archd-parallel-tests.mjs'

test('batches hold every test once and separate neighbours', () => {
  const tests = Array.from({ length: 10 }, (_, index) => `Test${index}`)
  const dealt = batches(tests, 4)
  assert.deepEqual(dealt.flat().sort(), tests)
  assert.ok(dealt.every(batch => batch.length <= 4))
  assert.deepEqual(dealt[0], ['Test0', 'Test3', 'Test6', 'Test9'])
  assert.deepEqual(batches([], 4), [])
})

test('shards take every batch exactly once', () => {
  const queue = ['a', 'b', 'c', 'd', 'e']
  assert.deepEqual(shardOf(queue, '1/1'), queue)
  assert.deepEqual([shardOf(queue, '1/2'), shardOf(queue, '2/2')], [['a', 'c', 'e'], ['b', 'd']])
  for (const wrong of ['0/2', '3/2', '1', '']) assert.throws(() => shardOf(queue, wrong), /--shard/)
})

test('only the named top-level tests with a result count as finished', () => {
  const output = [
    '=== RUN   TestPasses', 'printed without a newline--- PASS: TestPasses (0.01s)',
    '=== RUN   TestFails', '    --- FAIL: TestFails/case (0.00s)', '--- FAIL: TestFails (0.02s)',
    '--- SKIP: TestSkips (0.00s)', '=== RUN   TestExitsTheProcess',
  ].join('\n')
  assert.deepEqual([...finishedTests(output, ['TestPasses', 'TestFails', 'TestSkips', 'TestExitsTheProcess'])], ['TestPasses', 'TestFails', 'TestSkips'])
})
