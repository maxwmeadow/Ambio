#!/usr/bin/env node
// Runs archd's Go tests with every CPU busy. CI uses it; `npm run test:archd`
// is still the plain `go test` for local work.
//
// `go test ./...` runs packages side by side but the tests inside one package
// in order. Most of archd's test time is in internal/api, whose Git scenarios
// spend it waiting on git and SQLite, so a four-core runner sat mostly idle.
// Here each package's test binary is compiled once, and a pool of processes
// works through small batches of its tests. Separate processes keep tests that
// set environment variables or package state apart without editing them, and
// taking batches from one queue balances the load without recorded timings.
//
// Usage: node scripts/archd-parallel-tests.mjs [--race] [--tags=a,b]
//          [--skip=regexp] [--timeout=40m] [--jobs=n] [--shard=1/2]
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

// Neighbouring tests come from the same file and tend to be equally slow, so
// deal them out across the batches rather than cutting the list into runs.
export function batches(tests, size) {
  const count = Math.ceil(tests.length / size)
  return Array.from({ length: count }, (_, batch) => tests.filter((_, index) => index % count === batch))
}

// Every shard sees the same queue and takes every nth batch of it, so shards on
// separate machines cover each batch exactly once.
export function shardOf(queue, shard) {
  const [, index, count] = /^(\d+)\/(\d+)$/.exec(shard)?.map(Number) ?? []
  if (!(index >= 1 && index <= count)) throw new Error('--shard must look like 1/2')
  return queue.filter((_, position) => position % count === index - 1)
}

// The top-level tests a `-test.v` run reported a result for. Subtests are
// indented. A test that printed without a newline has its result on that line.
export function finishedTests(output, names) {
  const wanted = new Set(names)
  const finished = new Set()
  for (const [, name] of output.matchAll(/--- (?:PASS|FAIL|SKIP): (\S+) \(/g)) if (wanted.has(name)) finished.add(name)
  return finished
}

const BATCH_SIZE = 4

function run(command, args, options) {
  return new Promise(resolve => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks = []
    child.stdout.on('data', chunk => chunks.push(chunk))
    child.stderr.on('data', chunk => chunks.push(chunk))
    child.on('error', error => resolve({ ok: false, output: String(error) }))
    child.on('close', code => resolve({ ok: code === 0, output: Buffer.concat(chunks).toString('utf8') }))
  })
}

async function main() {
  const { values } = parseArgs({
    options: {
      race: { type: 'boolean', default: false },
      tags: { type: 'string', default: '' },
      skip: { type: 'string' },
      timeout: { type: 'string', default: '40m' },
      jobs: { type: 'string', default: String(availableParallelism()) },
      shard: { type: 'string', default: '1/1' },
    },
  })
  const jobs = Number(values.jobs)
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error('--jobs must be a positive whole number')
  const skip = values.skip ? new RegExp(values.skip) : null
  const cwd = fileURLToPath(new URL('../archd-go', import.meta.url))
  const build = [...(values.race ? ['-race'] : []), ...(values.tags ? [`-tags=${values.tags}`] : [])]
  const binaries = mkdtempSync(join(tmpdir(), 'archd-tests-'))
  const started = Date.now()
  const seconds = since => ((Date.now() - since) / 1000).toFixed(1)

  try {
    const packages = execFileSync('go', ['list', ...build, '-f', '{{if or .TestGoFiles .XTestGoFiles}}{{.ImportPath}}\t{{.Dir}}{{end}}', './...'], { cwd, encoding: 'utf8' })
      .trim().split(/\r?\n/).filter(Boolean).map(line => {
        const [name, dir] = line.split('\t')
        return { name, dir, binary: join(binaries, `${basename(name)}.test${process.platform === 'win32' ? '.exe' : ''}`) }
      })
    if (new Set(packages.map(({ binary }) => binary)).size !== packages.length) throw new Error('Two Go packages share a test binary name')
    execFileSync('go', ['test', '-c', ...build, '-o', `${binaries}/`, './...'], { cwd, stdio: 'inherit' })
    console.log(`Compiled ${packages.length} test packages in ${seconds(started)}s`)

    const all = []
    for (const pkg of packages) {
      const tests = execFileSync(pkg.binary, ['-test.list', '.'], { cwd: pkg.dir, encoding: 'utf8' })
        .split(/\r?\n/).filter(name => /^(Test|Example|Fuzz)/.test(name) && !skip?.test(name))
      for (const names of batches(tests, BATCH_SIZE)) all.push({ pkg, names, of: tests.length })
    }
    // The package with the most tests starts first, so its last batches do not
    // run alone at the end.
    all.sort((a, b) => b.of - a.of)
    const queue = shardOf(all, values.shard)
    for (const { pkg, names } of queue) {
      pkg.left = (pkg.left ?? 0) + names.length
      pkg.time = 0
    }

    const failed = []
    const count = units => units.reduce((sum, { names }) => sum + names.length, 0)
    const total = count(queue), everything = count(all)
    await Promise.all(Array.from({ length: jobs }, async () => {
      for (let unit; (unit = queue.shift());) {
        const { pkg, names } = unit
        const began = Date.now()
        const { ok, output } = await run(pkg.binary, ['-test.v', `-test.timeout=${values.timeout}`, `-test.run=^(${names.join('|')})$`], { cwd: pkg.dir })
        // A test that exits the process early must not pass for one that ran.
        const finished = finishedTests(output, names)
        const missing = names.filter(name => !finished.has(name))
        if (!ok || missing.length) {
          const broken = names.filter(name => missing.includes(name) || output.includes(`--- FAIL: ${name} (`))
          // A process can fail after its tests passed, for example on a race.
          for (const name of broken.length ? broken : [names.join(', ')]) failed.push(`${pkg.name} ${name}`)
          console.log(`FAIL ${pkg.name}${missing.length ? ` (no result from ${missing.join(', ')})` : ''}\n${output}`)
        }
        pkg.time += Date.now() - began
        pkg.left -= names.length
        if (!pkg.left) console.log(`done ${pkg.name}  ${(pkg.time / 1000).toFixed(1)}s of test processes`)
      }
    }))
    console.log(`${total} of ${everything} tests in ${seconds(started)}s with ${jobs} processes`)
    if (failed.length) {
      console.error(`Failed:\n  ${failed.join('\n  ')}`)
      process.exitCode = 1
    }
  } finally {
    rmSync(binaries, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (process.argv[1] && import.meta.filename === process.argv[1]) await main()
