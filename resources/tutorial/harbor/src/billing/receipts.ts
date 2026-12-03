import { formatCents } from '../shared/money'
import type { Order } from '../orders/orderTypes'

export function receiptText(order: Order): string {
  const lines = order.lines.map(line => line.quantity + ' x ' + line.itemId)
  return ['Harbor receipt', ...lines, 'Total ' + formatCents(order.totalCents)].join('\n')
}
