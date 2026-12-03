import { query } from '../src/storage/db'

const DRINKS = [
  ['latte', 'Latte', 450],
  ['flat-white', 'Flat white', 425],
  ['cold-brew', 'Cold brew', 400],
]

export async function seed(shopId: string): Promise<void> {
  for (const [id, name, price] of DRINKS) {
    await query('INSERT INTO menu_items (id, shop_id, name, price_cents, category, available) VALUES ($1, $2, $3, $4, $5, true)',
      [id, shopId, name, price, 'coffee'])
  }
}
