import assert from 'node:assert/strict'
import test from 'node:test'
import { sortProposedMaps } from './outsideProposals.ts'

const map = (id, ...decisions) => ({ id, round: { systems: decisions.map(decision => ({ decision })) } })

test('a map that arrives while waiting is the one asked for; an earlier one only waits', () => {
  const known = new Set(['old', 'decided'])
  assert.deepEqual(sortProposedMaps([map('old', 'pending'), map('decided', 'approved', 'rejected')], known), { arrived: undefined, waiting: map('old', 'pending') })
  assert.equal(sortProposedMaps([map('new', 'approved', 'pending'), map('old', 'pending')], known).arrived.id, 'new')
  assert.equal(sortProposedMaps([map('new', 'approved')], known).arrived, undefined)
  assert.equal(sortProposedMaps([map('empty')], known).arrived, undefined)
})
