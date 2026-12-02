import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const timingFile = new URL('../tests/e2e/timings.json', import.meta.url)
const recorded = JSON.parse(readFileSync(timingFile, 'utf8'))

// Playwright's JSON reporter supplies titles and locations for both --list and
// test runs. Match by title so edits elsewhere in a spec don't lose timings.
function* selectors(suites, titles = []) {
  for (const suite of suites) {
    for (const spec of suite.specs ?? []) {
      const names = [...titles, spec.title]
      if (names.some(name => name !== name.trim() || /[›\r\n]/.test(name))) {
        throw new Error(`Test title cannot be represented in a Playwright test list: ${spec.title}`)
      }
      yield { name: [spec.file, ...names].join(' › '), tests: spec.tests }
    }
    yield* selectors(suite.suites ?? [], [...titles, ...(suite.line ? [suite.title] : [])])
  }
}

const args = process.argv.slice(2)
if (args[0] === '--record' && args.length > 1) {
  const timings = new Map()
  for (const file of args.slice(1)) {
    const report = JSON.parse(readFileSync(file, 'utf8'))
    for (const { name, tests } of selectors(report.suites)) {
      // Retries also use runner time. Preserve a previous observation if the
      // test was skipped or the reporter had no completed attempt.
      const duration = tests.flatMap(test => test.results)
        .filter(result => !['skipped', 'interrupted'].includes(result.status))
        .reduce((sum, result) => sum + result.duration, 0)
      if (timings.has(name)) throw new Error(`Test appears in multiple reports: ${name}`)
      if (duration > 0 || recorded[name] > 0) timings.set(name, duration || recorded[name])
    }
  }
  if (!timings.size) throw new Error('No Playwright timings found')
  const sorted = [...timings].sort(([a], [b]) => a.localeCompare(b, 'en'))
  writeFileSync(timingFile, `${JSON.stringify(Object.fromEntries(sorted), null, 2)}\n`)
} else {
  const [countArg, output] = args
  const count = Number(countArg)
  if (args.length !== 2 || !Number.isInteger(count) || count < 1) {
    throw new Error('Usage: node scripts/playwright-shards.mjs <shard count> <output directory> or --record <JSON reports...>')
  }
  const report = JSON.parse(execFileSync(process.execPath, [
    'node_modules/@playwright/test/cli.js', 'test', '--list', '--reporter=json', '--forbid-only',
  ], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: '', PLAYWRIGHT_JSON_OUTPUT_DIR: '', PLAYWRIGHT_JSON_OUTPUT_NAME: '' } }))
  const tests = [...selectors(report.suites)].map(({ name }) => name)
  const names = new Set(tests)
  if (names.size !== tests.length || tests.length < count) throw new Error('Expected distinct tests for every shard')
  for (const name of tests) {
    const parts = name.split(' › ')
    if (parts.some((_, index) => index > 1 && names.has(parts.slice(0, index).join(' › ')))) {
      throw new Error(`Playwright test matches another test's selector: ${name}`)
    }
  }

  // Assign the longest remaining test to the shard with the least work.
  // New or renamed tests get the median recorded duration on this suite.
  const known = tests.map(name => recorded[name]).filter(time => time > 0).sort((a, b) => a - b)
  const estimate = known[Math.floor(known.length / 2)] ?? 5_000
  const duration = name => recorded[name] ?? estimate
  tests.sort((a, b) => duration(b) - duration(a) || a.localeCompare(b, 'en'))
  const shards = Array.from({ length: count }, () => ({ tests: [], duration: 0 }))
  for (const test of tests) {
    const shard = shards.reduce((least, candidate) => candidate.duration < least.duration ? candidate : least)
    shard.tests.push(test)
    shard.duration += duration(test)
  }

  mkdirSync(output, { recursive: true })
  for (const [index, shard] of shards.entries()) {
    writeFileSync(join(output, `shard-${index + 1}.txt`), `${shard.tests.join('\n')}\n`)
    console.log(`Shard ${index + 1}: ${shard.tests.length} tests, estimated ${Math.round(shard.duration / 1_000)}s`)
  }
}
