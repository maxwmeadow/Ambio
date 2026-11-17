import { query, transaction } from './db'
import type { Order } from '../orders/orderTypes'

export async function saveOrder(order: Order): Promise<void> {
  await transaction(async () => {
    await query('INSERT INTO orders (id, customer_id, total_cents, status) VALUES ($1, $2, $3, $4)',
      [order.id, order.customerId, order.totalCents, order.status])
    for (const line of order.lines) {
      await query('INSERT INTO order_lines (order_id, item_id, quantity) VALUES ($1, $2, $3)',
        [order.id, line.itemId, line.quantity])
    }
  })
}

export async function findOrder(id: string): Promise<Order | null> {
  const rows = await query<Order>('SELECT * FROM orders WHERE id = $1', [id])
  return rows[0] ?? null
}
