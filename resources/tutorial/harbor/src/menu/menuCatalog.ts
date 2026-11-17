import { loadMenu } from '../storage/menuRepo'
import type { MenuItem } from './menuTypes'

export async function menuFor(shopId: string): Promise<MenuItem[]> {
  const items = await loadMenu(shopId)
  return items.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))
}

export async function itemById(shopId: string, id: string): Promise<MenuItem> {
  const item = (await loadMenu(shopId)).find(candidate => candidate.id === id)
  if (!item) throw new Error('No such menu item: ' + id)
  return item
}
