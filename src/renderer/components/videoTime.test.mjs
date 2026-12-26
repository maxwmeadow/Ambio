import test from 'node:test'
import assert from 'node:assert/strict'
import { videoTime } from './videoTime.ts'

test('a video moment reads as minutes and seconds, with hours only when there are some', () => {
  assert.deepEqual([0, 7.9, 100, 3723, NaN, Infinity].map(videoTime), ['0:00', '0:07', '1:40', '1:02:03', '0:00', '0:00'])
})
