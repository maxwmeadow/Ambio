import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveFileChipAction } from './fileChipAction.ts'

test('clicking a file chip opens documents in Documents, mapped files on the map, and lines or unplaced files in Code', () => {
  assert.deepEqual(resolveFileChipAction({ hasLine: false, editorVisible: false, isDocument: true, onMap: false }), { kind: 'document' })
  assert.deepEqual(resolveFileChipAction({ hasLine: false, editorVisible: true, isDocument: true, onMap: false }), { kind: 'editor', wholeFile: true })
  assert.deepEqual(resolveFileChipAction({ hasLine: true, editorVisible: false, isDocument: true, onMap: false }), { kind: 'editor', wholeFile: false })
  assert.deepEqual(resolveFileChipAction({ hasLine: false, editorVisible: false, isDocument: false, onMap: true }), { kind: 'map' })
  assert.deepEqual(resolveFileChipAction({ hasLine: false, editorVisible: false, isDocument: false, onMap: false }), { kind: 'editor', wholeFile: true })
  assert.deepEqual(resolveFileChipAction({ hasLine: true, editorVisible: false, isDocument: false, onMap: true }), { kind: 'editor', wholeFile: false })
})
