import type { Cents } from '../shared/money'

export interface MenuItem {
  id: string
  name: string
  priceCents: Cents
  category: 'coffee' | 'tea' | 'food'
  available: boolean
}
