import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { appImageDesktopEntry, appImageDesktopIntegration } from './desktopIntegration.ts'

test('AppImage registers as a per-user candidate and can be moved or removed', t => {
  const fixture = fs.mkdtempSync(join(tmpdir(), 'ambio-desktop-integration-'))
  t.after(() => fs.rmSync(fixture, { force: true, recursive: true }))
  const icon = join(fixture, 'icon.png')
  fs.writeFileSync(icon, 'fixture icon')
  const options = { executable: join(fixture, 'Ambio 100%.AppImage'), dataHome: fixture, icon, home: fixture }
  const entry = join(fixture, 'applications', 'com.ambio.app-appimage.desktop')
  assert.deepEqual(appImageDesktopIntegration(options, 'refresh'), { available: true, enabled: false })
  assert.deepEqual(appImageDesktopIntegration(options, 'enable'), { available: true, enabled: true })
  const original = fs.readFileSync(entry, 'utf8')
  assert.match(original, /Ambio 100%%\.AppImage" --no-sandbox %U/)
  assert.match(original, /MimeType=text\/plain;.*application\/json;/)
  assert.equal(fs.existsSync(join(fixture, 'applications', 'mimeapps.list')), false)

  const moved = { ...options, executable: join(fixture, 'Ambio updated.AppImage') }
  assert.equal(appImageDesktopIntegration(moved, 'refresh').enabled, true)
  assert.match(fs.readFileSync(entry, 'utf8'), /Ambio updated\.AppImage/)
  assert.equal(appImageDesktopIntegration(moved, 'disable').enabled, false)
  assert.equal(fs.existsSync(entry), false)
  fs.writeFileSync(entry, '[Desktop Entry]\nName=User-installed Ambio\n')
  assert.match(appImageDesktopIntegration(options, 'enable').detail, /managed outside/)
  assert.match(fs.readFileSync(entry, 'utf8'), /User-installed Ambio/)
})

test('rejects a path that would inject an additional desktop entry field', () => {
  assert.throws(() => appImageDesktopEntry('/tmp/a\nExec=unexpected', '/tmp/icon.png'), /control character/)
})
