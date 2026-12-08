// The host core imports nothing from Electron, directly or through what it
// imports, so it can move into its own process and run without a window
// (docs/REMOTE_AND_MOBILE_PLAN.md §7.3, D12). Electron-only capabilities reach
// it through a supervisor interface instead.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const host = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(host, '..')
const specifiers = text => [...text.matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1] ?? m[2] ?? m[3])

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return walk(full)
    return /\.ts$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : []
  })
}

function resolve(from, spec) {
  const base = path.resolve(path.dirname(from), spec)
  return [base, `${base}.ts`, path.join(base, 'index.ts')].find(file => fs.existsSync(file) && fs.statSync(file).isFile())
}

test('the host core reaches nothing from Electron', () => {
  const seen = new Set(walk(host))
  const queue = [...seen]
  const problems = []
  while (queue.length) {
    const file = queue.pop()
    for (const spec of specifiers(fs.readFileSync(file, 'utf8'))) {
      if (spec === 'electron' || spec.startsWith('electron/') || spec.startsWith('@electron/')) {
        problems.push(`${path.relative(root, file)} imports ${spec}`)
      } else if (spec.startsWith('.')) {
        const target = resolve(file, spec)
        if (!target) problems.push(`${path.relative(root, file)} imports ${spec}, which does not resolve`)
        else if (!seen.has(target)) { seen.add(target); queue.push(target) }
      }
    }
  }
  assert.ok(seen.size > 3)
  assert.deepEqual(problems, [])
})
