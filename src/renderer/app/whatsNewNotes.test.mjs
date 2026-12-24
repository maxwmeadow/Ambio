import assert from 'node:assert/strict'
import test from 'node:test'

import { noteGroups } from './whatsNewNotes.ts'

test('groups titled entries under their headings', () => {
  assert.deepEqual(noteGroups('### On your phone\n\n- **Add a project.** Make a new one,\n  or open a folder.\n- **Edit a team.**\n\n### Fixed\n- Plain **words** here.'), [
    { heading: 'On your phone', entries: [{ title: 'Add a project', detail: 'Make a new one, or open a folder.' }, { title: 'Edit a team', detail: '' }] },
    { heading: 'Fixed', entries: [{ title: '', detail: 'Plain **words** here.' }] },
  ])
})

test('leaves notes it cannot lay out to Markdown', () => {
  assert.equal(noteGroups('- A long sentence.\n- **Bold** at the start of one.'), null)
  assert.equal(noteGroups('A paragraph.\n\n- **Titled.** Entry.'), null)
})
