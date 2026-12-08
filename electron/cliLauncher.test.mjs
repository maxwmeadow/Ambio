import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'

import { installCliLauncher, launcherScript } from './cliLauncher.ts'

test('the launcher script passes every argument to the app', () => {
  assert.match(launcherScript('/Applications/Ambio.app/Contents/MacOS/Ambio', 'darwin'), /nohup "\/Applications\/Ambio\.app\/Contents\/MacOS\/Ambio" "\$@"/)
  assert.match(launcherScript('C:\\Ambio\\Ambio.exe', 'win32'), /start "" "C:\\Ambio\\Ambio\.exe" %\*/)
})

test('installs into a writable folder on PATH, or says exactly what to run', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-cli-'))
  try {
    const localBin = path.join(home, '.local', 'bin')
    fs.mkdirSync(localBin, { recursive: true })
    const installed = installCliLauncher({
      executable: '/opt/Ambio/ambio', configDir: path.join(home, '.ambio'), home,
      env: { PATH: ['/usr/bin', localBin].join(path.delimiter) }, platform: 'linux',
    })
    assert.ok(installed.ok, installed.detail)
    assert.equal(installed.path, path.join(localBin, 'ambio'))
    assert.match(fs.readFileSync(installed.path, 'utf8'), /\/opt\/Ambio\/ambio/)

    const manual = installCliLauncher({
      executable: '/opt/Ambio/ambio', configDir: path.join(home, '.ambio'), home,
      env: { PATH: '/usr/bin' }, platform: 'linux',
    })
    assert.equal(manual.ok, false)
    assert.match(manual.manual, /sudo ln -sf .*\.ambio[\\/]bin[\\/]ambio" \/usr\/local\/bin\/ambio/)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('on Windows the command goes on PATH with the installer’s script, using the installer’s copy when there is one', { skip: process.platform !== 'win32' }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-cli-win-'))
  const key = ['Software', 'AmbioCliLauncherTest', path.basename(home)].join('\\')
  const script = path.resolve('resources', 'windows', 'ambio-path.ps1')
  const pathOf = () => {
    const out = spawnSync('reg', ['query', `HKCU\\${key}`, '/v', 'Path'], { encoding: 'utf8' }).stdout ?? ''
    return out.match(/Path\s+REG_\w+\s+(.*)/)?.[1]?.trim() ?? ''
  }
  try {
    // Installed: the installer wrote bin\ambio.cmd beside Ambio.exe.
    const installDir = path.join(home, 'Programs', 'ambio')
    fs.mkdirSync(path.join(installDir, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(installDir, 'bin', 'ambio.cmd'), '@echo off\r\n')
    const installed = installCliLauncher({
      executable: path.join(installDir, 'Ambio.exe'), configDir: path.join(home, '.ambio'), home,
      platform: 'win32', pathScript: script, pathKey: key,
    })
    assert.ok(installed.ok, installed.detail)
    assert.equal(installed.path, path.join(installDir, 'bin', 'ambio.cmd'))
    assert.equal(pathOf(), path.join(installDir, 'bin'))
    assert.equal(fs.existsSync(path.join(home, '.ambio', 'bin')), false, 'no second copy beside the installer’s')

    // Unpacked from the zip: Ambio writes its own commands and puts that folder on PATH.
    const zipDir = path.join(home, 'Ambio-win')
    const unpacked = installCliLauncher({
      executable: path.join(zipDir, 'Ambio.exe'), configDir: path.join(home, '.ambio'), home,
      platform: 'win32', pathScript: script, pathKey: key,
    })
    assert.ok(unpacked.ok, unpacked.detail)
    const own = path.join(home, '.ambio', 'bin')
    assert.match(fs.readFileSync(path.join(own, 'ambio.cmd'), 'utf8'), /start "" ".*Ambio-win\\Ambio\.exe" %\*/)
    assert.match(fs.readFileSync(path.join(own, 'ambio'), 'utf8'), /Ambio-win\\Ambio\.exe" "\$@"/)
    assert.equal(pathOf(), [path.join(installDir, 'bin'), own].join(';'))

    // Without the script it says exactly which folder to add.
    const manual = installCliLauncher({ executable: path.join(zipDir, 'Ambio.exe'), configDir: path.join(home, '.ambio'), home, platform: 'win32' })
    assert.equal(manual.ok, false)
    assert.equal(manual.manual, own)
  } finally {
    spawnSync('reg', ['delete', 'HKCU\\Software\\AmbioCliLauncherTest', '/f'])
    fs.rmSync(home, { recursive: true, force: true })
  }
})
