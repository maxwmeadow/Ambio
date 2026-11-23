import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { pathToFileURL } from 'node:url'
import { parseAmbioUrl, parseLaunchRequests } from './launchRequests.ts'

// Paths come back resolved the host's way (a drive letter on Windows).
const host = (...parts) => path.resolve(...parts)

test('ambio:// links open a folder or a known project, and nothing else', () => {
  assert.deepEqual(parseAmbioUrl('ambio://open?path=%2Fhome%2Fa%2Frepo'), { kind: 'path', path: host('/home/a/repo') })
  assert.deepEqual(parseAmbioUrl('ambio://project/3f2a-b1'), { kind: 'project', projectId: '3f2a-b1' })
  assert.equal(parseAmbioUrl('ambio://open?path=relative/dir'), null)
  assert.equal(parseAmbioUrl('ambio://project/../../etc'), null)
  assert.equal(parseAmbioUrl('ambio://delete?all=1'), null)
  assert.equal(parseAmbioUrl('https://example.com'), null)
})

test('command lines preserve each path, resolve relative paths, and identify web links', () => {
  const cwd = host('/home/a/repo')
  const absolute = host(cwd, 'src', 'has spaces.ts')
  assert.deepEqual(parseLaunchRequests(['ambio', '--inspect', '.', pathToFileURL(absolute).href, '--', '-config'], cwd), [
    { kind: 'path', path: cwd }, { kind: 'path', path: absolute }, { kind: 'path', path: host(cwd, '-config') },
  ])
  assert.deepEqual(parseLaunchRequests(['ambio', 'ambio://project/p1'], cwd), [{ kind: 'project', projectId: 'p1', fromLink: true }])
  // Development: electron . passes the app directory itself.
  assert.deepEqual(parseLaunchRequests(['electron', '.'], '/dev/Ambio', ['/dev/Ambio']), [])
  assert.deepEqual(parseLaunchRequests(['ambio'], cwd), [])
})
