import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SearchPart } from '@shared/conversationSearch.ts'
import type { TurnState } from '@shared/remote/projection.ts'
import { landing, matchKey, turnMatches, type TurnMatch } from '@shared/remote/turnMatches.ts'
import { readableMarkdown } from './Markdown'

/** What a search result opened a conversation for. */
export interface WantedMatch { query: string; turnId: string; part: SearchPart }

/** What one turn lights up: all its matches, and the current one when it is here. */
export interface TurnMarks { query: string; current?: TurnMatch }

/**
 * The matches in a conversation opened from search. It starts at the one the
 * result showed; when that is in something the phone does not show, `elsewhere`
 * goes to its turn.
 */
export function useMatches(wanted: WantedMatch | undefined, turns: TurnState[], settled: boolean, elsewhere: (turnId: string) => void) {
  const [open, setOpen] = useState(!!wanted)
  const query = open && wanted ? wanted.query : ''
  // A turn's state is replaced when it changes, so a streaming answer does not have the rest read again.
  const read = useRef({ query, turns: new WeakMap<TurnState, TurnMatch[]>() })
  const matches = useMemo(() => {
    if (!query) return []
    if (read.current.query !== query) read.current = { query, turns: new WeakMap() }
    const known = read.current.turns
    return turns.flatMap(turn => {
      let found = known.get(turn)
      if (!found) known.set(turn, found = turnMatches(turn, query, readableMarkdown))
      return found
    })
  }, [turns, query])
  const [at, setAt] = useState<string>()
  const landed = useRef(false)
  useEffect(() => {
    if (landed.current || !wanted || !query) return
    const target = landing(matches, wanted.turnId, wanted.part)
    if (target) setAt(matchKey(target))
    else if (settled && turns.some(turn => turn.id === wanted.turnId)) elsewhere(wanted.turnId)
    else return
    landed.current = true
  }, [matches, settled, turns, wanted, query, elsewhere])
  const index = matches.findIndex(match => matchKey(match) === at)
  const current = matches[index]
  const here = useMemo(() => query ? { query, ...(current ? { current } : {}) } : undefined, [query, at, !current])
  const others = useMemo(() => query ? { query } : undefined, [query])
  const step = useCallback((by: number) => {
    if (matches.length) setAt(matchKey(matches[index < 0 ? 0 : (index + by + matches.length) % matches.length]))
  }, [matches, index])
  return {
    index, total: matches.length, step, close: () => setOpen(false),
    marksOf: (turnId: string): TurnMarks | undefined => current?.turnId === turnId ? here : others,
  }
}
