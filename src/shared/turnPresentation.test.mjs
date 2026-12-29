import assert from 'node:assert/strict'
import test from 'node:test'
import { answerMessage } from './agentQuestions.ts'
import { answeredInTurn, betweenSteps, deliveryWorkItems, remoteWorkItems, stepView, tasksReturned, turnEnding, turnWork, workSummary } from './turnPresentation.ts'
import { classifyFailure, failureFrom } from './agentFailure.ts'

const agent = 'Claude Code'
const root = 'C:\\Users\\max\\Radial'

// The runs below are the ones that read differently on the desktop and the phone (2026-12-07).

test('a turn that did not start says why, wherever it is shown', () => {
  const failure = failureFrom('Update Claude Code to version 2.1.322 or later.')
  assert.equal(failure.class, 'other')
  assert.deepEqual(turnEnding({ agent, outcome: 'launch-failed', answered: false, failure, items: [] }),
    { tone: 'failed', text: "Claude Code didn't start. Update Claude Code to version 2.1.322 or later." })
  assert.equal(turnEnding({ agent, outcome: 'launch-failed', answered: false, items: [] }).text, "Claude Code didn't start.")
})

test('an error the agent printed and then reported is said once, in the ending', () => {
  const said = 'Failed to authenticate: OAuth session expired and could not be refreshed'
  assert.equal(classifyFailure(said).class, 'auth')
  const items = deliveryWorkItems([{ at: 1, kind: 'text', text: said }, { at: 2, kind: 'error', text: said }])
  const ending = turnEnding({ agent, outcome: 'failed', answered: false, items })
  assert.deepEqual(ending, { tone: 'failed', text: `Claude Code stopped. ${said}.`, says: said })
  assert.deepEqual(turnWork(items, { ending, settling: false }), [])
  // With the failure the run recorded, the same sentence.
  assert.equal(turnEnding({ agent, outcome: 'failed', answered: false, failure: failureFrom(said), items }).text, ending.text)
})

test('every way a turn ends without an answer has one sentence', () => {
  const end = (outcome, extra = {}) => turnEnding({ agent, outcome, answered: false, items: [], ...extra })
  assert.equal(end('completed').text, 'Claude Code finished without replying.')
  assert.deepEqual(end('stopped'), { tone: 'quiet', text: 'Stopped.' })
  assert.equal(end('failed').text, 'Claude Code stopped without an answer.')
  assert.equal(end('interrupted', { detail: 'Ambio restarted during this run.' }).text, 'Claude Code was cut off before it finished. Ambio restarted during this run.')
  assert.equal(end('unknown').text, 'Ambio lost track of Claude Code. Check on your computer before sending this again.')
  // A status note is not a reason.
  assert.equal(end('failed', { detail: 'The agent could not finish this turn.' }).text, 'Claude Code stopped without an answer.')
  assert.deepEqual(end('failed', { failure: { class: 'usage_limit', message: 'limit', retryable: true } }), { tone: 'usage', text: 'Out of usage.' })
  // Its reset has passed, and the client's own line for it is not said twice.
  const said = "You've hit your 5-hour limit, resets 7:50am"
  assert.deepEqual(end('failed', { failure: { class: 'usage_limit', message: 'limit', retryable: true, resetAt: '2026-01-01T00:00:00Z' }, items: [{ key: '1', kind: 'error', text: said }] }),
    { tone: 'usage', text: 'Ran out of usage.', says: said })
  // Tried again: the latest turn says it for them all. Carried on: it is over.
  const later = { failure: { class: 'usage_limit', message: 'limit', retryable: true, resetAt: '2099-01-01T00:00:00Z' } }
  assert.equal(end('failed', { ...later, next: 'again' }).text, '')
  assert.equal(end('failed', { ...later, next: 'went-on' }).text, 'Ran out of usage.')
  for (const outcome of ['starting', 'running', 'stopping', undefined]) assert.equal(end(outcome), undefined)
  assert.equal(turnEnding({ agent, outcome: 'failed', answered: true, items: [] }), undefined)
})

test('a step reads the same from a run and from the phone', () => {
  const event = { at: 1, id: 'claude:1', kind: 'tool', text: `Read \u00b7 ${root}\\memory\\project_architecture.md`, status: 'completed' }
  const desktop = stepView(deliveryWorkItems([event])[0], root, false)
  const phone = stepView(remoteWorkItems([{ id: 'claude:1', kind: 'tool', text: event.text, tool: { name: event.text, status: 'completed' } }])[0], root, false)
  assert.deepEqual(phone, desktop)
  assert.deepEqual({ verb: desktop.verb, name: desktop.name, about: desktop.about, state: desktop.state }, { verb: 'Read', name: 'project_architecture.md', about: 'memory', state: '' })
  // No separator is ever shown.
  const command = stepView({ key: 'b', kind: 'tool', text: 'Bash \u00b7 ls; head -c 6000 README.md', status: 'inProgress', input: 'ls' }, root, false)
  assert.deepEqual({ verb: command.verb, name: command.name, state: command.state }, { verb: 'Run', name: 'ls; head -c 6000 README.md', state: 'interrupted' })
  assert.deepEqual(command.details, [{ label: 'Asked', text: 'ls' }])
})

test('a failed tool call is a failed step, from a run or the host', () => {
  const [item] = deliveryWorkItems([{ at: 1, id: 'c:2', kind: 'error', text: 'Bash \u00b7 npm test', exitCode: 1, output: 'boom' }])
  const step = stepView(item, root, false)
  assert.equal(item.kind, 'tool')
  assert.equal(step.state, 'failed, exit 1')
  assert.deepEqual(step.details, [{ label: 'Error', text: 'boom' }])
})

test('the answer is not repeated in the work, and a finished turn sums its work up', () => {
  const items = deliveryWorkItems([
    { at: 1, kind: 'text', text: 'Reading first.' },
    { at: 2, id: 't', kind: 'tool', text: 'Glob \u00b7 *.md', status: 'completed' },
    { at: 3, kind: 'text', text: 'Radial is a colony sim.' },
  ])
  const work = turnWork(items, { answer: 'Radial is a colony sim.', settling: false })
  assert.deepEqual(work.map(item => item.text), ['Reading first.', 'Glob \u00b7 *.md'])
  assert.equal(workSummary(work, 0, 125_000), 'Worked for 2 min, 1 step')
  // While the turn may still answer, trailing prose waits.
  assert.deepEqual(turnWork(items, { settling: true }).map(item => item.kind), ['text', 'tool'])
})

test('a compaction stays where it happened in the work, is not a step, and is all a /compact turn has to say', () => {
  const compacted = { at: 2, kind: 'compacted', text: 'Claude Code compacted the conversation: 171K to 22K tokens' }
  const items = deliveryWorkItems([{ at: 1, id: 't', kind: 'tool', text: 'Bash', input: 'npm test', status: 'completed' }, compacted,
    { at: 3, id: 'u', kind: 'tool', text: 'Read', status: 'completed' }, { at: 4, kind: 'text', text: 'Done.' }])
  for (const during of [{ settling: true }, { answer: 'Done.', settling: false }]) assert.deepEqual(turnWork(items, during).map(item => item.kind), ['tool', 'compacted', 'tool'])
  assert.equal(workSummary(turnWork(items, { answer: 'Done.', settling: false })), 'Work, 2 steps')
  assert.equal(turnEnding({ outcome: 'completed', items: deliveryWorkItems([compacted]), agent }), undefined)
})

test('an answer given mid-turn stays beside the folded work, with what the agent said on hearing it', () => {
  const sent = answerMessage({ id: 'q1', about: 'Checkout', question: 'How long?', answer: '7 days' })
  const items = [{ key: '1', kind: 'tool', text: 'Edit a.ts' }, { key: '2', kind: 'sent', text: sent }, { key: '3', kind: 'text', text: 'Switching to 7 days.' }, { key: '4', kind: 'tool', text: 'Edit b.ts' }, { key: '5', kind: 'text', text: 'Done.' }]
  assert.deepEqual(answeredInTurn(items, 'Done.'), [{ answer: { id: 'q1', about: 'Checkout', question: 'How long?', answer: '7 days' }, said: 'Switching to 7 days.' }])
  assert.equal(answeredInTurn([items[1], items[4]], 'Done.')[0].said, undefined)
  assert.ok(turnWork(items, { settling: true }).some(item => item.kind === 'sent'))
  assert.ok(!turnWork(items, { answer: 'Done.', settling: false }).some(item => item.kind === 'sent'))
  const step = stepView({ key: '6', kind: 'tool', text: 'Ambio · screen', input: JSON.stringify({ op: 'ask', target: 'Checkout', question: 'How long?' }) }, undefined, false)
  assert.deepEqual([step.name, step.about], ['Asked you', 'How long?'])
})

test('a working turn always says what the agent is doing', () => {
  const done = { key: '1', kind: 'tool', text: 'Read', status: 'completed' }
  assert.equal(betweenSteps([done], 'Claude', 500), 'Thinking…')
  assert.equal(betweenSteps([done], 'Claude', 97_000), 'Thinking… 2 min')
  assert.equal(betweenSteps([done], 'Claude', 400_000), 'Nothing from Claude for 7 min. It may still be thinking.')
  assert.equal(betweenSteps([done, { key: '2', kind: 'text', text: 'So', live: true }], 'Claude', 0), 'Writing…')
  // A step, or thinking being shown, says it itself.
  assert.equal(betweenSteps([{ ...done, status: 'inProgress' }], 'Claude', 97_000), undefined)
  assert.equal(betweenSteps([{ key: '2', kind: 'thinking', text: 'Hm', live: true }], 'Claude', 0), undefined)
})

test('a command the agent is still writing is not waiting', () => {
  const step = stepView({ key: '1', kind: 'tool', text: 'Bash', status: 'writing' }, undefined, true)
  assert.deepEqual([step.verb, step.name, step.state, step.live], ['Run', 'a command', 'being written', true])
  assert.equal(stepView({ key: '1', kind: 'tool', text: 'Bash', status: 'writing' }, undefined, false).state, 'interrupted')
})

test('a team task that finished mid-turn stands where it came back, never as something the person said', () => {
  const items = [{ key: '1', kind: 'tool', text: 'Bash' }, { key: '2', kind: 'sent', text: 'Results from your team. ### Items (Executor, task task-1a) Done by Codex.' },
    { key: '3', kind: 'text', text: 'It is back.' }, { key: '4', kind: 'sent', text: 'Use the new names' }, { key: '5', kind: 'tool', text: 'Read' }]
  for (const settling of [true, false]) {
    assert.deepEqual(turnWork(items, { settling, teamTasks: new Set(['task-1a']) }).map(item => item.key), ['1', '2', '3', '4', '5'])
    assert.deepEqual(turnWork(items, { settling }).map(item => item.key), ['1', '3', '4', '5'], 'nothing raw where the view cannot draw it')
  }
  assert.deepEqual([...tasksReturned(items, new Set(['task-1a', 'task-2']))], [['2', ['task-1a']]])
  // Back again after a follow-up: one line, at the last.
  const again = [...items, { key: '6', kind: 'sent', text: 'Results from your team. Finished: task-1a, task-2 ### Items (Executor, task task-1a) Done' }]
  assert.deepEqual([...tasksReturned(again, new Set(['task-1a', 'task-2']))], [['6', ['task-1a', 'task-2']]])
})
