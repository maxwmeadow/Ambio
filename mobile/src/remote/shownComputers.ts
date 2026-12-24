import { useEffect, useState } from 'react'
import type { ConnectionStatus } from '@shared/remote/client/remoteClient.ts'

type Computer = { paired: { host: { id: string } }; state: { status: ConnectionStatus } }
/** How long computers get to answer after the app opens before one counts as not connected. */
const ANSWER_MS = 2500

/**
 * Which computers' sessions the home screen shows. Each is switched on or off
 * by the person; until then, the connected ones are on. One that drops after
 * connecting stays on, so its sessions don't vanish while being read, and with
 * none reachable all are on, so what the phone saved can still be seen.
 */
export function useShownComputers(computers: readonly Computer[]) {
  const [choices, setChoices] = useState<Readonly<Record<string, boolean>>>({})
  const [answers, setAnswers] = useState<Readonly<Record<string, boolean>>>({})
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), ANSWER_MS)
    return () => clearTimeout(timer)
  }, [])
  useEffect(() => {
    setAnswers(current => {
      const next = { ...current }
      for (const { paired: { host }, state: { status } } of computers) {
        if (status.kind === 'online') next[host.id] = true
        else if (waited && status.kind !== 'connecting') next[host.id] ??= false
      }
      return Object.keys(next).every(id => next[id] === current[id]) ? current : next
    })
  }, [computers, waited])
  const ids = computers.map(entry => entry.paired.host.id)
  const reachable = ids.filter(id => answers[id] !== false)
  const standard = reachable.length ? reachable : ids
  // A single computer has no switch.
  const shown = new Set(ids.length < 2 ? ids : ids.filter(id => choices[id] ?? standard.includes(id)))
  const toggle = (id: string) => setChoices(current => ({ ...current, [id]: !shown.has(id) }))
  return { shown, toggle }
}
