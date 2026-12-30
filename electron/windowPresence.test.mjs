import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve: (specifier, context, next) => specifier === 'electron' ? { url: 'data:text/javascript,export const powerMonitor = {}', shortCircuit: true } : next(specifier, context),
})
const { inSight } = await import('./windowPresence.ts')

const handle = Buffer.alloc(8)
handle.writeBigUInt64LE(4242n)
const window = (patch = {}) => ({
  isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => false,
  getNativeWindowHandle: () => handle, webContents: { executeJavaScript: async () => 'visible' }, ...patch,
})
const sources = (patch = {}) => ({ platform: 'win32', locked: () => false, shown: async () => 0, ...patch })

test('a window in plain sight on another display is in sight without the keyboard', async () => {
  const asked = []
  assert.equal(await inSight(window(), sources({ shown: async id => { asked.push(id); return 100 } })), true)
  assert.deepEqual(asked, ['4242'])
  assert.equal(await inSight(window(), sources({ shown: async () => 8 })), false)
})

test('the window with the keyboard is in sight without asking', async () => {
  assert.equal(await inSight(window({ isFocused: () => true }), sources({ shown: async () => assert.fail('asked') })), true)
})

test('minimized, closed, or behind a locked screen is out of sight', async () => {
  const shown = async () => 100
  assert.equal(await inSight(null, sources({ shown })), false)
  assert.equal(await inSight(window({ isMinimized: () => true }), sources({ shown })), false)
  assert.equal(await inSight(window({ isFocused: () => true }), sources({ shown, locked: () => true })), false)
})

test('macOS goes by the page; where it is not known, the person is told', async () => {
  assert.equal(await inSight(window(), sources({ platform: 'darwin' })), true)
  assert.equal(await inSight(window({ webContents: { executeJavaScript: async () => 'hidden' } }), sources({ platform: 'darwin' })), false)
  assert.equal(await inSight(window(), sources({ platform: 'linux' })), false)
  assert.equal(await inSight(window(), sources({ shown: async () => { throw new Error('gone') } })), false)
})
