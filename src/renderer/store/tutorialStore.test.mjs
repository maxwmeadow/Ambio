import assert from 'node:assert/strict'
import test from 'node:test'

import { useTutorialStore } from './tutorialStore.ts'

test('the welcome is offered once, and taking the tour opens it at the start', () => {
  const store = useTutorialStore
  assert.equal(store.getState().welcome, false)

  store.getState().offerWelcome()
  assert.equal(store.getState().welcome, true)
  assert.equal(store.getState().offered, true)

  store.getState().dismissWelcome()
  store.getState().offerWelcome()
  assert.equal(store.getState().welcome, false, 'a second offer never shows it again')

  store.getState().go(5)
  store.getState().start(0)
  assert.equal(store.getState().open, true)
  assert.equal(store.getState().stop, 0)
})
