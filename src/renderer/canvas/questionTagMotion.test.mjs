import assert from 'node:assert/strict'
import test from 'node:test'
import { advance, aim, nextPlace, TAG_HEIGHT, TAG_WIDTH, tagRect, tween } from './questionTagMotion.ts'

const view = { width: 1000, height: 700 }
const at = (x = 300, y = 200, width = 320, height = 180) => ({ node: { x, y, width, height }, shoulder: y + 14, left: width * 0.345 })
const above = { x: 380, y: 120, width: 200, height: 60 }, below = { x: 380, y: 384, width: 200, height: 60 }

test('a tag sits on the top edge, hangs from the bottom one, and else is a mark', () => {
  assert.deepEqual(tagRect('top', at().node, 214, 110), { x: 410, y: 164, width: TAG_WIDTH, height: TAG_HEIGHT })
  assert.equal(nextPlace('top', at(), view, [], true), 'top')
  assert.equal(nextPlace('top', at(), view, [above], true), 'bottom')
  assert.equal(nextPlace('top', at(), view, [above, below], true), 'mark')
  assert.equal(nextPlace('top', at(300, 200, 140), view, [], true), 'mark')
  assert.equal(nextPlace('top', at(300, 20), view, [], true), 'bottom', 'off the top of the map')
})

test('while the map moves it only ever shrinks; it changes sides or grows once still', () => {
  assert.equal(nextPlace('top', at(), view, [above], false), 'mark')
  assert.equal(nextPlace('mark', at(), view, [], false), 'mark')
  assert.equal(nextPlace('mark', at(), view, [], true), 'top')
  assert.equal(nextPlace('bottom', at(), view, [], false), 'bottom')
})

test('a mark needs more room to grow back than a tag needs to stay', () => {
  // 8 pixels clear of the tag's top.
  const close = { x: 420, y: 96, width: 200, height: 60 }
  assert.equal(nextPlace('top', at(), view, [close, below], true), 'top')
  assert.equal(nextPlace('mark', at(), view, [close, below], true), 'mark')
})

test('a value eases to where it is sent, and turns round from where it is', () => {
  const t = tween()
  aim(t, 1, 100, 0)
  assert.equal(advance(t, 50), true)
  const half = t.v
  assert.ok(half > 0.5 && half < 1)
  aim(t, 0, 100, 50)
  assert.equal(t.from, half)
  assert.equal(advance(t, 150), false)
  assert.equal(t.v, 0)
  aim(t, 1, 0, 200)
  assert.equal(t.v, 1)
})
