import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { quoteArgument, runOnHiddenDesktop } from './hiddenDesktop.ts'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const windows = { skip: process.platform !== 'win32' && 'Windows desktops only' }
const run = (command, options) => runOnHiddenDesktop(root, command, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30_000, ...options })

test('arguments are quoted the way Windows programs read them', () => {
  assert.deepEqual(['plain', '', 'two words', 'say "hi"', 'C:\\a b\\', 'C:\\a\\'].map(quoteArgument),
    ['plain', '""', '"two words"', '"say \\"hi\\""', '"C:\\a b\\\\"', 'C:\\a\\'])
})

test('a command keeps its arguments, output and exit code', windows, () => {
  const args = ['two words', 'say "hi"', 'e2e[\\\\/]canvas', 'C:\\a b\\', '']
  const result = run([process.execPath, '-e', 'console.log(JSON.stringify(process.argv.slice(1))); console.error("problem"); process.exitCode = 7', ...args])
  assert.equal(result.status, 7, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), args)
  assert.match(result.stderr, /problem/)
})

test('it and what it starts are on another desktop than the person’s', windows, () => {
  // Reads the desktop's name; opens no window.
  const name = `Add-Type -Namespace T -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint id); [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId(); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformationW(IntPtr h, int i, System.Text.StringBuilder s, int n, out int m);'
    $s = New-Object Text.StringBuilder 256; $m = 0; [void][T.U]::GetUserObjectInformationW([T.U]::GetThreadDesktop([T.U]::GetCurrentThreadId()), 2, $s, 512, [ref]$m); $s.ToString()`
  const child = `process.stdout.write(require('node:child_process').execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ${JSON.stringify(name)}], { windowsHide: true }))`
  const result = run([process.execPath, '-e', child])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout.trim(), /^ambio-tests-\d+$/)
})

test('what a finished run left going is ended', windows, async () => {
  const result = run([process.execPath, '-e', `
    const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, windowsHide: true, stdio: 'ignore' })
    child.unref(); console.log(child.pid)`])
  assert.equal(result.status, 0, result.stderr)
  const alive = () => { try { process.kill(Number(result.stdout), 0); return true } catch { return false } }
  for (let tries = 0; tries < 50 && alive(); tries++) await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(alive(), false)
})
