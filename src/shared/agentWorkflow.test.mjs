import test from 'node:test'
import assert from 'node:assert/strict'
import { AGENT_GUIDE, AGENT_IN_APP_GUIDE, AGENT_IN_APP_SUMMARY, AGENT_SUMMARY, AGENT_SUMMARY_LIMIT } from './agentWorkflow.ts'

// Codex lists a deferred MCP server by the first line of its instructions only.
test('the guide opens with a summary line a deferred-tool listing can show whole', () => {
  const first = AGENT_GUIDE.split('\n')[0]
  assert.equal(first, AGENT_SUMMARY)
  assert.ok(first.length <= AGENT_SUMMARY_LIMIT, `${first.length} characters`)
  assert.doesNotMatch(first, /^#/)
  for (const word of ['architecture', 'systems', 'Unsorted', 'map']) assert.match(first, new RegExp(word))
})

test('an agent Ambio runs is told first that it can see the window, within the same limit', () => {
  const [first] = AGENT_IN_APP_GUIDE.split('\n')
  assert.equal(first, AGENT_IN_APP_SUMMARY)
  assert.ok(first.length <= AGENT_SUMMARY_LIMIT, `${first.length} characters`)
  assert.ok(!AGENT_IN_APP_GUIDE.includes(AGENT_SUMMARY))
  assert.match(AGENT_IN_APP_GUIDE, /call screen \(look, or terminal\)/)
})
