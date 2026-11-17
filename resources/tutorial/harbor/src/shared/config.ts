export interface Config {
  databaseUrl: string
  redisUrl: string
  stripeKey: string
  sendgridKey: string
  port: number
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgres://localhost:5432/harbor',
    redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
    stripeKey: env.STRIPE_SECRET_KEY ?? '',
    sendgridKey: env.SENDGRID_API_KEY ?? '',
    port: Number(env.PORT ?? 3000),
  }
}
