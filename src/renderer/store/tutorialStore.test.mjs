import assert from 'node:assert/strict'
import test from 'node:test'

import { useTutorialStore } from './tutorialStore.ts'

test('showing the welcome records the offer, and taking the tour opens it at the start', () => {
  const store = useTutorialStore
  assert.equal(store.getState().welcome, false)
  assert.equal(store.getState().offered, false)

  store.getState().showWelcome()
  assert.equal(store.getState().welcome, true)
  assert.equal(store.getState().offered, true, 'first launch does not open the tutorial again')

  store.getState().dismissWelcome()
  assert.equal(store.getState().welcome, false)

  store.getState().go(5)
  store.getState().start(0)
  assert.equal(store.getState().open, true)
  assert.equal(store.getState().stop, 0)
})
