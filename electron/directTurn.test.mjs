import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { directTurnPrompt, turnAnswer } from './directTurn.ts'
import { attachmentReference } from '../src/shared/attachments.ts'

const place = { projectName: 'Shop', projectRoot: path.resolve('shop'), withConversation: true }

test('a turn gives the agent the request itself, with no inbox to claim or reply through', () => {
  const prompt = directTurnPrompt({ note: 'How does checkout talk to payments?', mode: 'ask' }, place)
  assert.match(prompt, /How does checkout talk to payments\?/)
  assert.match(prompt, /This is a question\. Answer it; do not change files/)
  assert.ok(prompt.includes(`"Shop" at ${place.projectRoot}`))
  for (const word of ['get_inbox', 'reply_to_canvas', 'messageHandle', 'work order', 'lease', 'claim']) assert.ok(!prompt.includes(word), word)
})

test('a build is told Ambio records its changes, so it does not report checks', () => {
  const prompt = directTurnPrompt({ note: 'Add a retry to the payment client', mode: 'build' }, place)
  assert.match(prompt, /Ambio records what you change/)
  assert.match(prompt, /do not need to list files or checks/)
})

test('a fresh session is given the conversation so far; a continued one is not', () => {
  const request = {
    note: 'And refunds?', mode: 'ask',
    conversation: [{ mode: 'ask', request: 'How does checkout work?', reply: 'Checkout calls the payment client.', agent: 'codex' }],
    conversationOmitted: 2,
  }
  const fresh = directTurnPrompt(request, place)
  assert.match(fresh, /## The conversation so far/)
  assert.match(fresh, /They asked \(ask\): How does checkout work\?/)
  assert.match(fresh, /codex answered: Checkout calls the payment client\./)
  assert.match(fresh, /2 earlier turns left out/)
  assert.ok(fresh.indexOf('How does checkout work?') < fresh.indexOf('And refunds?'))
  assert.doesNotMatch(directTurnPrompt(request, { ...place, withConversation: false }), /conversation so far/)
})

test('requested changes, attachments, map references and the sheet travel with the turn', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-turn-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const pasted = path.join(dir, 'paste.txt')
  fs.writeFileSync(pasted, 'the pasted log')
  const file = path.join(dir, 'notes.md')
  fs.writeFileSync(file, '# notes')
  const selection = JSON.stringify([
    attachmentReference({ path: pasted, kind: 'text', label: 'Pasted text' }),
    attachmentReference({ path: file, kind: 'file', label: 'notes.md' }),
    'ambio://system/sys-1?label=Payments',
  ])
  const prompt = directTurnPrompt({
    note: 'Build the plan', mode: 'build', selection, sentSheetName: 'Checkout plan', context: '{"sheet":"Checkout plan"}',
    review: { decision: 'reopened', note: 'Keep the old endpoint' }, priorReply: 'I removed the endpoint.',
  }, { ...place, checkoutPath: path.join(dir, 'worktree') })
  assert.match(prompt, /asked for changes:\n\nKeep the old endpoint/)
  assert.match(prompt, /The earlier answer was:\n\nI removed the endpoint\./)
  assert.match(prompt, /the pasted log/)
  assert.ok(prompt.includes(`File ${file}`))
  assert.match(prompt, /system "Payments" \(sys-1\)/)
  assert.match(prompt, /## Sheet "Checkout plan"[\s\S]*\{"sheet":"Checkout plan"\}/)
  assert.ok(prompt.includes(`Git worktree at ${path.join(dir, 'worktree')}`))
})

test('a sheet too large for the prompt is read with Ambio\'s tools instead', () => {
  const prompt = directTurnPrompt({ note: 'Build it', mode: 'build', sentSheetName: 'Big', context: 'x'.repeat(70_000) }, place)
  assert.match(prompt, /too large to include here; read it with Ambio's edit_sheet/)
  assert.ok(prompt.length < 10_000)
})

test('the answer is the last thing the agent wrote', () => {
  assert.equal(turnAnswer([
    { at: 1, kind: 'text', text: 'Let me look.' },
    { at: 2, kind: 'tool', text: 'Read a.ts' },
    { at: 3, kind: 'text', text: '  Checkout calls payments.  ' },
    { at: 4, kind: 'thinking', text: 'done' },
  ]), 'Checkout calls payments.')
  assert.equal(turnAnswer([{ at: 1, kind: 'tool', text: 'Read a.ts' }]), '')
})

test('what the person changed on the map since the agent last worked here comes before the request', () => {
  const prompt = directTurnPrompt({ note: 'Add a PATCH route', mode: 'build' }, { ...place, briefing: '## Since you last worked here\n\n- Orders was renamed Checkout' })
  assert.ok(prompt.indexOf('## Since you last worked here') < prompt.indexOf('## Request'))
  for (const word of ['start_work', 'update_work']) assert.ok(!prompt.includes(word), word)
})
