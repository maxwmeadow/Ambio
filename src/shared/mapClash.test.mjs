import assert from 'node:assert/strict'
import test from 'node:test'
import { carriesClash, clashBranch, clashBrief, clashCount, clashGroups, clashName, clashPlace, clashReference, clashRequest, clashTask } from './mapClash.ts'

const file = (id, ours, theirs, from = 'feature/natural-rivers') => ({ into: 'main', from, subject: 'file', id, label: id, keys: [`f/${id}`], revision: id, ours, theirs })
const system = { into: 'main', from: 'feature/natural-rivers', subject: 'system', id: 's1', label: 'Billing', keys: ['s/s1/name'], revision: 'r', ours: 'named Billing', theirs: 'named Payments' }
const files = [file('src/RiverFords.cs', 'in River Networks', 'in Shallow Crossings'), file('src/Gear.cs', 'in no system', 'in Gear Panel')]

test('a clash is named, placed and counted in plain words', () => {
  assert.equal(clashName(files[0]), 'RiverFords.cs')
  assert.equal(clashPlace(files[0], 'theirs'), 'Shallow Crossings')
  assert.equal(clashPlace(files[1], 'ours'), 'Unsorted')
  assert.equal(clashPlace(system, 'theirs'), 'Named Payments')
  assert.equal(clashTask(files), '2 files to place')
  assert.equal(clashTask([files[0]]), '1 file to place')
  assert.equal(clashTask([...files, system]), '2 files and 1 system to settle')
  assert.equal(clashCount([system]), '1 system')
  assert.match(clashRequest([files[0]]), /^Place this file/)
  assert.equal(clashGroups([...files, file('x.cs', 'in A', 'in B', 'other')]).length, 2)
})

test('a message names the branch whose clashes it carries, whatever the branch is called', () => {
  const reference = clashReference([{ ...files[0], into: 'feature/a b?c' }])
  assert.equal(clashBranch(reference), 'feature/a b?c')
  assert.equal(clashBranch('ambio://file/x'), null)
  assert.equal(carriesClash(JSON.stringify([reference])), true)
  assert.equal(carriesClash('["ambio://file/x"]'), false)
})

test('the agent is told each side, and how to settle files and systems', () => {
  const brief = clashBrief([...files, system], 'main')
  assert.match(brief, /file src\/RiverFords\.cs: main has it in River Networks; feature\/natural-rivers has it in Shallow Crossings/)
  assert.match(brief, /op:"assign"/)
  assert.match(brief, /op:"settle"/)
  assert.doesNotMatch(clashBrief(files, 'main'), /op:"settle"/)
  assert.match(clashBrief(files, 'elsewhere'), /settled already/)
})
