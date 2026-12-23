import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { AgentScreen } from './agentScreen.ts'

const root = path.resolve('/work/shop'), worktree = path.resolve('/work/trees/shop-2')

function setup({ caller = { teamTask: false, rootPath: root }, state = 'in front', answer = () => ({ result: { ok: true } }), open = true } = {}) {
  const sent = []
  let ticket = 0
  const screen = new AgentScreen({
    window: () => open ? { state, send: request => { sent.push(request); const reply = answer(request); if (reply) queueMicrotask(() => screen.answered(request.ticket, reply)) } } : undefined,
    caller: () => caller, projectRoot: () => root, newTicket: () => `t${++ticket}`,
  }, 60)
  return { screen, sent, call: (op, args = {}) => screen.call('shop', 'mine', op, args) }
}

test('look asks the window, and says whether the person can see it', async () => {
  const { call, sent } = setup({ state: 'minimized' })
  assert.deepEqual(await call('look'), { ok: true, window: 'minimized' })
  assert.deepEqual(sent, [{ ticket: 't1', workspaceId: 'shop', threadId: 'mine', op: 'look' }])
})

test('a path is the project\'s, whether relative, absolute or in the caller\'s worktree', async () => {
  const { call, sent } = setup({ caller: { teamTask: false, rootPath: worktree } })
  for (const target of ['src\\app.ts', './src/app.ts', path.join(root, 'src', 'app.ts'), path.join(worktree, 'src', 'app.ts')]) {
    const result = await call('open', { kind: 'file', target, line: '4' })
    assert.equal(sent.at(-1).target, 'src/app.ts')
    assert.equal(sent.at(-1).line, 4)
    assert.match(result.checkout, /not the worktree/)
  }
  const before = sent.length
  for (const target of ['../secrets.txt', 'src/../../secrets.txt', path.resolve('/elsewhere/a.ts')]) await assert.rejects(call('open', { kind: 'file', target }), /outside this project/)
  assert.equal(sent.length, before)
})

test('opening behind another window says so; a team task may look and not open', async () => {
  assert.match((await setup({ state: 'behind other windows' }).call('open', { kind: 'changes' })).note, /not in front/)
  const task = setup({ caller: { teamTask: true } })
  await assert.rejects(task.call('open', { kind: 'system', target: 'Billing' }), /team task/)
  assert.ok(await task.call('look'))
})

test('a wrong call, an ended turn, no window and no answer each say what is wrong', async () => {
  const { call } = setup()
  await assert.rejects(call('peek'), /Unknown op/)
  await assert.rejects(call('open', { kind: 'window' }), /Give a kind/)
  await assert.rejects(call('open', { kind: 'sheet' }), /Give a target/)
  await assert.rejects(setup({ caller: null }).call('look'), /no turn running/)
  await assert.rejects(setup({ open: false }).call('look'), /no window open/)
  await assert.rejects(setup({ answer: () => undefined }).call('look'), /does not have this project open/)
  await assert.rejects(setup({ answer: () => ({ error: 'No terminal.' }) }).call('terminal', { tab: 2 }), /No terminal/)
})
