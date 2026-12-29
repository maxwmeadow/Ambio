import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AgentQuestions, MAX_OPEN } from './agentQuestions.ts'
import { answerMessage, answersLine, questionAnswers } from '../src/shared/agentQuestions.ts'

const until = async (check, what) => {
  for (let tries = 0; tries < 400; tries++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)) }
  assert.fail(`never: ${what}`)
}
const ASK = { question: 'Keep guest carts for how long?', target: 'Checkout', meanwhile: 'Building it to keep them 30 days', options: [{ label: '30 days', description: 'What the cookie allows' }, '7 days'] }

function world(t, options = {}) {
  const dir = options.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-questions-'))
  const desk = new Map(), told = [], sent = [], callers = { me: { client: 'codex', agent: 'Codex', teamTask: false, rootPath: '/w', allows: 'edits' }, task: { client: 'codex', agent: 'Codex', teamTask: true } }
  let fail = options.failRaise ?? 0
  const engine = new AgentQuestions(dir, {
    caller: (_workspaceId, id) => callers[id],
    places: async (_workspaceId, kind) => kind === 'sheet' ? [{ id: 'sh1', name: 'Plan' }] : [{ id: 's1', name: 'Checkout' }, { id: 's2', name: 'Search', within: 'A' }, { id: 's3', name: 'Search', within: 'B' }],
    raise: (question, signal) => {
      if (fail-- > 0) return Promise.reject(new Error('archd is starting'))
      return new Promise((resolve, reject) => { desk.set(question.id, answer => { desk.delete(question.id); resolve({ answer }) }); signal.addEventListener('abort', () => { desk.delete(question.id); reject(new Error('gone')) }) })
    },
    decide: async (question, answer) => { const waiting = desk.get(question.id); if (!waiting) return false; waiting(answer); return true },
    tell: (_workspaceId, threadId, id, text) => told.push({ threadId, id, text }),
    changed: (_workspaceId, questions) => sent.push(questions),
  }, { againMs: 5 })
  t.after(() => { engine.dispose(); if (!options.dir) fs.rmSync(dir, { recursive: true, force: true }) })
  return { dir, engine, desk, told, sent, ask: (args = {}, from = 'me') => engine.ask('p', from, { ...ASK, ...args }), only: () => engine.list('p')[0] }
}

test('an answer survives the ways a client records a message, and says whose words are whose', () => {
  const one = answerMessage({ id: 'q1', about: 'Cart & "Pay" <now>', question: 'Is a > b?', answer: 'Yes,\n\nalways' })
  assert.match(one, /what you will do with their answer/)
  assert.deepEqual(questionAnswers(one), [{ id: 'q1', about: 'Cart & "Pay" <now>', question: 'Is a > b?', answer: 'Yes,\n\nalways' }])
  // Claude's record folds whitespace and cuts the end.
  assert.equal(questionAnswers(one.replace(/\s+/g, ' '))[0].answer, 'Yes, always')
  const left = answerMessage({ id: 'q2', question: 'Which?', answer: '' })
  assert.match(left, /Keep to what you assumed/)
  assert.deepEqual(questionAnswers(`${one}\n\n${left}`).map(item => item.answer), ['Yes,\n\nalways', ''])
  assert.equal(questionAnswers('What does <ambio-answer id="x"> mean?'), undefined)
  assert.equal(questionAnswers('Hello'), undefined)
  assert.equal(answersLine(questionAnswers(left)), 'You left it to the agent: Which?')
})

test('a question waits without holding the agent, and its answer goes to the session that asked', async t => {
  const w = world(t)
  const { asked, on, next } = await w.ask()
  assert.equal(on, 'Checkout'); assert.match(next, /do not wait/)
  assert.deepEqual(w.only().about, { kind: 'system', id: 's1', name: 'Checkout' })
  assert.equal(w.only().allows, undefined)
  assert.deepEqual(w.engine.asking(), [{ workspaceId: 'p' }])
  assert.equal((await w.ask({ question: ASK.question.toUpperCase() })).asked, asked)
  await w.engine.answer('p', asked, ' 7 days ')
  await until(() => w.told.length, 'told')
  assert.equal(w.told[0].threadId, 'me')
  assert.equal(questionAnswers(w.told[0].text)[0].answer, '7 days')
  assert.equal(w.only().state, 'sending')
  w.engine.told('p', [asked], 'later')
  assert.equal(w.only().afterTurn, true)
  w.engine.told('p', [asked], 'received')
  assert.equal(w.only().state, 'received')
  // A second answer changes nothing.
  await w.engine.answer('p', asked, '30 days')
  assert.equal(w.told.length, 1); assert.equal(w.only().answer, '7 days')
  assert.deepEqual(w.engine.asking(), [])
})

test('a phone answers through the desk, and a blank answer leaves it to the agent', async t => {
  const w = world(t)
  const { asked } = await w.ask({ target: undefined })
  await until(() => w.desk.has(asked), 'at the desk')
  w.desk.get(asked)('')
  await until(() => w.told.length, 'told')
  assert.match(w.told[0].text, /left the question you asked to you/)
})

test('it is answered even while the daemon is away', async t => {
  const w = world(t, { failRaise: 1e9 })
  const { asked } = await w.ask()
  await w.engine.answer('p', asked, '7 days')
  assert.equal(w.told.length, 1)
})

test('an open question and an answer nobody read outlive a restart', async t => {
  const first = world(t)
  const a = await first.ask(), b = await first.ask({ question: 'Which currency?' })
  await first.engine.answer('p', b.asked, 'EUR')
  await until(() => first.told.length, 'told')
  first.engine.dispose()
  const again = world(t, { dir: first.dir, failRaise: 2 })
  again.engine.start()
  assert.deepEqual(again.told.map(item => item.id), [b.asked])
  await until(() => again.desk.has(a.asked), 'raised again')
})

test('what an agent may ask', async t => {
  const w = world(t)
  await assert.rejects(w.ask({}, 'task'), /team task/)
  await assert.rejects(w.ask({}, 'nobody'), /no turn running/)
  await assert.rejects(w.ask({ target: 'Search' }), /More than one system/)
  await assert.rejects(w.ask({ target: 'Nope' }), /no system named/)
  await assert.rejects(w.ask({ kind: 'file' }), /system or a sheet/)
  await assert.rejects(w.ask({ options: ['a', 'A'] }), /same label/)
  // One it cannot go on without is a card all the same.
  assert.match((await w.ask({ question: 'Which bank?', meanwhile: '' })).next, /end your turn/)
  assert.equal(w.engine.list('p')[0].meanwhile, undefined)
  await w.engine.ask('p', 'me', { withdraw: true })
  assert.equal((await w.ask({ kind: 'sheet', target: 'plan' })).on, 'Plan')
  for (let i = 1; i < MAX_OPEN; i++) await w.ask({ question: `Question ${i}?` })
  await assert.rejects(w.ask({ question: 'One more?' }), /open questions/)
  assert.deepEqual((await w.engine.ask('p', 'me', { withdraw: true, question: 'Question 1?' })).withdrawn, ['Question 1?'])
  w.engine.forget('me')
  assert.deepEqual(w.engine.list('p'), [])
  await until(() => !w.desk.size, 'the desk is clear')
})

test('a question asked with the client\u2019s own tool is kept and answered like any other', async t => {
  const w = world(t)
  const long = 'Which of these? '.repeat(60).trim()
  assert.equal(w.engine.asked('p', 'me', [{ question: 'Stop the game?', options: ['Yes', 'No', 'Yes'] }, { question: long, options: [] }]), true)
  assert.equal(w.engine.asked('p', 'me', [{ question: 'stop the game?', options: [] }]), true, 'asked again, it is the same question')
  assert.deepEqual(w.engine.list('p').map(item => [item.question, item.options.map(option => option.label), item.agent]), [['Stop the game?', ['Yes', 'No'], 'Codex'], [long, [], 'Codex']])
  await w.engine.answer('p', w.only().id, 'No')
  await until(() => w.told.length === 1, 'told')
  assert.deepEqual(questionAnswers(w.told[0].text).map(item => [item.question, item.answer]), [['Stop the game?', 'No']])
  // Nobody to answer: the conversation shows it as text.
  for (const [from, options] of [['task', []], ['gone', []], ['me', ['x'.repeat(201)]]]) assert.equal(w.engine.asked('p', from, [{ question: 'Now?', options }]), false)
})
