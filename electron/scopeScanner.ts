import { Worker } from 'node:worker_threads'
import type { ScopeProgress } from './scopeDefaults.ts'
import type { ScopeEstimate } from './scopeEstimate.ts'
import type { ScopeReply, ScopeRequest } from './scopeWorker.ts'

/** The worker, and what it remembers, goes once setup has been quiet this long. */
const IDLE_MS = 120_000

interface Waiting {
  resolve: (result: never) => void
  reject: (error: Error) => void
  onProgress?: (progress: ScopeProgress) => void
}

type Asked = ScopeRequest extends infer Request ? Request extends unknown ? Omit<Request, 'id'> : never : never

/** Runs setup's folder scans in a worker thread, started when first needed. */
export class ScopeScanner {
  private readonly script: string | URL
  private worker: Worker | undefined
  private idle: ReturnType<typeof setTimeout> | undefined
  private readonly waiting = new Map<number, Waiting>()
  private lastId = 0

  constructor(script: string | URL) {
    this.script = script
  }

  /** What indexing would read. Null when a newer count of the project replaced this one. */
  estimate(rootPath: string, ignored: string[], included?: string[], onProgress?: (progress: ScopeProgress) => void): Promise<ScopeEstimate | null> {
    return this.ask({ kind: 'estimate', rootPath, ignored, included }, onProgress)
  }

  /** Why setup leaves out entries of one folder, by path. */
  reasons(rootPath: string, dirPath: string, onProgress?: (progress: ScopeProgress) => void): Promise<Record<string, string>> {
    return this.ask({ kind: 'reasons', rootPath, dirPath }, onProgress)
  }

  async close(): Promise<void> {
    clearTimeout(this.idle)
    const worker = this.worker
    this.worker = undefined
    this.fail(new Error('The folder scan was stopped.'))
    await worker?.terminate()
  }

  private ask<Result>(request: Asked, onProgress?: (progress: ScopeProgress) => void): Promise<Result> {
    clearTimeout(this.idle)
    const id = ++this.lastId
    return new Promise<Result>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject, onProgress })
      this.running().postMessage({ ...request, id })
    })
  }

  private running(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(this.script)
    this.worker = worker
    worker.on('message', (reply: ScopeReply) => this.receive(reply))
    // A worker that dies fails what it was doing; the next scan starts another.
    const lost = (error: Error) => {
      if (this.worker !== worker) return
      this.worker = undefined
      this.fail(error)
    }
    worker.on('error', lost)
    worker.on('exit', () => lost(new Error('The folder scan stopped.')))
    return worker
  }

  private receive(reply: ScopeReply): void {
    const waiting = this.waiting.get(reply.id)
    if (!waiting) return
    if ('progress' in reply) {
      waiting.onProgress?.(reply.progress)
      return
    }
    this.waiting.delete(reply.id)
    if ('error' in reply) waiting.reject(new Error(reply.error))
    else waiting.resolve(reply.result as never)
    if (this.waiting.size === 0) {
      this.idle = setTimeout(() => { void this.close() }, IDLE_MS)
      this.idle.unref?.()
    }
  }

  private fail(error: Error): void {
    const waiting = [...this.waiting.values()]
    this.waiting.clear()
    for (const { reject } of waiting) reject(error)
  }
}
