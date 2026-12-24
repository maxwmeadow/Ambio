import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { packagedLaunch, stableCopy, temporaryPlace } from './agentLaunch.ts'

const place = facts => ({ packaged: true, platform: 'win32', execPath: '/app/Ambio', resourcesPath: '/app/resources', env: {}, ...facts })

test('an installed Ambio is started from where it is', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    assert.deepEqual(packagedLaunch(place({ platform }), '/app/resources/archd', 'ambio-mcp.mjs', '/unused'), {
      command: '/app/resources/archd', args: ['mcp-run', '/app/Ambio', path.join('/app/resources', 'mcp', 'ambio-mcp.mjs')],
    })
  }
})

test('an AppImage is started by the file itself, since its mount goes when Ambio closes', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-appimage-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const mount = path.join(root, '.mount_Ambio')
  const resources = path.join(mount, 'resources')
  fs.mkdirSync(resources, { recursive: true })
  const archd = path.join(resources, 'archd')
  fs.writeFileSync(archd, 'one')
  const launcher = path.join(root, 'launcher')
  const image = place({ platform: 'linux', resourcesPath: resources, env: { APPIMAGE: '/home/me/Ambio.AppImage', APPDIR: mount } })
  const launch = packagedLaunch(image, archd, 'ambio-mcp.mjs', launcher)
  assert.deepEqual(launch, { command: path.join(launcher, 'archd'), args: ['mcp-run', '/home/me/Ambio.AppImage', path.join('resources', 'mcp', 'ambio-mcp.mjs')] })
  for (const part of [launch.command, ...launch.args]) assert.ok(!part.includes('.mount_'), part)
  assert.equal(fs.readFileSync(launch.command, 'utf8'), 'one')
  // The next version replaces the copy; the same one is left alone.
  const before = fs.statSync(launch.command).ino
  packagedLaunch(image, archd, 'ambio-mcp.mjs', launcher)
  assert.equal(fs.statSync(launch.command).ino, before)
  fs.writeFileSync(archd, 'three')
  stableCopy(archd, launch.command)
  assert.equal(fs.readFileSync(launch.command, 'utf8'), 'three')
  assert.deepEqual(fs.readdirSync(launcher), ['archd'])
  // Another AppImage's variables, inherited by an unpacked Ambio, mean nothing.
  assert.equal(packagedLaunch({ ...image, resourcesPath: '/opt/ambio/resources' }, archd, 'ambio-mcp.mjs', launcher).command, archd)
})

test('a Mac copy that will not be there tomorrow is refused', () => {
  const mac = execPath => temporaryPlace(place({ platform: 'darwin', execPath }))
  assert.match(mac('/private/var/folders/x/AppTranslocation/1/d/Ambio.app/Contents/MacOS/Ambio'), /Applications folder/)
  assert.match(mac('/Volumes/Ambio 0.2.5/Ambio.app/Contents/MacOS/Ambio'), /Applications folder/)
  assert.equal(mac('/Applications/Ambio.app/Contents/MacOS/Ambio'), undefined)
  assert.equal(temporaryPlace(place({ packaged: false, platform: 'darwin', execPath: '/Volumes/work/node' })), undefined)
})
