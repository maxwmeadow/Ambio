// Code the phone bundles must run in React Native: no Node built-ins, no
// Electron, no DOM globals, and no packages from the desktop's node_modules.
// Checks everything under src/shared/remote and every src/shared module the
// mobile app imports, following relative imports (plan §9.2).
import assert from 'node:assert/strict'
import { builtinModules } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const shared = path.resolve(here, '..')
const mobile = path.resolve(shared, '..', '..', 'mobile')

const sourceFile = file => /\.(ts|tsx)$/.test(file) && !/\.test\./.test(file)
const importsOf = text => [...text.matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1] ?? m[2] ?? m[3])

function walk(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) return []
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? walk(full) : sourceFile(full) ? [full] : []
  })
}

function resolveShared(from, spec) {
  const base = spec.startsWith('@shared/') ? path.join(shared, spec.slice('@shared/'.length)) : path.resolve(path.dirname(from), spec)
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

function sharedFilesTheAppUses() {
  const seen = new Set(walk(path.join(shared, 'remote')))
  const queue = [...seen]
  for (const file of walk(mobile)) {
    for (const spec of importsOf(fs.readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('@shared/')) continue
      const target = resolveShared(file, spec)
      assert.ok(target, `${path.relative(mobile, file)} imports ${spec}, which does not exist`)
      if (!seen.has(target)) { seen.add(target); queue.push(target) }
    }
  }
  while (queue.length) {
    const file = queue.pop()
    for (const spec of importsOf(fs.readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.') && !spec.startsWith('@shared/')) continue
      const target = resolveShared(file, spec)
      if (target && target.startsWith(shared) && !seen.has(target)) { seen.add(target); queue.push(target) }
    }
  }
  return [...seen]
}

const nodeBuiltins = new Set(builtinModules)
// A global, not a property: agy's usage JSON has a bucket.window, a context reading a window: size.
const domGlobals = /(?<![.\w$])(window|document|localStorage|sessionStorage|navigator\.clipboard)\b(?!\??:)/

test('shared code the phone bundles is portable', () => {
  const files = sharedFilesTheAppUses()
  assert.ok(files.some(file => file.endsWith(path.join('remote', 'protocol.ts'))))
  const problems = []
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8')
    const name = path.relative(shared, file)
    for (const spec of importsOf(text)) {
      if (spec.startsWith('.') || spec.startsWith('@shared/')) {
        const target = resolveShared(file, spec)
        if (!target || !target.startsWith(shared)) problems.push(`${name} imports ${spec}, outside src/shared`)
      } else if (spec.startsWith('node:') || nodeBuiltins.has(spec.split('/')[0])) {
        problems.push(`${name} imports the Node module ${spec}`)
      } else {
        problems.push(`${name} imports the package ${spec}; shared code the phone uses takes no dependencies`)
      }
    }
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const dom = code.match(domGlobals)
    if (dom) problems.push(`${name} uses the DOM global ${dom[1]}`)
  }
  assert.deepEqual(problems, [])
})
