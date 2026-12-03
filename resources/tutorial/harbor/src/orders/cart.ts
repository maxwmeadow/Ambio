import type { OrderLine } from './orderTypes'

export class Cart {
  private lines = new Map<string, number>()

  add(itemId: string, quantity = 1): void {
    this.lines.set(itemId, (this.lines.get(itemId) ?? 0) + quantity)
  }

  remove(itemId: string): void {
    this.lines.delete(itemId)
  }

  toLines(): OrderLine[] {
    return [...this.lines].map(([itemId, quantity]) => ({ itemId, quantity }))
  }
}
