import Redis from 'ioredis'
import { loadConfig } from '../shared/config'

const redis = new Redis(loadConfig().redisUrl)

export async function cached<T>(key: string, seconds: number, load: () => Promise<T>): Promise<T> {
  const hit = await redis.get(key)
  if (hit) return JSON.parse(hit) as T
  const value = await load()
  await redis.set(key, JSON.stringify(value), 'EX', seconds)
  return value
}

export async function forget(key: string): Promise<void> {
  await redis.del(key)
}
