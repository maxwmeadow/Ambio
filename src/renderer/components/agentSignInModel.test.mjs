import test from 'node:test'
import assert from 'node:assert/strict'
import { signInControls, signInPlanText, signInStatusText } from './agentSignInModel.ts'

test('sign-in controls follow the provider state and capabilities', () => {
  const state = (phase, extra) => ({ hostId: 'codex', phase, ...extra })
  const signedIn = state('signedIn', { account: 'person@example.test', plan: 'Plus', canSignOut: true })
  assert.equal(signInStatusText(signedIn), 'Signed in as person@example.test')
  assert.equal(signInPlanText(signedIn), 'Plus plan')
  assert.equal(signInPlanText({ ...signedIn, plan: 'Max plan' }), 'Max plan')
  assert.equal(signInStatusText(state('signedOut')), 'Signed out')
  assert.equal(signInStatusText(state('signedOut'), true), undefined)
  assert.equal(signInControls(signedIn).signOut, true)
  assert.equal(signInControls(signedIn).visible, true)
  assert.equal(signInControls(signedIn, true).visible, false)
  assert.equal(signInControls(state('signedOut'), true).visible, true)
  assert.equal(signInControls(state('signedIn', { message: 'Codex uses an API key.' })).signOut, false)
  assert.equal(signInControls(state('signedOut')).start, 'Sign in')
  assert.equal(signInControls(state('failed')).start, 'Try again')

  const wait = state('waiting', { url: 'https://auth.openai.com/device', canUseDeviceCode: true })
  assert.equal(signInControls(wait).useDeviceCode, true)
  assert.equal(signInControls(wait).cancel, true)
  assert.equal(signInControls(wait).url, wait.url)
  const device = { ...wait, userCode: 'ABCD-1234' }
  assert.equal(signInControls(device).userCode, 'ABCD-1234')
  assert.equal(signInControls(device).useDeviceCode, false)
  const paste = { ...wait, hostId: 'antigravity-cli', acceptsCode: true }
  assert.equal(signInControls(paste).acceptsCode, true)
  assert.equal(signInControls(paste).useDeviceCode, false)
  assert.equal(signInControls(state('starting')).cancel, true)
  assert.equal(signInControls(state('verifying')).cancel, true)
})
