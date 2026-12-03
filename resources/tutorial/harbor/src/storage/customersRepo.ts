import { query } from './db'

export interface Customer {
  id: string
  email: string
  name: string
  points: number
}

export async function findCustomer(id: string): Promise<Customer | null> {
  const rows = await query<Customer>('SELECT * FROM customers WHERE id = $1', [id])
  return rows[0] ?? null
}

export async function addPoints(id: string, points: number): Promise<void> {
  await query('UPDATE customers SET points = points + $2 WHERE id = $1', [id, points])
}
