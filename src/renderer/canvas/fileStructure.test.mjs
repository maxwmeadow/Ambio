import assert from 'node:assert/strict'
import test from 'node:test'
import { filesByStructure, sameFileStructure, withLatestFileContents } from './fileStructure.ts'
import { liftAnimatingCards, ANIMATING_CARD_Z } from './paintOrder.ts'
import { filePathIndex, systemNameIndex } from '../components/messageReferences.ts'

const file = (id, extra = {}) => ({ id, rootId: 'r', path: `/p/${id}.ts`, relPath: `${id}.ts`, language: 'ts', systemId: 's', lineCount: 10, positionX: 0, positionY: 0, indexedAt: 1, ...extra })

test('an edit that changes only a file\'s contents keeps the map\'s structure', () => {
  const before = [file('a'), file('b')]
  assert.equal(sameFileStructure(before, [file('a', { lineCount: 40, indexedAt: 9 }), before[1]]), true)
  // Moving it, renaming it, adding one: structure.
  assert.equal(sameFileStructure(before, [file('a', { systemId: 't' }), before[1]]), false)
  assert.equal(sameFileStructure(before, [file('a', { relPath: 'x.ts' }), before[1]]), false)
  assert.equal(sameFileStructure(before, [...before, file('c')]), false)
  assert.equal(sameFileStructure(before, [file('a', { shapeOverride: 'class' }), before[1]]), false)
})

test('the structural selector keeps one array while only contents change', () => {
  const first = [file('a'), file('b')]
  assert.equal(filesByStructure(first), first)
  const edited = [file('a', { lineCount: 11 }), first[1]]
  assert.equal(filesByStructure(edited), first)
  const moved = [file('a', { systemId: 't' }), first[1]]
  assert.equal(filesByStructure(moved), moved)
})

test('file cards take their latest contents; untouched cards stay the same objects', () => {
  const nodes = [
    { id: 'a', type: 'file', data: { lineCount: 10, indexedAt: 1 } },
    { id: 'b', type: 'file', data: { lineCount: 10, indexedAt: 1 } },
    { id: 's', type: 'system', data: {} },
  ]
  assert.equal(withLatestFileContents(nodes, [file('a'), file('b')]), nodes, 'nothing new: the same list')
  const next = withLatestFileContents(nodes, [file('a', { lineCount: 12 }), file('b')])
  assert.equal(next[0].data.lineCount, 12)
  assert.equal(next[1], nodes[1])
  assert.equal(next[2], nodes[2])
})

test('a file card playing an effect paints last; nothing else moves', () => {
  const nodes = [{ id: 'a', type: 'file', data: { fx: { kind: 'edit', key: 1 } } }, { id: 'b', type: 'file', data: {} }, { id: 's', type: 'system', data: { fx: { kind: 'enter', key: 2 } } }]
  const lifted = liftAnimatingCards(nodes)
  assert.equal(lifted[0].zIndex, ANIMATING_CARD_Z)
  assert.equal(lifted[1], nodes[1])
  assert.equal(lifted[2], nodes[2], 'a system is never lifted over its own contents')
  assert.equal(liftAnimatingCards([nodes[1]]).length, 1)
})

test('a message\'s link index stays the same while paths and names do', () => {
  const doc = file('readme', { relPath: 'infra/README.md', language: 'markdown', systemId: null })
  const files = [file('a'), file('b'), doc]
  const index = filePathIndex(files)
  assert.equal(index.documents.has('infra/README.md'), true)
  assert.equal(index.documents.has('a.ts'), false)
  assert.equal(filePathIndex([file('a', { lineCount: 99 }), files[1], doc]), index)
  assert.notEqual(filePathIndex([file('a', { relPath: 'c.ts' }), files[1], doc]), index)
  assert.notEqual(filePathIndex([file('a', { language: 'markdown' }), files[1], doc]), index)
  const systems = [{ id: 's', name: 'Search' }]
  const names = systemNameIndex(systems)
  assert.equal(systemNameIndex([{ id: 's', name: 'Search', description: 'changed' }]), names)
  assert.notEqual(systemNameIndex([{ id: 's', name: 'Search Engine' }]), names)
})
