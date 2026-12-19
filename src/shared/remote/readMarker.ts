import type { TurnState } from './projection.ts'

export interface ReadCursor { id: string; ended: boolean }

export function newBoundary(turns: readonly TurnState[], seen?: ReadCursor) {
  if (!seen) return
  const i = turns.findIndex(turn => turn.id === seen.id)
  if (i < 0) return
  if (!seen.ended && turns[i].ended) return { id: seen.id, before: 'answer' as const }
  if (turns[i + 1]) return { id: turns[i + 1].id, before: 'prompt' as const }
}
