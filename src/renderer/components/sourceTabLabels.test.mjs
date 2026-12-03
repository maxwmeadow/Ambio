import assert from 'node:assert/strict'
import test from 'node:test'

import { buildFileTabLabels, fileBaseName } from './sourceTabLabels.ts'

test('fileBaseName handles both Windows backslashes and POSIX forward slashes', () => {
  assert.equal(fileBaseName('C:\\Users\\max\\scratch\\notes.py'), 'notes.py')
  assert.equal(fileBaseName('/Users/max/scratch/notes.py'), 'notes.py')
  assert.equal(fileBaseName('index.ts'), 'index.ts')
})

test('buildFileTabLabels formats basenames and disambiguates duplicate names across Windows and POSIX paths', () => {
  const labels = buildFileTabLabels([
    { id: 't1', request: { fileId: 'f1', name: 'src/index.ts' } },
    { id: 't2', request: { fileId: 'f2', name: 'C:\\other-repo\\pkg\\index.ts' } },
    { id: 't3', path: 'D:\\loose\\standalone.py', request: { fileId: 'f3', name: 'D:\\loose\\standalone.py' } },
  ], new Map([['f1', 'src/index.ts']]))

  assert.deepEqual(labels.get('t1'), { path: 'src/index.ts', name: 'index.ts, src' })
  assert.deepEqual(labels.get('t2'), { path: 'C:\\other-repo\\pkg\\index.ts', name: 'index.ts, pkg' })
  assert.deepEqual(labels.get('t3'), { path: 'D:\\loose\\standalone.py', name: 'standalone.py' })
})
