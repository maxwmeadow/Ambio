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

