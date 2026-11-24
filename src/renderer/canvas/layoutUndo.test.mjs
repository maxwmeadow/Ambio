import assert from 'node:assert/strict'
import test from 'node:test'
import { layoutUndoEntry, undoRowsWithReflow } from './layoutUndo.ts'
import { pushUndo, redoNext, undoLast, clearUndo } from './undoStack.ts'

const row = (nodeId, positionX) => ({
  nodeId, nodeType: 'system', parentNodeId: null, parentNodeType: null, containmentKind: 'root',
  positionX, positionY: 0, width: 200, height: 100, scale: 1, interiorScale: 1,
})

test('a move undoes to where the nodes were, and redoes back', async () => {
  clearUndo()
  const saved = []
  const entry = layoutUndoEntry({
    label: 'Move', before: [{ ...row('a', 10), workspaceId: 'ws', updatedAt: 1 }], after: [row('a', 90), row('new', 5)],
    save: async rows => { saved.push(rows.map(r => `${r.nodeId}@${r.positionX}`).join(',')) },
  })
  pushUndo(entry)
  assert.equal(await undoLast(), 'Move')
  assert.equal(await redoNext(), 'Move')
  // The node placed for the first time has nothing to go back to.
  assert.deepEqual(saved, ['a@10', 'a@90'])
})

test('nothing changed, or nothing had a place before, is not undoable', () => {
  const save = async () => {}
  assert.equal(layoutUndoEntry({ label: 'Move', before: [row('a', 10)], after: [row('a', 10)], save }), null)
  assert.equal(layoutUndoEntry({ label: 'Move', before: [], after: [row('a', 10)], save }), null)
})

test('undoing a drag out puts back the members that closed the gap behind it', async () => {
  clearUndo()
  const saved = []
  const at = (nodeId, positionX, width, placedBy, parentNodeId = 'alerts') => ({
    ...row(nodeId, positionX), width, parentNodeId, parentNodeType: 'system', containmentKind: 'part_of', placedBy,
  })
  // Restock is dragged out to Household; archd slides the Ambio-placed
  // Pantry Reminders into its place and tightens Pantry Alerts.
  const before = [at('restock', 12, 244, 'auto')]
  const reflowedBefore = [at('reminders', 268, 244, 'auto'), at('alerts', 12, 524, 'auto', 'household'), at('restock', 999, 1, 'auto')]
  const entry = layoutUndoEntry({
    label: 'Move',
    before: undoRowsWithReflow(before, reflowedBefore),
    after: [at('restock', 12, 244, 'hand', 'household')],
    save: async rows => { saved.push(rows.map(r => `${r.nodeId}@${r.positionX}/${r.width}:${r.placedBy}`).join(',')) },
  })
  pushUndo(entry)
  assert.equal(await undoLast(), 'Move')
  assert.equal(await redoNext(), 'Move')
  assert.deepEqual(saved, [
    // The dragged row keeps the gesture's own before; the neighbours return.
    'restock@12/244:auto,reminders@268/244:auto,alerts@12/524:auto',
    // Redo replays only the gesture; archd closes the gap again.
    'restock@12/244:hand',
  ])
})
