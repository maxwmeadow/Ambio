import assert from 'node:assert/strict'
import test from 'node:test'
import { elicitationForm, fit, grokForm } from './acpQuestions.ts'

const choices = (...names) => names.map(name => ({ const: name.toLowerCase(), title: name }))

test('text is cut to a number of bytes without splitting a character', () => {
  assert.equal(fit('short', 10), 'short')
  for (const text of ['x'.repeat(500), 'é'.repeat(300), '🚀'.repeat(200)]) {
    const cut = fit(text, 400)
    assert.ok(Buffer.byteLength(cut) <= 400, text.slice(0, 2))
    assert.ok(cut.endsWith('…') && !cut.includes('\uFFFD') && cut.isWellFormed())
  }
})

// Shapes agy 1.6.1 sent.
test('Antigravity\'s questions are its field titles, and own words go in the field beside each', () => {
  const form = elicitationForm({ mode: 'form', message: 'The agent has 2 questions.', requestedSchema: { type: 'object', properties: {
    q1: { type: 'string', title: 'Which colour?', oneOf: choices('Red', 'Blue') }, q1_other: { type: 'string', title: 'Other' },
    q2: { type: 'array', title: 'Which sizes?', items: { anyOf: choices('Small', 'Large') } }, q2_other: { type: 'string', title: 'Other' },
  } } })
  assert.deepEqual(form.questions, [
    { question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] },
    { question: 'Which sizes?', multiSelect: true, options: [{ label: 'Small' }, { label: 'Large' }] },
  ])
  assert.deepEqual(form.reply({ 'Which colour?': 'Blue', 'Which sizes?': 'Small, Large' }), { action: 'accept', content: { q1: 'blue', q2: ['small', 'large'] } })
  assert.deepEqual(form.reply({ 'Which colour?': 'Teal', 'Which sizes?': 'Small, and a huge one' }), { action: 'accept', content: { q1_other: 'Teal', q2_other: 'Small, and a huge one' } })
  assert.deepEqual(form.declined, { action: 'decline' })
})

// Shapes Copilot CLI 1.0.129 sent.
test('Copilot\'s one question is its message, and several keep it as their heading', () => {
  const one = elicitationForm({ message: 'Which colour do you prefer?', requestedSchema: { type: 'object', properties: { colour: { type: 'string', title: 'Colour', enum: ['Red', 'Blue'] } } } })
  assert.deepEqual(one.questions, [{ question: 'Which colour do you prefer?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }] }])
  assert.deepEqual(one.reply({ 'Which colour do you prefer?': 'Teal' }), { action: 'accept', content: { colour: 'Teal' } })
  const several = elicitationForm({ message: 'About the shirt', requestedSchema: { type: 'object', properties: {
    sizes: { type: 'array', title: 'Sizes', items: { type: 'string', enum: ['S', 'L'] } }, notify: { type: 'boolean', title: 'Notify you?' }, count: { type: 'integer', title: 'How many?' },
  } } })
  assert.deepEqual(several.questions.map(item => [item.question, item.header, item.options?.map(option => option.label)]), [
    ['Sizes', 'About the shirt', ['S', 'L']], ['Notify you?', undefined, ['Yes', 'No']], ['How many?', undefined, undefined],
  ])
  assert.deepEqual(several.reply({ Sizes: 'L', 'Notify you?': 'No', 'How many?': '3' }), { action: 'accept', content: { sizes: ['L'], notify: false, count: 3 } })
})

test('questions keep to the desk\'s limits and to texts of their own, and a form with nothing to fill in is not asked', () => {
  const form = elicitationForm({ message: '', requestedSchema: { properties: { a: { type: 'string', title: 'Name' }, b: { type: 'string', title: 'Name' }, c: { type: 'string', title: 'é'.repeat(900) } } } })
  assert.deepEqual(form.questions.slice(0, 2).map(item => item.question), ['Name', 'Name (2)'])
  assert.ok(Buffer.byteLength(form.questions[2].question) <= 1000)
  assert.deepEqual(form.reply({ 'Name (2)': 'Second' }).content, { b: 'Second' })
  assert.equal(elicitationForm({ message: 'Hello', requestedSchema: { properties: {} } }), undefined)
  assert.equal(elicitationForm({ mode: 'url', url: 'https://example.com', requestedSchema: { properties: { a: {} } } }), undefined)
  assert.equal(elicitationForm(undefined), undefined)
})

// From Grok's published source; not run against a real Grok.
test('Grok\'s questions are answered with its own labels and notes', () => {
  const form = grokForm({ questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue', description: 'Like the sky' }] }, { question: 'Which sizes?', multiSelect: true, options: [{ label: 'S' }, { label: 'L' }] }] })
  assert.deepEqual(form.questions[0], { question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue', description: 'Like the sky' }] })
  assert.deepEqual(form.reply({ 'Which colour?': 'Teal', 'Which sizes?': 'S, L' }), {
    outcome: 'accepted', answers: { 'Which colour?': ['Other'], 'Which sizes?': ['S', 'L'] }, annotations: { 'Which colour?': { notes: 'Teal' } },
  })
  assert.deepEqual(form.declined, { outcome: 'cancelled' })
  assert.equal(grokForm({ questions: [] }), undefined)
})
