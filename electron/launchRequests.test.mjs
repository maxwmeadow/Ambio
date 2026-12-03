import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { pathToFileURL } from 'node:url'
import { parseAmbioUrl, parseLaunchRequests, resolvePathLaunch } from './launchRequests.ts'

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

test('resolvePathLaunch routes directories to projects and keeps cross-project or standalone files in the current window', () => {
  // Directories always open (or register) a project.
  assert.deepEqual(resolvePathLaunch({ kind: 'directory', ownerProjectId: 'proj-b', activeProjectId: 'proj-a' }), {
    mode: 'open-project',
    projectId: 'proj-b',
  })
  assert.deepEqual(resolvePathLaunch({ kind: 'directory', ownerProjectId: null, activeProjectId: null, inWindow: true }), {
    mode: 'open-project',
    projectId: null,
  })

  // While Project A is active, files inside A open as project tabs, and files outside A open standalone.
  assert.deepEqual(resolvePathLaunch({ kind: 'file', ownerProjectId: 'proj-a', activeProjectId: 'proj-a' }), {
    mode: 'project-file',
    projectId: 'proj-a',
  })
  assert.deepEqual(resolvePathLaunch({ kind: 'file', ownerProjectId: 'proj-b', activeProjectId: 'proj-a' }), {
    mode: 'standalone-file',
  })
  assert.deepEqual(resolvePathLaunch({ kind: 'file', ownerProjectId: 'proj-b', activeProjectId: 'proj-a', inWindow: true }), {
    mode: 'standalone-file',
  })
  assert.deepEqual(resolvePathLaunch({ kind: 'file', ownerProjectId: null, activeProjectId: 'proj-a', inWindow: true }), {
    mode: 'standalone-file',
  })

  // With no active project, external launches open a registered project in Code, while in-window opens stay standalone.
  assert.deepEqual(resolvePathLaunch({ kind: 'file', ownerProjectId: 'proj-b', activeProjectId: null }), {
    mode: 'project-file',
    projectId: 'proj-b',
  })
  assert.deepEqual(resolvePathLaunch({ kind: 'file', ownerProjectId: 'proj-b', activeProjectId: null, inWindow: true }), {
    mode: 'standalone-file',
  })
  assert.deepEqual(resolvePathLaunch({ kind: 'file', ownerProjectId: null, activeProjectId: null }), {
    mode: 'standalone-file',
  })
})
