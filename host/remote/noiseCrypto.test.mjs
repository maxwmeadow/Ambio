import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const electronPath = (() => { try { return fs.readFileSync(path.resolve(here, '../../node_modules/electron/path.txt'), 'utf8').trim() } catch { return '' } })()
const electron = electronPath ? path.resolve(here, '../../node_modules/electron/dist', electronPath) : ''

// The computer runs Noise inside Electron, whose BoringSSL lacks ciphers plain Node has.
test('the computer completes a Noise handshake inside Electron', { skip: !electron || !fs.existsSync(electron) ? 'Electron is not installed' : false }, () => {
  const script = `
    const { nodeNoiseCrypto: c } = await import(${JSON.stringify(pathToFileURL(path.resolve(here, 'noiseCrypto.ts')).href)})
    const { Handshake } = await import(${JSON.stringify(pathToFileURL(path.resolve(here, '../../src/shared/remote/noise.ts')).href)})
    const psk = new Uint8Array(32).fill(7)
    const a = new Handshake(c, { pattern: 'XXpsk3', initiator: true, s: c.generateKeyPair(), psk })
    const b = new Handshake(c, { pattern: 'XXpsk3', initiator: false, s: c.generateKeyPair(), psk })
    b.readMessage(a.writeMessage()); a.readMessage(b.writeMessage()); b.readMessage(a.writeMessage())
    console.log(a.done && b.done ? 'done' : 'not done')
    process.exit(0)`
  const out = execFileSync(electron, ['--input-type=module', '-e', script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' })
  assert.equal(out.trim().split('\n').pop(), 'done')
})
