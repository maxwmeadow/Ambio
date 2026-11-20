import assert from 'node:assert/strict'
import test from 'node:test'
import { agentSignInModel } from './agentSignInModel.ts'

test('agent sign-in controls match the provider state', () => {
  const model = (phase, state = {}) => agentSignInModel({ hostId: 'claude-code', phase, ...state })
  assert.deepEqual(model('signedOut'), { text: 'Signed out', start: 'Sign in' })
  assert.deepEqual(model('signedIn', { account: 'agent@example.com', plan: 'Max', canSignOut: true }), {
    text: 'Signed in as agent@example.com (Max plan)', signOut: true,
  })
  assert.equal(model('signedIn', { message: 'API credentials', canSignOut: false }).signOut, false)
  assert.equal(model('waiting', { userCode: 'ABCD' }).userCode, 'ABCD')
  assert.equal(model('waiting', { acceptsCode: true }).acceptsCode, true)
  assert.equal(model('waiting').cancel, true)
  assert.deepEqual(model('failed', { message: 'Try another account.' }), { text: 'Try another account.', start: 'Try again' })
})
