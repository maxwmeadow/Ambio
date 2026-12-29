import assert from 'node:assert/strict'
import test from 'node:test'
import { AMBIO_COMMANDS, commandCall, commandConnection, commandInput, commandLine, commandToken, matchCommands, placeCommand, remoteCommandCall, typedCommand, validCommandCall, withoutCommand } from './agentCommands.ts'

test('the menu opens while a command name is typed at the start of the box', () => {
  const name = (text, caret) => typedCommand(text, caret)?.name ?? null
  assert.equal(name('/'), '')
  assert.equal(name('/pla'), 'pla')
  assert.equal(name('/frontend-design:frontend-design'), 'frontend-design:frontend-design')
  assert.equal(name('/plan the cache'), null, 'once arguments start, the menu has done its job')
  assert.equal(name('use /plan'), 'plan', 'after other words too')
  assert.equal(name('/pla the cache', 4), 'pla', 'before other words')
  assert.equal(name('fix /pla the cache', 8), 'pla')
  assert.equal(name('fix\n/pla'), 'pla')
  assert.equal(name('fix /plan the', 7), null, 'not from inside a word')
  assert.equal(typedCommand('/fix the cart', 1, true).name, '', 'typed right before a word')
  assert.equal(typedCommand('use $rev').prefix, '$')
  for (const text of ['src/plan', 'and/or', '1/2', '/usr/bin', 'https://a']) assert.equal(name(text), null, text)
})

test('a command chosen in a message keeps what was written', () => {
  const pick = (text, token, caret, below) => placeCommand(text, typedCommand(text, caret), token, below)
  assert.equal(pick('/pla', '/plan'), '/plan ')
  assert.equal(pick('fix the cart /rev', '/review'), '/review fix the cart')
  assert.equal(pick('fix /rev the cart', '/review', 8), '/review fix the cart')
  assert.equal(pick('one\ntwo /rev', '/review'), '/review\none\ntwo')
  assert.equal(pick('fix the cart /rev', '/review', undefined, true), '/review\nfix the cart')
  assert.equal(pick('/rev', '/review', undefined, true), '/review ')
  const without = (text, caret) => withoutCommand(text, typedCommand(text, caret))
  assert.equal(without('fix the cart /plan'), 'fix the cart')
  assert.equal(without('fix /plan the cart', 9), 'fix the cart')
  assert.equal(without('/plan fix it', 5), 'fix it')
  assert.equal(placeCommand('/revfix the cart', typedCommand('/revfix the cart', 4, true), '/review'), '/review fix the cart')
})

test('matching is by name, names that start with what is typed first; descriptions only when asked', () => {
  const commands = [{ name: 'compact', description: 'Summarize' }, { name: 'replan', description: 'Plan again' }, { name: 'plan', description: 'Plan carefully' }, { name: 'goal', description: 'Run until the plan is done' }]
  assert.deepEqual(matchCommands('pl', commands).map(command => command.name), ['plan', 'replan'])
  assert.deepEqual(matchCommands('summ', commands).map(command => command.name), [])
  assert.deepEqual(matchCommands('summ', commands, 'description').map(command => command.name), ['compact'])
  assert.deepEqual(matchCommands('', AMBIO_COMMANDS).map(command => command.name), ['plan', 'worktree', 'new', 'attach', 'mcp', 'usage', 'usage-all'])
})

test("a message that starts with one of the agent's commands calls it; anything else is a plain message", () => {
  const commands = [{ name: 'plan', description: '' }, { name: 'ambio-build', description: '', path: 'C:/skills/ambio-build/SKILL.md' }]
  assert.deepEqual(commandCall('/plan the cache\nand the rest', commands), { name: 'plan', args: 'the cache', standalone: false })
  assert.deepEqual(commandCall('/ambio-build', commands), { name: 'ambio-build', args: '', standalone: true, path: 'C:/skills/ambio-build/SKILL.md' })
  assert.equal(commandCall('/unknown thing', commands), null)
  assert.equal(commandCall('plan the cache', commands), null)
  assert.equal(commandLine({ name: 'plan', args: 'the cache' }), '/plan the cache')
  assert.equal(commandLine({ name: 'compact', args: '' }), '/compact')
})

test('native command boundaries, namespaced collisions, skill tokens and connection support', () => {
  const plan = { name: 'plan', description: '' }
  const skill = { name: 'review', description: '', path: 'SKILL.md' }
  assert.deepEqual(commandInput('  /plan first\r\n second\n'), { prefix: '/', name: 'plan', args: 'first', remainder: 'second' })
  for (const text of ['/plan🚀', '/plan/the/path', '/plan?', '//plan', 'why /plan']) assert.equal(commandInput(text), null, text)
  assert.equal(commandToken(plan, 'antigravity-cli'), '/agent:plan')
  assert.equal(commandCall('/plan', [plan], 'antigravity-cli'), null)
  assert.deepEqual(commandCall('/agent:plan', [plan], 'antigravity-cli'), { name: 'plan', args: '', hostId: 'antigravity-cli', standalone: true })
  assert.equal(commandToken(skill, 'codex'), '$review')
  assert.equal(commandCall('$review', [{ name: 'review', description: '' }, skill], 'codex').path, 'SKILL.md')
  assert.equal(commandConnection('codex', { codexTransport: 'exec' }), undefined)
  assert.equal(commandConnection('antigravity-cli', {}), 'acp')
  assert.equal(commandConnection('copilot-cli', { transport: 'print' }), undefined)
  assert.equal(commandConnection('cursor-cli', {}), undefined)
  assert.equal(commandConnection('muse', {}), 'muse')
})

test('a command call from the page is checked before it reaches an agent', () => {
  assert.deepEqual(validCommandCall({ name: 'plan', args: 'x' }), { name: 'plan', args: 'x' })
  assert.equal(validCommandCall({ name: 'plan; rm -rf', args: '' }), undefined)
  assert.equal(validCommandCall({ name: 'plan', args: 'two\nlines' }), undefined)
  assert.equal(validCommandCall('plan'), undefined)
})

test('a remote message starting with a listed token names that command, without a path', () => {
  const commands = [{ name: 'deploy', description: '', token: '$deploy' }, { name: 'plan', description: '', token: '/agent:plan' }]
  assert.deepEqual(remoteCommandCall('$deploy staging', commands, 'codex'), { name: 'deploy', args: 'staging', standalone: true, hostId: 'codex' })
  assert.deepEqual(remoteCommandCall('/agent:plan' + String.fromCharCode(10) + 'the cache', commands, 'codex'), { name: 'plan', args: '', standalone: false, hostId: 'codex' })
  assert.equal(remoteCommandCall('/deploy staging', commands, 'codex'), null)
  assert.equal(remoteCommandCall('deploy', commands, 'codex'), null)
})
