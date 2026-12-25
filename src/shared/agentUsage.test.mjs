import assert from 'node:assert/strict'
import test from 'node:test'
import { parseAntigravityUsage, parseClaudeUsage, parseCodexUsage, parseCopilotUsage, parseGrokBilling, parseGrokUsage, usageWarning } from './agentUsage.ts'

// Claude Code separates its fields with a middle dot; Ambio's own copy never uses one.
const DOT = String.fromCodePoint(183)

// What the clients printed on 2026-11-12 (Claude Code 2.1.322, agy 1.5.6, Codex 0.162.1).
const CLAUDE = [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  `Current session: 55% used ${DOT} resets Nov 12, 4:29am (America/New_York)`,
  `Current week (all models): 93% used ${DOT} resets Nov 14, 3:59am (America/New_York)`,
  `Current week (Fable): 0% used ${DOT} resets Nov 14, 4am (America/New_York)`,
  '',
  `Last 24h ${DOT} 805 requests ${DOT} 9 sessions`,
  `  96%  Start fresh when you switch tasks ${DOT} run /clear`,
].join('\n')

const AGY = JSON.stringify({ event: 'command_result', command: { name: 'usage', data: { groups: [
  { name: 'Gemini Models', buckets: [
    { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.9256, reset_time: '2026-11-17T17:47:55Z' },
    { id: 'gemini-5h', window: '5h', remaining_fraction: 0.9894, reset_time: '2026-11-12T09:52:50Z' },
  ] },
  { name: 'Claude and GPT models', buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '2026-11-19T05:22:05Z' }] },
] } } })

const AGY_USAGE_JSON = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.6876, reset_time: '2026-12-08T18:33:14Z' },
            { id: 'gemini-5h', window: '5h', remaining_fraction: 0.7871, reset_time: '2026-12-03T00:16:26Z' },
          ],
        },
      ],
    },
  },
})

const CODEX = { ordinaryUsageAllowed: true, rateLimits: { limitId: 'codex', primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1794476517 }, secondary: { usedPercent: 5, windowDurationMins: 10080, resetsAt: 1795041803 }, planType: 'plus' } }

test("Claude Code's /usage reads as its session and weekly windows; the rest of its report is left out", () => {
  assert.deepEqual(parseClaudeUsage(CLAUDE), [
    { label: '5-hour session', usedPercent: 55, resetsText: 'Nov 12, 4:29am (America/New_York)' },
    { label: 'Weekly', usedPercent: 93, resetsText: 'Nov 14, 3:59am (America/New_York)' },
    { label: 'Weekly (Fable)', usedPercent: 0, resetsText: 'Nov 14, 4am (America/New_York)' },
  ])
  assert.deepEqual(parseClaudeUsage('Not signed in'), [])
  // 2.1.358 says how far into each window it is, between the two.
  assert.deepEqual(parseClaudeUsage([
    `Current session: 47% used ${DOT} 38m of 5h ${DOT} resets Dec 25, 3pm (America/New_York)`,
    `Current week (all models): 22% used ${DOT} day 7 of 7 ${DOT} resets Dec 26, 4am (America/New_York)`,
    'Current week (Opus): 3.5% used',
  ].join('\r\n')), [
    { label: '5-hour session', usedPercent: 47, resetsText: 'Dec 25, 3pm (America/New_York)' },
    { label: 'Weekly', usedPercent: 22, resetsText: 'Dec 26, 4am (America/New_York)' },
    { label: 'Weekly (Opus)', usedPercent: 3.5 },
  ])
})

test("Antigravity's usage reads both `agy usage --json` and legacy stream-json as weekly and 5-hour windows", () => {
  assert.deepEqual(parseAntigravityUsage(`${AGY_USAGE_JSON}\n`), [
    { label: 'Weekly (Gemini Models)', usedPercent: 31.2, resetsAt: '2026-12-08T18:33:14Z' },
    { label: '5-hour (Gemini Models)', usedPercent: 21.3, resetsAt: '2026-12-03T00:16:26Z' },
  ])
  assert.deepEqual(parseAntigravityUsage(`{"event":"init"}\n${AGY}\n`), [
    { label: 'Weekly (Gemini Models)', usedPercent: 7.4, resetsAt: '2026-11-17T17:47:55Z' },
    { label: '5-hour (Gemini Models)', usedPercent: 1.1, resetsAt: '2026-11-12T09:52:50Z' },
    { label: 'Weekly (Claude and GPT models)', usedPercent: 0, resetsAt: '2026-11-19T05:22:05Z' },
  ])
  assert.deepEqual(parseAntigravityUsage('nothing useful'), [])
})

test("Codex's account limits read as its 5-hour and weekly windows and its plan", () => {
  const { windows, plan } = parseCodexUsage(CODEX)
  assert.equal(plan, 'Plus')
  assert.deepEqual(windows.map(window => [window.label, window.usedPercent]), [['5-hour', 1], ['Weekly', 5]])
  assert.equal(windows[0].resetsAt, new Date(1794476517 * 1000).toISOString())
  assert.deepEqual(parseCodexUsage({}), { windows: [] })
})

test("Copilot's quota reads as its monthly allowance; what is unlimited or not used by agents is left out", () => {
  const quota = (used, extra = {}) => ({ isUnlimitedEntitlement: false, entitlementRequests: 200, usedRequests: used, remainingPercentage: 100 - used / 2, resetDate: '2027-01-01T00:00:00.000Z', ...extra })
  const unlimited = { isUnlimitedEntitlement: true, entitlementRequests: -1, usedRequests: 0, remainingPercentage: 100 }
  assert.deepEqual(parseCopilotUsage({ quotaSnapshots: { chat: unlimited, completions: quota(40), premium_interactions: quota(10) } }),
    [{ label: 'Monthly allowance', usedPercent: 5, resetsAt: '2027-01-01T00:00:00.000Z' }])
  assert.deepEqual(parseCopilotUsage({ quotaSnapshots: { chat: quota(100), premium_interactions: quota(250) } }).map(window => [window.label, window.usedPercent]),
    [['Monthly allowance', 100], ['Chat, monthly', 50]])
  assert.deepEqual(parseCopilotUsage({ quotaSnapshots: { premium_interactions: unlimited } }), [])
  assert.deepEqual(parseCopilotUsage(undefined), [])
})

test('Grok usage is a number only when Grok gave one or left out a zero', () => {
  const period = { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: '2026-12-28T00:00:00Z' }
  const weekly = usedPercent => [{ label: 'Weekly', usedPercent, resetsAt: period.end }]
  assert.deepEqual(parseGrokBilling({ config: { currentPeriod: period }, subscription_tier: 'SuperGrok' }), { windows: weekly(0), plan: 'SuperGrok' })
  assert.deepEqual(parseGrokBilling({ config: { currentPeriod: period }, subscription_tier: 'Free' }).windows, [])
  assert.deepEqual(parseGrokBilling({ config: { currentPeriod: period } }).windows, [])
  assert.deepEqual(parseGrokBilling({ config: { monthlyLimit: { val: 200 }, used: { val: 50 } } }), { windows: [{ label: 'Monthly', usedPercent: 25 }] })
  assert.deepEqual(parseGrokBilling(undefined), { windows: [] })
  assert.deepEqual(parseGrokUsage('{"status":"ok","period":"weekly","usedPercent":0,"resetsAt":"2026-12-28T00:00:00Z"}'), { windows: weekly(0) })
  for (const output of ['', 'not json', '{"status":"unavailable"}', '{"status":"ok"}']) assert.deepEqual(parseGrokUsage(output), { windows: [] })
})

test('a window at or past 80% is called out', () => {
  const usage = windows => ({ hostId: 'x', label: 'x', state: 'read', windows, note: '' })
  assert.equal(usageWarning(usage(parseClaudeUsage(CLAUDE))), true)
  assert.equal(usageWarning(usage([{ label: 'Weekly', usedPercent: 79 }])), false)
})
