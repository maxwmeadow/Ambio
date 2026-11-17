import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

// These docs routinely accompany code changes and aren't read by the build or
// tests. Other paths, including docs that tests read, fall back to full CI.
const workDocs = new Set(['WORK.md', 'docs/ARCHITECTURE.md', 'docs/CANVAS_BEHAVIOR_CONTRACT.md'])

let daemon = true
let app = true
if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
  try {
    const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
    // Compare the tested merge result to its base. Treat renames as both paths
    // changing, so a move across a boundary cannot skip a suite.
    const base = git('rev-parse', 'HEAD^1').trim()
    if (base === process.env.PR_BASE_SHA) {
      const paths = git('diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--').split('\0').filter(Boolean)
      if (paths.length) {
        const changed = paths.filter(path => !workDocs.has(path))
        daemon = !changed.every(path => path.startsWith('src/renderer/') || path.startsWith('tests/e2e/'))
        app = !changed.every(path => /^archd-go\/.*_test\.go$/.test(path))
      }
    } else {
      console.warn('PR base does not match the checkout, running all suites')
    }
  } catch (error) {
    console.warn(`Cannot resolve the PR diff, running all suites (${error.message})`)
  }
}

const scope = `daemon=${daemon}\napp=${app}\n`
process.stdout.write(scope)
appendFileSync(process.env.GITHUB_OUTPUT, scope)
