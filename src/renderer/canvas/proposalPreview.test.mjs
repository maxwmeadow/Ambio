import assert from 'node:assert/strict'
import test from 'node:test'
import { buildProposalPreviewModel } from './proposalPreview.ts'

const proposal = {
  id: 'proposal-1',
  workspaceId: 'workspace-1',
  currentRevision: 1,
  createdAt: 10,
  systems: [
    {
      systemKey: 'core', name: 'Core', parentRefType: 'scope', parentRefId: null,
      depth: 0, decision: 'pending', fileCount: 1, affectedFileCount: 1,
    },
    {
      systemKey: 'docs', name: 'Documentation', parentRefType: 'proposed_system', parentRefId: 'core',
      depth: 1, decision: 'pending', fileCount: 1, affectedFileCount: 1,
    },
  ],
  memberships: [
    {
      id: 'membership-1', fileId: null, rootId: 'root-1', filePath: 'README.md',
      targetSystemKey: 'docs', disposition: 'assign',
    },
  ],
}

test('proposal preview preserves proposed nesting and Markdown memberships', () => {
  const preview = buildProposalPreviewModel(proposal, [], [])
  const core = preview.systems.find(system => system.name === 'Core')
  const docs = preview.systems.find(system => system.name === 'Documentation')

  assert.ok(core)
  assert.ok(docs)
  assert.equal(docs.parentId, core.id)
  assert.equal(preview.files.length, 1)
  assert.equal(preview.files[0].systemId, docs.id)
  assert.equal(preview.files[0].language, 'markdown')
  assert.equal(preview.files[0].relPath, 'README.md')
  assert.match(core.id, /^proposal:proposal-1:/)
})

test('proposal preview shows the color mapping gave each root system', async () => {
  const { resolveSystemColor } = await import('./systemColors.ts')
  const colored = {
    ...proposal,
    systems: proposal.systems.map(system => system.systemKey === 'core' ? { ...system, color: '#b0513c' } : { ...system, color: '' }),
  }
  const preview = buildProposalPreviewModel(colored, [], [])
  const byId = new Map(preview.systems.map(system => [system.id, system]))
  const core = preview.systems.find(system => system.name === 'Core')
  const docs = preview.systems.find(system => system.name === 'Documentation')

  assert.equal(core.color, '#b0513c')
  assert.equal(docs.color, null)
  assert.equal(resolveSystemColor(core.id, byId, 0).tintPercent, 15)
  const inherited = resolveSystemColor(docs.id, byId, 1)
  assert.equal(inherited.color, '#b0513c')
  assert.equal(inherited.inherited, true)
})

test('proposal preview clones indexed metadata without reusing canonical identity', () => {
  const indexed = {
    id: 'canonical-file', rootId: 'root-1', path: 'C:/repo/README.md', relPath: 'README.md',
    language: 'markdown', systemId: null, lineCount: 42,
    positionX: 100, positionY: 200, indexedAt: 12,
  }
  const withFileId = {
    ...proposal,
    memberships: [{ ...proposal.memberships[0], fileId: indexed.id }],
  }
  const preview = buildProposalPreviewModel(withFileId, [], [indexed])

  assert.notEqual(preview.files[0].id, indexed.id)
  assert.equal(preview.files[0].lineCount, 42)
  assert.equal(preview.files[0].path, indexed.path)
  // Its symbols and source are read through the indexed file, matched by id
  // or by path; a file the index does not know has none to read.
  assert.equal(preview.files[0].sourceFileId, indexed.id)
  assert.equal(buildProposalPreviewModel(proposal, [], [indexed]).files[0].sourceFileId, indexed.id)
  assert.equal(buildProposalPreviewModel(proposal, [], []).files[0].sourceFileId, undefined)
})

test('a system-scoped proposal keeps scope roots inside the live coordinate frame', () => {
  const live = {
    id: 'live-parent', workspaceId: 'workspace-1', name: 'Existing Boundary', parentId: null,
    source: 'user', color: null, description: null, agentNotes: null, depth: 0,
    positionX: 0, positionY: 0, width: 800, height: 600, createdAt: 1, updatedAt: 1,
  }
  const scoped = {
    ...proposal,
    parentScopeType: 'system',
    parentScopeId: live.id,
    layouts: [{
      nodeType: 'system', nodeKey: 'core', parentRefType: 'scope', parentRefId: '',
      positionX: 20, positionY: 40, width: 500, height: 300, scale: 1, interiorScale: 1,
    }],
  }
  const preview = buildProposalPreviewModel(scoped, [live], [])
  const core = preview.systems.find(system => system.name === 'Core')
  const coreLayout = preview.layouts.find(layout => layout.nodeId === core.id)

  assert.equal(core.parentId, live.id)
  assert.equal(coreLayout.parentNodeId, live.id)
})

test('a review is arranged by the indexed dependencies between its files', async () => {
  const { proposalLayoutDependencies } = await import('./proposalPreview.ts')
  const files = [
    { id: 'proposal-file:p:m1', sourceFileId: 'file_a' },
    { id: 'proposal-file:p:m2', sourceFileId: 'file_b' },
    { id: 'proposal-file:p:m3' },
  ]
  const dependency = (src, dst, srcType = 'file', dstType = 'file') => ({ id: `${src}>${dst}`, src, dst, srcType, dstType, dependencyType: 'IMPORTS', weight: 1 })
  const result = proposalLayoutDependencies(files, [
    dependency('file_a', 'file_b'), dependency('file_a', 'file_outside'), dependency('system_x', 'infra_y', 'system', 'infra'),
  ])
  assert.deepEqual(result.map(d => [d.src, d.dst]), [['proposal-file:p:m1', 'proposal-file:p:m2']])
})
