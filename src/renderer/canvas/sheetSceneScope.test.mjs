import assert from 'node:assert/strict'
import test from 'node:test'
import { scopeSheetScene } from './sheetSceneScope.ts'

const model = {
  systems: [
    { id: 'member', parentId: 'outside' }, { id: 'nested', parentId: 'member' }, { id: 'outside', parentId: null },
    { id: 'planned:group', parentId: 'member' },
  ],
  files: [
    { id: 'nested-file', systemId: 'nested' }, { id: 'outside-file', systemId: 'outside' },
    { id: 'planned:file', systemId: 'planned:group' },
  ],
  infraNodes: [{ id: 'member-infra' }, { id: 'outside-infra' }],
  dependencies: [
    { src: 'nested-file', dst: 'member-infra' }, { src: 'nested-file', dst: 'outside-file' }, { src: 'outside-infra', dst: 'member' },
  ],
  layouts: [{ nodeId: 'outside', parentNodeId: null }],
}

test('the scene includes member systems, their descendants, sheet content and internal dependencies', () => {
  const scoped = scopeSheetScene(model, ['member', 'member-infra', 'planned:group', 'planned:file'], new Map(), [], 'workspace')
  assert.deepEqual(scoped.systems.map(system => system.id), ['member', 'nested', 'planned:group'])
  assert.deepEqual(scoped.files.map(file => file.id), ['nested-file', 'planned:file'])
  assert.deepEqual(scoped.infraNodes.map(infra => infra.id), ['member-infra'])
  assert.deepEqual(scoped.dependencies, [{ src: 'nested-file', dst: 'member-infra' }])
  assert.deepEqual(scoped.layouts, [])
})

test('an infrastructure member brings what it hosts, saved or placed by the Floor', () => {
  const hosting = {
    systems: [{ id: 'web', parentId: null }, { id: 'api', parentId: null }, { id: 'pages', parentId: 'web' }],
    files: [{ id: 'page-file', systemId: 'pages' }],
    infraNodes: [{ id: 'railway' }],
    dependencies: [],
    layouts: [{ nodeId: 'web', nodeType: 'system', parentNodeId: 'railway', parentNodeType: 'infra' }],
  }
  const floorNodes = [
    { id: 'railway', type: 'infra', position: { x: 0, y: 0 }, data: {} },
    { id: 'api', type: 'system', parentId: 'railway', position: { x: 10, y: 10 }, data: {} },
  ]
  const scoped = scopeSheetScene(hosting, ['railway'], new Map(), floorNodes, 'workspace')
  assert.deepEqual(scoped.systems.map(system => system.id), ['web', 'api', 'pages'])
  assert.deepEqual(scoped.files.map(file => file.id), ['page-file'])
})

test('a blank scope excludes the entire Floor', () => {
  assert.deepEqual(scopeSheetScene(model, [], new Map(), [], 'workspace'), {
    systems: [], files: [], infraNodes: [], dependencies: [], layouts: [], sheetHomes: new Map(), sheetPlaced: new Set(),
  })
})

test('an unplaced nested member stands at full size when its parent is outside the scope', () => {
  const nodes = [
    { id: 'outside', type: 'system', position: { x: -60, y: 120 }, data: { contentScale: 0.5 } },
    { id: 'outside-file', type: 'file', position: { x: 18, y: 40 }, parentId: 'outside', style: { width: 110, height: 55 }, data: { frameScale: 1, worldScale: 0.5 } },
  ]
  const scoped = scopeSheetScene(model, ['outside-file'], new Map(), nodes, 'workspace')
  assert.deepEqual(scoped.systems, [])
  assert.deepEqual(scoped.layouts, [{
    nodeId: 'outside-file', nodeType: 'file', parentNodeId: null, parentNodeType: null, containmentKind: 'root',
    positionX: -42, positionY: 160, width: 220, height: 110, scale: 1, interiorScale: 1, workspaceId: 'workspace', updatedAt: 0, placedBy: 'hand',
  }])
  assert.deepEqual([...scoped.sheetHomes], [['outside-file', { x: 13, y: 187.5, gather: true }]])
})

test('a sheet of a few systems gathers them; one with most of the Floor keeps its arrangement', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  const scene = { systems: ids.map(id => ({ id, parentId: null })), files: [], infraNodes: [], dependencies: [], layouts: ids.map((id, i) => ({ nodeId: id, parentNodeId: null, positionX: i * 2000, positionY: 0, width: 620, height: 420, scale: 1 })) }
  const nodes = ids.map((id, i) => ({ id, type: 'system', position: { x: i * 2000, y: 0 }, style: { width: 620, height: 420 }, data: {} }))
  const few = scopeSheetScene(scene, ['a', 'e'], new Map(), nodes, 'workspace', new Set(['e']))
  assert.deepEqual([...few.sheetHomes.keys()], ['a', 'e'])
  assert.ok(few.sheetHomes.get('a').gather)
  // What the sheet placed stays where it was put.
  assert.deepEqual([...few.sheetPlaced], ['e'])
  assert.equal(scopeSheetScene(scene, ['a', 'b', 'c'], new Map(), nodes, 'workspace').sheetHomes.size, 0)
  // Taking a system off a copy of the Floor does not rearrange the rest.
  assert.equal(scopeSheetScene(scene, ['a', 'b'], new Map(), nodes, 'workspace', new Set(), new Set(['c', 'd'])).sheetHomes.size, 0)
})
