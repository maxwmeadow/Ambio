import assert from 'node:assert/strict'
import test from 'node:test'
import { describeAuthorship, readAuthorship } from './architectureAuthorship.ts'

const files = (count, systemId = 's1') =>
  Array.from({ length: count }, (_, i) => ({ id: `f${i}`, systemId }))

test('a project with Git frames and source still needs an architectural map', () => {
  const authorship = readAuthorship({
    systems: [{ id: 'web', source: 'repository' }, { id: 'api', source: 'repository' }],
    files: files(40, null),
  })
  assert.equal(authorship.homeless, 40)
  assert.equal(authorship.unnamed, true)
  assert.equal(describeAuthorship(authorship).title, 'This project is unmapped')
})

test('a map an agent named is not offered for naming again', () => {
  const authorship = readAuthorship({
    systems: [
      { id: 's1', source: 'agent' },
      { id: 's2', source: 'agent' },
      { id: 's3', source: 'user' },
    ],
    files: files(40),
  })
  assert.equal(authorship.unnamed, false)
  assert.equal(describeAuthorship(authorship), null)
})

test('Git frames do not drown out an authored system', () => {
  const systems = [{ id: 'authored', source: 'agent' }, { id: 'web', source: 'repository' }, { id: 'api', source: 'repository' }]
  assert.equal(readAuthorship({ systems, files: files(80, null) }).unnamed, false)
})

test('an empty workspace is not an unnamed map', () => {
  const authorship = readAuthorship({ systems: [], files: [] })
  assert.equal(authorship.unnamed, false)
  assert.equal(describeAuthorship(authorship), null)
})

test('homeless files are still reported once the map is named', () => {
  const authorship = readAuthorship({
    systems: [{ id: 's1', source: 'agent' }],
    files: [...files(3), { id: 'loose', systemId: null }],
  })
  assert.equal(authorship.unnamed, false)
  assert.equal(authorship.homeless, 1)
  assert.match(describeAuthorship(authorship).title, /1 file has no architectural home/)
})

test('top-level systems are counted separately from the tree', () => {
  const authorship = readAuthorship({
    systems: [
      { id: 'root1', source: 'agent', parentId: null },
      { id: 'child', source: 'agent', parentId: 'root1' },
      { id: 'root2', source: 'agent', parentId: null },
    ],
    files: files(5),
  })
  assert.equal(authorship.topLevel, 2)
  assert.equal(authorship.authored, 3)
})
