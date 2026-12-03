import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { TurnSessions } from './turnSessions.ts'

function sessions(t, answers = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-turn-sessions-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const posted = []
  let next = 0
  const post = async (route, body) => {
    posted.push({ route, body })
    if (route === '/api/work/start') return answers.start ?? { status: 200, body: { id: `session-${++next}`, mapChanges: answers.mapChanges } }
    if (answers.finish) return answers.finish(body)
    return { status: 200, body: {} }
  }
  const file = path.join(directory, 'turn-sessions.json')
  return { posted, file, make: () => new TurnSessions(post, file) }
}

test('a turn opens a session for the agent and closes it with what the agent said', async t => {
  const { posted, make } = sessions(t)
  const turns = make()
  const opened = await turns.open({ workspaceId: 'ws', cwd: '/repo', agent: 'Antigravity CLI', goal: 'Add a PATCH route\nwith details' })
  assert.equal(opened.id, 'session-1')
  assert.deepEqual({ ...posted[0].body, ownerKey: undefined }, { workspaceId: 'ws', cwd: '/repo', agent: 'Antigravity CLI', goal: 'Add a PATCH route', ownerKey: undefined })
  assert.match(posted[0].body.ownerKey, /^ambio-turn:/)

  await turns.close('ws', opened.id, 'Added the route.')
  assert.deepEqual(posted[1], { route: '/api/work/finish', body: { workspaceId: 'ws', sessionId: 'session-1', ownerKey: posted[0].body.ownerKey, summary: 'Added the route.' } })
})

test('a session left open when Ambio quit is closed before the next turn in that project', async t => {
  const { posted, make } = sessions(t)
  await make().open({ workspaceId: 'ws', cwd: '/repo', agent: 'Codex', goal: 'Cut off' })
  // Ambio restarts.
  await make().open({ workspaceId: 'ws', cwd: '/repo', agent: 'Codex', goal: 'Next' })
  assert.deepEqual(posted.map(item => [item.route, item.body.sessionId ?? item.body.goal, item.body.summary]), [
    ['/api/work/start', 'Cut off', undefined],
    ['/api/work/finish', 'session-1', 'Cut off when Ambio closed.'],
    ['/api/work/start', 'Next', undefined],
  ])
})

test('a turn runs without a session when archd cannot open one', async t => {
  const { make } = sessions(t, { start: { status: 500, body: { error: 'down' } } })
  assert.deepEqual(await make().open({ workspaceId: 'ws', cwd: '/repo', agent: 'Codex', goal: 'x' }), {})
})

test("Ambio ends every project's cut-off turns when it starts, not only at the next turn", async t => {
  const { posted, file, make } = sessions(t)
  const before = make()
  await before.open({ workspaceId: 'a', cwd: '/a', agent: 'Codex', goal: 'One' })
  await before.open({ workspaceId: 'b', cwd: '/b', agent: 'Codex', goal: 'Two' })
  // Ambio restarts.
  await make().sweep()
  assert.deepEqual(posted.filter(item => item.route === '/api/work/finish').map(item => [item.body.workspaceId, item.body.sessionId, item.body.summary]), [
    ['a', 'session-1', 'Cut off when Ambio closed.'],
    ['b', 'session-2', 'Cut off when Ambio closed.'],
  ])
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [])
})

test('a sweep leaves turns running in this Ambio open', async t => {
  const { posted, make } = sessions(t)
  const turns = make()
  await turns.open({ workspaceId: 'ws', cwd: '/repo', agent: 'Codex', goal: 'Running' })
  await turns.sweep()
  assert.equal(posted.filter(item => item.route === '/api/work/finish').length, 0)
})

test('a session archd could not end stays listed and is ended by a later sweep', async t => {
  let reachable = false
  const { posted, file, make } = sessions(t, { finish: () => reachable ? { status: 200, body: {} } : { status: 404, body: { error: 'database schema 21, this build understands 20' } } })
  await make().open({ workspaceId: 'ws', cwd: '/repo', agent: 'Codex', goal: 'Cut off' })
  await make().sweep()
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).length, 1)
  reachable = true
  await make().sweep()
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [])
  assert.equal(posted.filter(item => item.route === '/api/work/finish').length, 2)
})

test('a session archd no longer has open is dropped from the list', async t => {
  const { file, make } = sessions(t, { finish: () => ({ status: 409, body: { error: 'no active work session' } }) })
  await make().open({ workspaceId: 'ws', cwd: '/repo', agent: 'Codex', goal: 'Cut off' })
  await make().sweep()
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [])
})
