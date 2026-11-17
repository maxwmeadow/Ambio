import { Pool } from 'pg'
import { loadConfig } from '../shared/config'

const pool = new Pool({ connectionString: loadConfig().databaseUrl })

export async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const result = await pool.query(sql, params)
  return result.rows as T[]
}

export async function transaction<T>(work: () => Promise<T>): Promise<T> {
  await pool.query('BEGIN')
  try {
    const value = await work()
    await pool.query('COMMIT')
    return value
  } catch (error) {
    await pool.query('ROLLBACK')
    throw error
  }
}
