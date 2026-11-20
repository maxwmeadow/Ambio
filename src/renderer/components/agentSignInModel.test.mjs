import assert from 'node:assert/strict'
import test from 'node:test'
import { agentSignInView } from './agentSignInModel.ts'

const hostId = 'antigravity-cli'
const show = (phase, state, canSignOut = false) => agentSignInView({ hostId, phase, ...state }, canSignOut)

test('signed-in and signed-out agents show the actions they support', () => {
  assert.equal(show('signedOut').start, 'Sign in')
  assert.equal(show('signedIn').message, 'Signed in')
  assert.equal(show('signedIn').signOut, false)
  assert.equal(show('signedIn', { account: 'example@example.test', plan: 'Pro' }, true).signOut, true)
  assert.match(show('signedIn', { account: 'example@example.test', plan: 'Pro' }).message, /Signed in as .*Pro/)
})

test('waiting offers the provider link, device code or paste field and cancellation', () => {
  const url = 'https://example.test/login'
  const device = show('waiting', { url, userCode: 'ABCD-1234' })
  assert.equal(device.url, url)
  assert.equal(device.userCode, 'ABCD-1234')
  assert.equal(device.acceptsCode, false)
  assert.equal(device.cancel, true)
  assert.equal(show('waiting', { acceptsCode: true }).acceptsCode, true)
  assert.equal(show('verifying', { url, acceptsCode: true }).url, undefined)
  assert.equal(show('verifying', { url, acceptsCode: true }).acceptsCode, false)
  assert.equal(show('verifying').cancel, true)
})

test('failures keep the provider message and offer retry', () => {
  const problem = show('failed', { message: 'Sign-in timed out.' })
  assert.equal(problem.message, 'Sign-in timed out.')
  assert.equal(problem.start, 'Try again')
  assert.equal(problem.cancel, false)
  assert.equal(show('unavailable').start, undefined)
})
