import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

async function tutorialGit(folder: string, at: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')))
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null'
  env.GIT_AUTHOR_DATE = at
  env.GIT_COMMITTER_DATE = at
  await run('git', ['-C', folder, '-c', 'user.name=Harbor Tutorial', '-c', 'user.email=tutorial@ambio.local',
    '-c', 'commit.gpgSign=false', '-c', 'core.autocrlf=input', '-c', 'core.fileMode=false', ...args],
  { env, timeout: 5000, windowsHide: true })
}

// The generated map and the installed checkout use the same commits. Stable
// dates and LF-normalized trees let the daemon carry the map across installs.
const baselineAt = '2026-11-16T12:00:00Z'
const loyaltyAt = '2026-11-16T12:02:00Z'

export async function initTutorialGit(folder: string) {
  const git = (...args: string[]) => tutorialGit(folder, baselineAt, ...args)
  await git('init', '--initial-branch=main', '--template=')
  await git('add', '--all')
  await git('commit', '-m', 'Start Harbor checkout')
  await git('branch', 'gift-cards')
}

export async function commitTutorialLoyalty(folder: string) {
  const git = (...args: string[]) => tutorialGit(folder, loyaltyAt, ...args)
  await git('add', '--all')
  await git('commit', '-m', 'Add loyalty points')
}
