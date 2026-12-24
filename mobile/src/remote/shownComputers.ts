import { useEffect, useState } from 'react'
import type { Reach } from '@shared/remote/client/reach.ts'

type Computer = { paired: { host: { id: string } }; state: { reach: Reach } }

/**
 * Which computers' sessions the home screen shows. Each is switched on or off
 * by the person; until then, the connected ones are on. One that drops after
 * connecting stays on, so its sessions don't vanish while being read, and with
 * none reachable all are on, so what the phone saved can still be seen.
 *
 * `selected` is what the switches say. A computer still being tried for the
 * first time shows its saved sessions, but isn't selected before it answers.
 */
export function useShownComputers(computers: readonly Computer[]) {
  const [choices, setChoices] = useState<Readonly<Record<string, boolean>>>({})
  const [answers, setAnswers] = useState<Readonly<Record<string, boolean>>>({})
  useEffect(() => {
    setAnswers(current => {
      const next = { ...current }
      for (const { paired: { host }, state: { reach } } of computers) {
        if (reach.state === 'connected') next[host.id] = true
        else if (reach.state === 'unreachable') next[host.id] ??= false
      }
      return Object.keys(next).every(id => next[id] === current[id]) ? current : next
    })
  }, [computers])
  const ids = computers.map(entry => entry.paired.host.id)
  const reachable = ids.filter(id => answers[id] !== false)
  const standard = reachable.length ? reachable : ids
  // A single computer has no switch.
  const shown = new Set(ids.length < 2 ? ids : ids.filter(id => choices[id] ?? standard.includes(id)))
  const selected = new Set([...shown].filter(id => choices[id] ?? answers[id] !== undefined))
  const toggle = (id: string) => setChoices(current => ({ ...current, [id]: !selected.has(id) }))
  return { shown, selected, toggle }
}
