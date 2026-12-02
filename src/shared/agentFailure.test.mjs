import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyFailure, mergeFailure, parseResetAt } from './agentFailure.ts'

// A fixed local noon, so clock times are read the same way everywhere.
const now = new Date(2026, 11, 1, 12, 0, 0).getTime()

test('every client says it is out of usage in words the classifier knows', () => {
  for (const text of [
    "You've hit your 5-hour limit · resets 10pm (America/New_York)",
    'Claude AI usage limit reached|1764633600',
    'You have reached your Antigravity quota for this period. QUOTA_EXHAUSTED',
    '[429] RESOURCE_EXHAUSTED: Resource has been exhausted (e.g. check quota).',
    "You've hit your usage limit. Upgrade to Pro or try again at Nov 20th, 2026 12:48 AM.",
    'Error: insufficient_quota: You exceeded your current quota',
    'codexErrorInfo: usageLimitExceeded',
    'subscription_sharing_usage_limit_exceeded',
    'API Error: 429 Too Many Requests',
    'Rate limited. Please try again in 3h 20m.',
    'You are out of credits for this month.',
  ]) {
    assert.equal(classifyFailure(text, now)?.class, 'usage_limit', text)
  }
})

test('account, network and ordinary errors are not usage limits', () => {
  assert.equal(classifyFailure('Not logged in. Please run /login', now)?.class, 'auth')
  assert.equal(classifyFailure('401 Unauthorized: invalid api key', now)?.class, 'auth')
  assert.equal(classifyFailure('socket hang up', now)?.class, 'transient')
  assert.equal(classifyFailure('overloaded_error: Overloaded', now)?.class, 'transient')
  assert.equal(classifyFailure('The file exceeds the size limit for a single read.', now), undefined)
  assert.equal(classifyFailure('Context window limit: compacting.', now), undefined)
  assert.equal(classifyFailure('Port 4290 is busy', now), undefined)
  assert.equal(classifyFailure('', now), undefined)
})

test('reset times are read from the wording clients use', () => {
  const at = text => parseResetAt(text, now)
  const local = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString()
  assert.equal(at('resets 10pm'), local(1, 22))
  assert.equal(at('resets 9am'), local(2, 9))
  assert.equal(at('resets Dec 3, 4:29am'), local(3, 4, 29))
  assert.equal(at('try again in 3h 20m'), new Date(now + (3 * 60 + 20) * 60_000).toISOString())
  assert.equal(at('please retry in 45 minutes'), new Date(now + 45 * 60_000).toISOString())
  assert.equal(at('reset after 1h 5m'), new Date(now + 65 * 60_000).toISOString())
  assert.equal(at('quota resets at 2026-12-01T21:00:00Z'), '2026-12-01T21:00:00.000Z')
  const epoch = Math.floor(now / 1000) + 3600
  assert.equal(at(`resetsAt: ${epoch}`), new Date(epoch * 1000).toISOString())
  assert.equal(at('no time here'), undefined)
})

test('a structured failure keeps its facts over the text classifier', () => {
  const merged = mergeFailure({ class: 'usage_limit', message: 'Claude Code is out of usage.', retryable: true },
    { class: 'usage_limit', message: 'text', resetAt: '2026-12-01T22:00:00.000Z', retryable: true })
  assert.equal(merged.message, 'Claude Code is out of usage.')
  assert.equal(merged.resetAt, '2026-12-01T22:00:00.000Z')
})
