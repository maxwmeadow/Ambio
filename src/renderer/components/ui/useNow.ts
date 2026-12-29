import { useEffect, useState } from 'react'

const beat = (every: number) => Math.floor(Date.now() / every) * every

/**
 * The time now, kept current while `ticking`. Everyone changes on the same
 * beat, so two places that count from one moment always show the same number.
 */
export function useNow(ticking: boolean, every = 1000) {
  const [now, setNow] = useState(() => beat(every))
  useEffect(() => {
    if (!ticking) return
    let timer: ReturnType<typeof setTimeout>
    const tick = () => { setNow(beat(every)); timer = setTimeout(tick, every - Date.now() % every) }
    tick()
    return () => clearTimeout(timer)
  }, [ticking, every])
  return now
}
