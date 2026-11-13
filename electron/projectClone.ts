import { spawn } from 'node:child_process'
import { mkdir, readdir, rmdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { parseCloneRemote, type CloneProgress } from '../src/shared/projectClone.ts'

export async function cloneCodebase(remoteUrl: string, parentDir: string, onProgress: (progress: CloneProgress) => void): Promise<string> {
  const remote = typeof remoteUrl === 'string' ? parseCloneRemote(remoteUrl) : null
  if (!remote) throw new Error('Enter a Git clone URL without an embedded password, such as an HTTPS or SSH URL.')
  if (typeof parentDir !== 'string' || !isAbsolute(parentDir)) throw new Error('Choose a folder to clone into.')

  const destination = join(parentDir, remote.folderName)
  try {
    // Reserve the name atomically. Git accepts an empty destination, so a
    // separate existence check could let two clones use the same folder.
    await mkdir(destination)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`“${remote.folderName}” already exists in that location. Choose a different parent folder.`)
    }
    throw new Error('Could not create the checkout folder. Choose a location you can write to.')
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const git = spawn('git', ['clone', '--progress', '--', remote.url, destination], {
        cwd: parentDir,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:http:ssh:git', LC_ALL: 'C' },
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      })
      let stderr = ''
      let transferStarted = false
      const stopWatchingObjects = watchCloneObjects(destination, () => {
        transferStarted = true
        onProgress({ phase: 'receiving' })
      })
      const readProgress = cloneProgressReader(progress => {
        if (transferStarted && progress.phase === 'preparing') return
        if (progress.phase !== 'preparing') {
          transferStarted = true
          stopWatchingObjects()
        }
        onProgress(progress)
      })
      git.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-8192)
        readProgress(chunk)
      })
      git.once('error', (error: NodeJS.ErrnoException) => {
        stopWatchingObjects()
        reject(new Error(error.code === 'ENOENT'
          ? 'Git was not found. Install Git and restart Ambio.'
          : 'Could not start Git.'))
      })
      git.once('close', code => {
        stopWatchingObjects()
        readProgress('\n')
        if (code === 0) resolve()
        else reject(new Error(cloneFailure(stderr)))
      })
    })
    return destination
  } catch (error) {
    // Git normally cleans up its files on failure. Remove our reservation if
    // empty and leave any files that Git or another process left in it alone.
    try {
      await rmdir(destination)
    } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error(`${(error as Error).message} Check the folder at ${destination} before retrying.`)
      }
    }
    throw error
  }
}

function watchCloneObjects(destination: string, onDownload: () => void): () => void {
  const objects = join(destination, '.git', 'objects')
  let stopped = false
  let timer = setTimeout(check, 250)

  async function check() {
    // Some transports download objects without writing progress to stderr.
    // Git creates empty objects/info and objects/pack before any data arrives.
    const entries = await readdir(objects, { recursive: true, withFileTypes: true }).catch(() => [])
    if (stopped) return
    if (entries.some(entry => entry.isFile())) onDownload()
    else timer = setTimeout(check, 250)
  }

  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

const clonePhases = ['preparing', 'receiving', 'resolving', 'checkout'] as const
const localClonePhases = new Map([
  ['Receiving objects', 1], ['Resolving deltas', 2], ['Updating files', 3], ['Checking out files', 3],
])

export function cloneProgressReader(report: (progress: CloneProgress) => void): (chunk: string) => void {
  let partial = ''
  let lastPhase = -1
  let lastPercent = -1
  return chunk => {
    // Git redraws progress with carriage returns and can split a line across chunks.
    const lines = (partial + chunk).split(/[\r\n]/)
    partial = lines.pop()!.slice(-8192)
    for (const line of lines) {
      const remote = /^remote: (?:Enumerating|Counting|Compressing) objects:/.test(line)
      const local = /^([^:]+):\s*(?:(\d{1,3})%)?/.exec(line)
      const phase = remote ? 0 : (localClonePhases.get(local?.[1] ?? '') ?? -1)
      if (phase < 0 || phase < lastPhase) continue

      const percent = local?.[2] === undefined ? -1 : Number(local[2])
      if (percent > 100 || (phase === lastPhase && percent <= lastPercent)) continue

      lastPhase = phase
      lastPercent = percent
      // Send only known phases and numbers. Git diagnostics can include credentials.
      report({ phase: clonePhases[phase], ...(percent >= 0 ? { percent } : {}) })
    }
  }
}

function cloneFailure(stderr: string): string {
  // Git's output can contain credentials from a remote URL or credential helper.
  if (/host key verification failed/i.test(stderr)) return 'Git could not verify the SSH host key. Check your SSH configuration and try again.'
  if (/authentication|access denied|permission denied|could not read (username|password)|terminal prompts disabled|\b403\b/i.test(stderr)) {
    return 'Git could not sign in. Check your Git credentials or SSH key and try again.'
  }
  if (/not found|does not appear to be a git repository|\b404\b/i.test(stderr)) {
    return 'Git could not find the repository. Check the URL and your access to it.'
  }
  if (/could not resolve host|failed to connect|connection refused|connection timed out/i.test(stderr)) {
    return 'Git could not reach the repository. Check the URL and your connection.'
  }
  if (/checkout failed|unable to checkout/i.test(stderr)) return 'Git downloaded the repository but could not check out its files.'
  return 'Git could not clone the repository. Check the URL, your access, and the destination folder.'
}
