import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { directTurnPrompt, turnAnswer } from './directTurn.ts'
import { attachmentReference } from '../src/shared/attachments.ts'

const place = { withConversation: true }
/** The prompt without the notes Ambio adds for a new session, which follow the request. */
const asked = prompt => prompt.split('\n\n---\n\nThe person did not write the rest')[0]

test('a turn is exactly what the person wrote: no inbox, no lead-in, no reply format', () => {
  for (const note of ['How does checkout talk to payments?', 'Add a retry to the payment client']) {
    const prompt = directTurnPrompt({ note }, place)
    assert.equal(asked(prompt), note)
  }
  const prompt = directTurnPrompt({ note: 'Add a retry' }, place)
  for (const word of ['get_inbox', 'reply_to_canvas', 'messageHandle', 'work order', 'lease', 'claim', 'This is a', '## Request', 'You are working on', 'Say what you did']) assert.ok(!prompt.includes(word), word)
})

test('a request that starts with a command keeps its heading, so it never reads as a second command', () => {
  assert.equal(asked(directTurnPrompt({ note: '/goal Fix the fixture' }, place)), '## Request' + String.fromCharCode(10, 10) + '/goal Fix the fixture')
})

test('only /plan says anything before the request', () => {
  const plan = asked(directTurnPrompt({ note: 'Split the store into its own system', plan: true }, place))
  assert.match(plan, /^Plan this first, without changing any files\. Draw the plan on an Ambio sheet[^\n]*\n\nSplit the store into its own system$/)
})

test('a new session is told once that its images are shown; a continued one already knows', () => {
  const fresh = directTurnPrompt({ note: 'Chart the bundle sizes' }, place)
  assert.match(fresh, /^Chart the bundle sizes\n\n---\n\nThe person did not write the rest of this message[^\n]*\n\n## Showing images\n\n/, 'the request still comes first, as typed')
  assert.match(fresh, /!\[short caption\]\(path\)/)
  assert.ok(!directTurnPrompt({ note: 'Chart the bundle sizes' }, { withConversation: false }).includes('Showing images'))
  assert.equal(directTurnPrompt({ note: 'Chart the bundle sizes' }, { withConversation: false }), 'Chart the bundle sizes')
})

test('a fresh session is given the conversation so far; a continued one is not', () => {
  const request = {
    note: 'And refunds?',
    conversation: [{ request: 'How does checkout work?', reply: 'Checkout calls the payment client.', agent: 'codex' }],
    conversationOmitted: 2,
  }
  const fresh = directTurnPrompt(request, place)
  assert.match(fresh, /## The conversation so far/)
  assert.match(fresh, /They asked: How does checkout work\?/)
  assert.match(fresh, /## Request\n\nAnd refunds\?/, 'after earlier turns the request has a heading')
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
    note: 'Build the plan', selection, sentSheetName: 'Checkout plan', context: '{"sheet":"Checkout plan"}',
    review: { decision: 'reopened', note: 'Keep the old endpoint' }, priorReply: 'I removed the endpoint.',
  }, place)
  assert.match(prompt, /asked for changes:\n\nKeep the old endpoint/)
  assert.match(prompt, /The earlier answer was:\n\nI removed the endpoint\./)
  assert.match(prompt, /the pasted log/)
  assert.ok(prompt.includes(`File ${file}`))
  assert.match(prompt, /system "Payments" \(sys-1\)/)
  assert.match(prompt, /## Sheet "Checkout plan"[\s\S]*\{"sheet":"Checkout plan"\}/)
})

test('a sheet too large for the prompt is read with Ambio\'s tools instead', () => {
  const prompt = directTurnPrompt({ note: 'Build it', sentSheetName: 'Big', context: 'x'.repeat(70_000) }, place)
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

test('a turn carries no map briefing or reply guidance, and an earlier plan turn says it was one', () => {
  const prompt = directTurnPrompt({ note: 'Add a PATCH route' }, place)
  for (const word of ['start_work', 'update_work', 'Since you last worked here', 'Write concise']) assert.ok(!prompt.includes(word), word)
  const after = directTurnPrompt({ note: 'Go ahead', conversation: [{ plan: true, request: 'Split the store', reply: 'Drew it.' }] }, place)
  assert.match(after, /They asked for a plan: Split the store/)
})

test('a sent sheet reaches the prompt as its build plan, notes and context names, not its frozen JSON', async () => {
  const { sentSheetText } = await import('./directTurn.ts')
  const frozen = JSON.stringify({
    sheet: { name: 'Export' },
    nodes: [
      { id: 's1', type: 'system', name: 'Billing', planned: false, sheet: { x: 10, y: 20, scale: 1 }, liveFloor: { id: 's1', uri: 'sys://Platform API/Billing', layout: { x: 1, y: 2, scale: 1 } } },
      { id: 'f1', type: 'file', name: 'api/routes.ts', planned: false, sheet: { x: 0, y: 0, scale: 1 }, liveFloor: { id: 'f1', uri: 'file://api/routes.ts', path: 'api/routes.ts' } },
      { id: 'planned:p1', type: 'system', name: 'CSV Export', planned: true, sheet: { x: 5, y: 5, scale: 1 } },
    ],
    notes: [{ body: 'Keep HTTP in the API.', author: 'user' }],
  })
  const spec = '# Build spec - sheet "Export" (rev 3)\n\n## Target additions\n\n### system "CSV Export" [PLANNED]\n\n1 element(s) awaiting realization. Use Sheet containment and the live Floor context to place the design; Ambio reconciles automatically as code appears and the user watches members turn green.\n\n## Sheet placement in live Floor context\n```json\n' + frozen + '\n```\n'
  const text = sentSheetText(`${frozen}\n${spec}`)
  assert.equal(text, [
    '# Build spec - sheet "Export" (rev 3)\n\n## Target additions\n\n### system "CSV Export" [PLANNED]\n\n1 element(s) awaiting realization.',
    '## Notes on the sheet\n\n- (user) Keep HTTP in the API.',
    'Shown on the sheet for context: Platform API > Billing; api/routes.ts',
  ].join('\n\n'))
  assert.equal(sentSheetText('{"sheet":"Checkout plan"}'), '{"sheet":"Checkout plan"}', 'anything else is passed on as it is')
})

test('only a new conversation is asked for a title, and only where Ambio reads the reply', () => {
  const first = { note: 'Add a PATCH route' }
  assert.match(directTurnPrompt(first, { withConversation: true, title: true }), /<ambio-title>Title here<\/ambio-title>/)
  assert.doesNotMatch(directTurnPrompt(first, { withConversation: true }), /ambio-title/, 'Ambio chat names its own conversations')
  const later = { ...first, conversation: [{ request: 'Start the tracker', reply: 'Done.' }] }
  assert.doesNotMatch(directTurnPrompt(later, { withConversation: false, title: true }), /ambio-title/)
  assert.doesNotMatch(directTurnPrompt({ ...first, conversationOmitted: 3 }, { withConversation: true, title: true }), /ambio-title/)
  assert.doesNotMatch(directTurnPrompt({ ...first, review: { decision: 'reopened', note: 'Try again' } }, { withConversation: true, title: true }), /ambio-title/)
})
