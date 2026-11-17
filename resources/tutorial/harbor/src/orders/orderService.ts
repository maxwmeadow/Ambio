import { randomUUID } from 'node:crypto'
import { chargeCard } from '../billing/payments'
import { awardPoints } from '../loyalty/points'
import { sendReceipt } from '../notifications/email'
import { saveOrder } from '../storage/ordersRepo'
import { log } from '../shared/logger'
import type { Cart } from './cart'
import type { Order } from './orderTypes'
import { priceLines } from './pricing'

export async function placeOrder(customerId: string, shopId: string, cart: Cart, cardToken: string): Promise<Order> {
  const lines = cart.toLines()
  const totalCents = await priceLines(shopId, lines)
  const order: Order = { id: randomUUID(), customerId, shopId, lines, totalCents, status: 'placed' }
  await chargeCard(cardToken, totalCents, order.id)
  order.status = 'paid'
  await saveOrder(order)
  await awardPoints(customerId, totalCents)
  await sendReceipt(customerId, order)
  log('info', 'order placed', { orderId: order.id, totalCents })
  return order
}
