#!/usr/bin/env node
// Run from the root of the checkout on the Floor. Only export creates a
// plaintext file, and only import changes the local map.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { daemonDataDir, daemonFetch } from '../electron/daemonAuth.ts'

async function main([op, file, ...options]) {
  if (!['export', 'preview', 'import'].includes(op) || !file ||
      (options.length && (options.length !== 2 || options[0] !== '--agent' || !options[1].trim()))) {
    throw new Error('Usage: node scripts/portable-map.mjs <export|preview|import> <file> [--agent <name>]')
  }
  const active = process.env.AMBIO_ACTIVE_PROJECT ?? join(daemonDataDir(), 'active_project.json')
  const { workspaceId } = JSON.parse(await readFile(active, 'utf8'))
  const actor = options.length ? { kind: 'agent', agent: options[1] } : { kind: 'human' }
  const request = { op, workspaceId, rootPath: process.cwd(), actor }
  if (op !== 'export') request.map = JSON.parse(await readFile(file, 'utf8'))

  const base = process.env.AMBIO_API_URL ?? 'http://127.0.0.1:7743'
  const response = await daemonFetch(new URL('/api/architecture/map', base), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request), redirect: 'error', signal: AbortSignal.timeout(120_000),
  })
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('The running Ambio daemon does not support portable maps. Rebuild and restart Ambio.')
  }
  const result = await response.json()
  if (!response.ok && !result.conflicts) throw new Error(result.error ?? 'Map request failed.')
  if (op === 'export') {
    await writeFile(file, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    console.log(`Exported ${result.systems.length} systems. Review the plaintext paths, descriptions and notes before sharing.`)
    return
  }
  console.log(JSON.stringify(result, null, 2))
  if (result.conflicts.length || result.missing.length) {
    throw new Error('No changes made. Resolve the conflicts or missing files and preview again.')
  }
  console.log(op === 'preview' ? 'Preview only. No changes made.' : 'Import complete.')
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
