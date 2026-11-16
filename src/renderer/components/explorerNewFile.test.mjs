import assert from 'node:assert/strict'
import test from 'node:test'
import { folderSystem, newFilePath, systemFolders } from './explorerNewFile.ts'

const systems = [
  { id: 'ui', parentId: null },
  { id: 'canvas', parentId: 'ui' },
  { id: 'nodes', parentId: 'canvas' },
  { id: 'empty', parentId: null },
]
const files = [
  { relPath: 'src/canvas/a.ts', systemId: 'canvas' },
  { relPath: 'src/canvas/b.ts', systemId: 'canvas' },
  { relPath: 'src/store/c.ts', systemId: 'canvas' },
  { relPath: 'src/canvas/README.md', systemId: 'canvas' },
  { relPath: 'src\\canvas\\nodes\\d.ts', systemId: 'nodes' },
  { relPath: 'src/store/e.ts', systemId: null },
  { relPath: 'main.ts', systemId: null },
]

test('a system offers the folders its own files live in, the most used first', () => {
  assert.deepEqual(systemFolders(files, systems, 'canvas'), ['src/canvas', 'src/store'])
  assert.deepEqual(systemFolders(files, systems, 'nodes'), ['src/canvas/nodes'])
})

test('a system holding only subsystems offers the folder their files share', () => {
  assert.deepEqual(systemFolders(files, systems, 'ui'), ['src'])
  assert.deepEqual(systemFolders(files, systems, 'empty'), [])
})

test('a folder names a system only when every source file directly in it agrees', () => {
  assert.equal(folderSystem(files, 'src/canvas'), 'canvas')
  assert.equal(folderSystem(files, 'src/canvas/nodes'), 'nodes')
  assert.equal(folderSystem(files, 'src/store'), null)
  assert.equal(folderSystem(files, ''), null)
  assert.equal(folderSystem(files, 'src/new'), null)
})

test('a typed name becomes a project path, or says why it cannot', () => {
  assert.deepEqual(newFilePath('src/canvas', ' useThing.ts '), { relPath: 'src/canvas/useThing.ts' })
  assert.deepEqual(newFilePath('src/canvas', 'hooks\\useThing.ts'), { relPath: 'src/canvas/hooks/useThing.ts' })
  assert.deepEqual(newFilePath('src/canvas', '/tools/run.py'), { relPath: 'tools/run.py' })
  assert.deepEqual(newFilePath('', 'main.go'), { relPath: 'main.go' })
  assert.match(newFilePath('src', '').error, /file name/)
  assert.match(newFilePath('src', 'hooks/').error, /not only a folder/)
  assert.match(newFilePath('src', '../../etc/x.ts').error, /inside the project/)
  assert.match(newFilePath('src', 'logo.png').error, /would not appear/)
})
