import { query } from './db'
import { cached } from './cache'
import type { MenuItem } from '../menu/menuTypes'

export function loadMenu(shopId: string): Promise<MenuItem[]> {
  return cached('menu:' + shopId, 300, () =>
    query<MenuItem>('SELECT * FROM menu_items WHERE shop_id = $1 AND available', [shopId]))
}
