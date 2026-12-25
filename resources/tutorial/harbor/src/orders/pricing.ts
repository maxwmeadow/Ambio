import { itemById } from '../menu/menuCatalog'
import { cents, sum, type Cents } from '../shared/money'
import type { OrderLine } from './orderTypes'

const TAX_RATE = 0.0825

/**
 * Prices a cart. Tax is rounded on each line, so an order with several lines
 * can come out a cent away from tax on the whole order (see the saved
 * investigation "Checkout total off by a cent").
 */
export async function priceLines(shopId: string, lines: OrderLine[]): Promise<Cents> {
  const lineTotals = await Promise.all(lines.map(async line => {
    const item = await itemById(shopId, line.itemId)
    const subtotal = item.priceCents * line.quantity
    return subtotal + cents((subtotal / 100) * TAX_RATE)
  }))
  return sum(lineTotals)
}
