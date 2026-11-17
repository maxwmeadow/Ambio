import { addPoints } from '../storage/customersRepo'
import type { Cents } from '../shared/money'

/** One point for every whole dollar spent. */
export function pointsFor(total: Cents): number {
  return Math.floor(total / 100)
}

export async function awardPoints(customerId: string, total: Cents): Promise<number> {
  const points = pointsFor(total)
  if (points > 0) await addPoints(customerId, points)
  return points
}
