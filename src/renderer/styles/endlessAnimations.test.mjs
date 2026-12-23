import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'

/**
 * An animation that never ends must move in steps. A smooth one redraws the
 * window on every frame for as long as it is on screen, and a single 11px dot
 * halved the frame rate of everything else in the app.
 */

const root = new URL('../', import.meta.url)
const files = readdirSync(root, { recursive: true })
  .map(name => String(name).replaceAll('\\', '/'))
  .filter(name => /\.(css|tsx)$/.test(name))
  .map(name => [name, readFileSync(new URL(name, root), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')])
const styles = files.filter(([name]) => name.endsWith('.css')).map(([, text]) => text).join('\n')
const endless = files.flatMap(([name, text]) =>
  [...text.matchAll(/(?:animation: |')([\w-]+ [^;'`]*\binfinite\b[^;'`]*)/g)].map(match => ({ name, value: match[1] })))

test('endless animations move in steps', () => {
  assert.ok(endless.length > 20)
  assert.deepEqual(endless.filter(({ value }) => !/\bsteps\(/.test(value)), [])
})

test('endless animations name keyframes that exist', () => {
  assert.deepEqual(endless.filter(({ value }) => !styles.includes(`@keyframes ${value.split(' ')[0]} {`)), [])
})
