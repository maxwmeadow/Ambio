import { parentPort } from 'node:worker_threads'
import { skipReasons, type ScopeProgress } from './scopeDefaults.ts'
import { estimateScope, type ScopeEstimate } from './scopeEstimate.ts'

// Setup's scans, off Electron's main thread: they read thousands of files and
// wait on git, and every window stops responding while the main thread is
// busy. scopeScanner.ts owns this worker.

export type ScopeRequest = { id: number; rootPath: string } & (
  | { kind: 'estimate'; ignored: string[]; included?: string[] }
  | { kind: 'reasons'; dirPath: string }
)

export type ScopeReply =
  | { id: number; progress: ScopeProgress }
  | { id: number; result: ScopeEstimate | Record<string, string> | null }
  | { id: number; error: string }

/** The newest count of each project; an older one still running stops. */
const newest = new Map<string, number>()

async function answer(request: ScopeRequest) {
  const onProgress = (progress: ScopeProgress) => parentPort!.postMessage({ id: request.id, progress } satisfies ScopeReply)
  if (request.kind === 'reasons') return skipReasons(request.rootPath, request.dirPath, onProgress)
  newest.set(request.rootPath, request.id)
  return estimateScope(request.rootPath, request.ignored, {
    onProgress,
    cancelled: () => newest.get(request.rootPath) !== request.id,
  }, request.included)
}

parentPort!.on('message', (request: ScopeRequest) => {
  answer(request).then(
    result => parentPort!.postMessage({ id: request.id, result } satisfies ScopeReply),
    error => parentPort!.postMessage({ id: request.id, error: String(error) } satisfies ScopeReply),
  )
})
