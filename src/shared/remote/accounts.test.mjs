import assert from 'node:assert/strict'
import test from 'node:test'
import { allowanceNotice, isHostedRelay } from './accounts.ts'

const resetsAt = Date.UTC(2027, 0, 1)
const view = (relay, extra = {}) => ({ signedIn: true, plan: 'free', relay: { used: 0, allowance: 1000, resetsAt, allowed: true, ...relay }, ...extra })

test('the Free plan warns once at 80% of the relay allowance and once when it is used, each month', () => {
  assert.equal(allowanceNotice(view({ used: 799 })), undefined)
  const warning = allowanceNotice(view({ used: 800 }))
  assert.equal(warning.key, '2027-01:80')
  assert.match(warning.body, /Ambio Pro/)
  assert.equal(allowanceNotice(view({ used: 1000, allowed: false, reason: 'allowance' })).key, '2027-01:used')
  // Pro, a blocked account and a signed-out computer get no notice.
  assert.equal(allowanceNotice(view({ used: 900 }, { plan: 'pro' })), undefined)
  assert.equal(allowanceNotice(view({ used: 1000, allowed: false, reason: 'blocked' })), undefined)
  assert.equal(allowanceNotice({ signedIn: false }), undefined)
})

test('the hosted relay is known by its current and earlier addresses', () => {
  assert.ok(isHostedRelay('wss://relay.useambio.com'))
  assert.ok(isHostedRelay('wss://ambio-relay.maxwmeadow.workers.dev/v1/connect/x?token=y'))
  assert.ok(!isHostedRelay('wss://relay.example.com'))
})
