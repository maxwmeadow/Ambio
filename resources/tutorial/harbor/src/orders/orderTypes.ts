import type { Cents } from '../shared/money'

export interface OrderLine {
  itemId: string
  quantity: number
}

export interface Order {
  id: string
  customerId: string
  shopId: string
  lines: OrderLine[]
  totalCents: Cents
  status: 'placed' | 'paid' | 'ready'
}
