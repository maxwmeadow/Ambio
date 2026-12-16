/** Slot width includes the gap. The Teams shortcut sits outside this strip. */
export const SLOT = 56

/** Retain the position of clients unavailable on this computer. */
export function clientOrder(saved: string[], offered: string[]): string[] {
  return [...new Set([...saved, ...offered])]
}

export function moveClient(order: string[], visible: string[], client: string, to: number): string[] {
  const from = visible.indexOf(client)
  if (from < 0 || !visible[to] || from === to) return order
  const next = visible.slice()
  next.splice(from, 1)
  next.splice(to, 0, client)
  let index = 0
  return order.map(id => visible.includes(id) ? next[index++] : id)
}

export function dragSlot(x: number, offset: number, count: number, previous?: number) {
  const center = x + offset
  // Keep the current gap through four points of finger jitter at either edge.
  if (previous !== undefined && previous < count && center >= previous * SLOT - 4 && center < (previous + 1) * SLOT + 4) return previous
  return Math.max(0, Math.min(count - 1, Math.floor(center / SLOT)))
}

export function edgeStep(x: number, width: number) {
  const margin = 40
  if (x < margin) return -Math.min(8, (margin - x) / 4)
  if (x > width - margin) return Math.min(8, (x - width + margin) / 4)
  return 0
}
