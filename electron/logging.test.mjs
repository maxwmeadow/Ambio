import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { RotatingLog, formatDiagnostics, installProcessLogging, isBrokenPipeError, redactHome } from './logging.ts'

test('a log rotates past its size limit and tails across backups', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-log-'))
  try {
    const log = new RotatingLog(path.join(dir, 'main.log'), 40, 2)
    for (let index = 0; index < 10; index++) log.write(`line ${index}`)
    assert.ok(fs.existsSync(path.join(dir, 'main.log.1')))
    assert.ok(!fs.existsSync(path.join(dir, 'main.log.3')))
    assert.deepEqual(log.tail(3), ['line 7', 'line 8', 'line 9'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('diagnostics never carry the home directory', () => {
  assert.equal(redactHome('/Users/sam/code/app and /Users/sam', '/Users/sam'), '~/code/app and ~')
  assert.equal(redactHome('C:\\Users\\sam\\repo', 'C:\\Users\\sam'), '~\\repo')
  const report = formatDiagnostics({
    appVersion: '0.1.0', electron: '31', chrome: '126', node: '20', platform: 'darwin', arch: 'arm64',
    osRelease: '24.0', locale: 'en-US', packaged: true, archdRunning: true, archdRestartsLastMinute: 0,
    projectCount: 2, logs: { main: [`opened ${os.homedir()}/secret-project`] },
  })
  assert.ok(!report.includes(os.homedir()))
  assert.match(report, /Ambio 0\.1\.0/)
})

test('broken stdout/stderr pipes stop console writes without looping', () => {
  const entries = []
  const log = { write: (line) => entries.push(line) }
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const proc = new EventEmitter()
  let errorCalls = 0
  let logCalls = 0
  const epipe = () => Object.assign(new Error('EPIPE: broken pipe, write'), { code: 'EPIPE' })
  const fakeConsole = {
    log: () => { logCalls++; throw epipe() },
    info: () => { logCalls++ },
    warn: () => { errorCalls++ },
    error: () => { errorCalls++; throw epipe() },
  }

  assert.equal(isBrokenPipeError(epipe()), true)
  assert.equal(isBrokenPipeError(new Error('other')), false)

  installProcessLogging(log, { console: fakeConsole, stdout, stderr, process: proc })

  fakeConsole.error('first stderr failure')
  fakeConsole.error('second stderr message')
  fakeConsole.log('first stdout failure')
  fakeConsole.info('second stdout message')
  proc.emit('uncaughtException', epipe())
  proc.emit('uncaughtException', new Error('boom'))
  proc.emit('unhandledRejection', new Error('rejected'))
  stdout.emit('error', epipe())
  stderr.emit('error', new Error('stream glitch'))

  assert.equal(errorCalls, 1)
  assert.equal(logCalls, 1)
  assert.ok(entries.some(line => line.includes('first stderr failure')))
  assert.ok(entries.some(line => line.includes('second stderr message')))
  assert.ok(entries.some(line => line.includes('first stdout failure')))
  assert.ok(entries.some(line => line.includes('second stdout message')))
  assert.ok(entries.some(line => line.includes('[main] uncaught exception:') && line.includes('boom')))
  assert.ok(entries.some(line => line.includes('[main] unhandled rejection:') && line.includes('rejected')))
  assert.ok(entries.some(line => line.includes('[main] stderr error:') && line.includes('stream glitch')))
})
