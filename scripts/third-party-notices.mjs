#!/usr/bin/env node
// Third-party notices and license policy.
//
// Ambio is MPL-2.0. Everything it ships - the npm packages in the app and
// MCP bundles, and the Go modules linked into archd - must be under a license
// on the list below or approved by name, and most of those licenses require
// their notice to travel with the software. This script checks the first and produces the
// second: out/licenses/THIRD_PARTY_NOTICES.txt, shipped with every build and
// shown in Help → Acknowledgements.
//
//   node scripts/third-party-notices.mjs          write notices, fail on a bad license
//   node scripts/third-party-notices.mjs --check  only check
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const OUT = path.join(ROOT, 'out', 'licenses', 'THIRD_PARTY_NOTICES.txt')
const CHECK_ONLY = process.argv.includes('--check')

// Licenses Ambio may ship with. GPL and AGPL code is not on the list: bundling
// it would put the whole app under that license. Anything else needs a human
// decision, so the build stops and says which package.
export const COMPATIBLE = new Set([
  'MIT', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'BlueOak-1.0.0',
  'CC0-1.0', 'Unlicense', 'Python-2.0', 'MPL-2.0', 'Zlib', 'CC-BY-4.0', 'WTFPL',
  'LGPL-2.1-or-later', 'LGPL-3.0-or-later',
  // File-level copyleft like MPL-2.0: elkjs, through Mermaid, taken under
  // EPL-2.0 and never its GPL alternative. EPL asks that recipients be told
  // where the source is, so the notices print it (Max, 2026-12-16).
  'EPL-2.0',
  // Fonts: the OFL allows bundling fonts with any software; they stay under
  // their own license as a separate work (the interface fonts).
  'OFL-1.1',
])

// Packages under other terms that Max approved by name, with the reason.
// Their own license text still goes into the notices.
export const APPROVED = new Map([
  ['@anthropic-ai/claude-agent-sdk', 'Anthropic commercial terms; runs the person\'s installed Claude Code (Max, 2026-11-19)'],
])

/** True when the package may ship: an allowed license, or approved by name. */
export function packageAllowed(entry) {
  return APPROVED.has(entry.name) || licenseAllowed(entry.license)
}

/** True when an SPDX expression allows use under at least one compatible license. */
export function licenseAllowed(expression) {
  if (!expression) return false
  const cleaned = expression.replace(/[()]/g, ' ').trim()
  // "A OR B": any one suffices. "A AND B": every part must be compatible.
  return cleaned.split(/\s+OR\s+/).some(alternative =>
    alternative.split(/\s+AND\s+/).every(part => COMPATIBLE.has(part.trim())))
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.|-|$)/i

function licenseTexts(dir) {
  let names = []
  try { names = fs.readdirSync(dir) } catch { return [] }
  return names
    .filter(name => LICENSE_FILE.test(name))
    .sort()
    .map(name => fs.readFileSync(path.join(dir, name), 'utf8').trim())
}

/** Whole npm packages omitted by the root package's Electron Builder file list. */
export function npmPackageExcluded(name, files) {
  const patterns = Array.isArray(files) ? files : [files]
  return patterns.some(pattern => {
    // Ignore an exclusion for a specific file or subfolder. The package can
    // still ship, and still needs its license checked.
    const directory = typeof pattern === 'string' && /^!(node_modules\/.*)\/\*\*(?:\/\*)?$/.exec(pattern)
    return !!directory && path.posix.matchesGlob(`node_modules/${name}`, directory[1])
  })
}

function npmPackages() {
  const { build } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const tree = JSON.parse(execFileSync('npm', ['ls', '--omit=dev', '--all', '--json'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32',
  }))
  const found = new Map()
  const walk = node => {
    for (const [name, child] of Object.entries(node.dependencies ?? {})) {
      if (npmPackageExcluded(name, build?.files)) {
        // A dependency of an excluded package may still be copied by the
        // packager (for example, from the top-level node_modules).
        walk(child)
        continue
      }
      const key = `${name}@${child.version}`
      if (found.has(key)) continue
      const dir = path.join(ROOT, 'node_modules', name)
      let manifest = null
      try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) } catch { /* optional, not installed here */ }
      if (manifest && manifest.version === child.version) {
        const texts = licenseTexts(dir)
        // A package that names no license is read from its license file, as
        // Go modules are (khroma ships an MIT file and no license field).
        const license = (typeof manifest.license === 'string'
          ? manifest.license
          : manifest.license?.type ?? manifest.licenses?.map(entry => entry.type ?? entry).join(' OR '))
          || texts.map(spdxFromText).find(Boolean)
        const repository = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url
        const sourceUrl = /\bEPL-/.test(license ?? '') ? manifest.homepage ?? repository : undefined
        found.set(key, { name, version: child.version, license, texts, source: 'npm', sourceUrl })
      }
      walk(child)
    }
  }
  walk(tree)
  return [...found.values()]
}

// Go module licenses are not declared in go.mod, so the text is read and the
// family recognised from it.
function spdxFromText(text) {
  if (/Apache License\s+Version 2\.0/i.test(text)) return 'Apache-2.0'
  if (/Permission is hereby granted, free of charge/i.test(text)) return 'MIT'
  if (/Redistribution and use in source and binary forms/i.test(text)) {
    return /Neither the name/i.test(text) ? 'BSD-3-Clause' : 'BSD-2-Clause'
  }
  if (/Mozilla Public License,? v(ersion)?\.? ?2\.0/i.test(text)) return 'MPL-2.0'
  return null
}

function goModules() {
  const lines = execFileSync('go', ['list', '-deps', '-f', '{{with .Module}}{{.Path}}|{{.Version}}|{{.Dir}}{{end}}', './cmd/archd'], {
    cwd: path.join(ROOT, 'archd-go'), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  }).split('\n')
  const found = new Map()
  for (const line of lines) {
    const [modulePath, version, dir] = line.trim().split('|')
    if (!modulePath || modulePath.startsWith('ambio.local') || found.has(modulePath)) continue
    const texts = licenseTexts(dir)
    found.set(modulePath, {
      name: modulePath, version, texts, source: 'go',
      license: texts.map(spdxFromText).find(Boolean) ?? null,
    })
  }
  return [...found.values()]
}

// Components copied into release resources as prebuilt artifacts.
function bundledComponents() {
  const build = fs.readFileSync(path.join(ROOT, 'adapters', 'java', 'build.mjs'), 'utf8')
  const version = /ASM_VERSION = '([^']+)'/.exec(build)?.[1] ?? 'unknown'
  const { optionalDependencies } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const openCodeVersions = new Set(Object.entries(optionalDependencies)
    .filter(([name]) => name.startsWith('opencode-'))
    .map(([, version]) => version))
  const openCode = [...openCodeVersions].map(version => ({
    name: 'OpenCode',
    version,
    license: 'MIT',
    texts: [fs.readFileSync(path.join(ROOT, 'scripts', 'licenses', `opencode-${version}.txt`), 'utf8').trim()],
    source: 'bundled',
  }))
  return [{
    name: 'org.ow2.asm (asm, asm-commons) in adapters/java/ambio-agent.jar',
    version,
    license: 'BSD-3-Clause',
    texts: [fs.readFileSync(path.join(ROOT, 'adapters', 'java', 'ASM-LICENSE.txt'), 'utf8').split('\n').slice(3).join('\n').trim()],
    source: 'bundled',
  }, ...openCode]
}

function main() {
  const npm = npmPackages()
  const wordmark = {
    name: 'Ambio wordmark (derived from Manrope)', version: '780', source: 'font', license: 'OFL-1.1',
    texts: [fs.readFileSync(path.join(ROOT, 'src/renderer/assets/branding/Manrope-OFL.txt'), 'utf8')],
  }
  const copilotMark = {
    name: 'GitHub Copilot mark (Primer Octicons)', version: '2026-10-23', source: 'asset', license: 'MIT',
    texts: [fs.readFileSync(path.join(ROOT, 'src/renderer/assets/connectors/GITHUB-COPILOT-LICENSE.txt'), 'utf8')],
  }
  const katexFonts = {
    name: 'KaTeX fonts', version: npm.find(entry => entry.name === 'katex')?.version ?? 'unknown', source: 'font', license: 'OFL-1.1',
    texts: [fs.readFileSync(path.join(ROOT, 'scripts', 'licenses', 'katex-fonts-OFL.txt'), 'utf8').trim()],
  }
  const dictation = {
    name: 'whisper.cpp, Whisper Base and Silero VAD', version: '1.9.3 / 5.1.2', source: 'bundled', license: 'MIT',
    texts: [fs.readFileSync(path.join(ROOT, 'scripts', 'licenses', 'dictation-MIT.txt'), 'utf8').trim()],
  }
  const packages = [...npm, ...goModules(), ...bundledComponents(), wordmark, copilotMark, katexFonts, dictation].sort((left, right) => left.name.localeCompare(right.name))
  const blocked = packages.filter(entry => !packageAllowed(entry))
  if (blocked.length > 0) {
    console.error('Third-party licenses Ambio cannot ship without a decision:')
    for (const entry of blocked) console.error(`  ${entry.source} ${entry.name}@${entry.version}: ${entry.license ?? 'unknown'}`)
    console.error('Remove the dependency, or confirm the license and add it to COMPATIBLE (or the package to APPROVED) in scripts/third-party-notices.mjs.')
    process.exit(1)
  }
  console.log(`Licenses OK: ${packages.length} third-party components.`)
  if (CHECK_ONLY) return

  const sections = packages.map(entry => [
    '-'.repeat(78),
    `${entry.name} ${entry.version}  (${entry.license})`,
    ...(entry.sourceUrl ? [`Source code: ${entry.sourceUrl}`] : []),
    '',
    entry.texts.length > 0 ? entry.texts.join('\n\n') : `Licensed under ${entry.license}. No license file was included in the distributed package.`,
  ].join('\n'))
  const header = [
    'THIRD-PARTY SOFTWARE NOTICES',
    '',
    'Ambio is open source under the Mozilla Public License 2.0.',
    'It includes the third-party components listed below, each under its own license.',
    'Electron and Chromium notices ship alongside the application as',
    'LICENSE.electron.txt and LICENSES.chromium.html.',
    '',
  ].join('\n')
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, `${header}\n${sections.join('\n\n')}\n`)
  console.log(`Wrote ${path.relative(ROOT, OUT)}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main()
