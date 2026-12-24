import type { IndexingProgress } from './types.ts'

/** A full index's progress in words, and the bar's fill when the total is known. */
export function describeIndexing(progress: IndexingProgress | null): { title: string; detail?: string; value?: number; max?: number } {
  if (!progress) return { title: 'Finding source files' }
  const { phase, indexed, total } = progress
  if (phase === 'linking') return { title: 'Connecting imports and calls' }
  if (phase === 'finding' || total <= 0) {
    return { title: 'Finding source files', detail: indexed > 0 ? `${indexed.toLocaleString('en-US')} so far` : undefined }
  }
  const value = Math.max(0, Math.min(indexed, total))
  return { title: 'Reading your code', detail: `${value.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} files`, value, max: total }
}
