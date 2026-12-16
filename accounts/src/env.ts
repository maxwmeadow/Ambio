/** The Workers types used here, kept minimal so the code also typechecks without @cloudflare/workers-types. */
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  run(): Promise<unknown>
  raw<T = unknown[]>(): Promise<T[]>
}
export interface D1Database {
  prepare(query: string): D1PreparedStatement
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<{ results: T[] }[]>
  exec(query: string): Promise<unknown>
}

export interface AccountsEnv {
  DB: D1Database
  /** Where this service is reached, e.g. https://ambio-accounts.example.workers.dev. */
  BASE_URL: string
  /** Signs sessions: `wrangler secret put AUTH_SECRET`. */
  AUTH_SECRET: string
  /** Signs entitlement tokens: an Ed25519 private key, PKCS#8 in base64url (`wrangler secret put ENTITLEMENT_KEY`). */
  ENTITLEMENT_KEY: string
  /** Shared with the relay, which reports usage with it (`wrangler secret put USAGE_SECRET`). */
  USAGE_SECRET: string
  /** Comma-separated: the app bundle ids, and the web Services ID if any. Sign in with Apple and App Store purchases must be for one of them. */
  APPLE_AUDIENCES?: string
  /**
   * Sign in with Apple on the web (the desktop's browser sign-in): the
   * Services ID, and the Sign in with Apple key (.p8 contents, its key id and
   * the team id) the client secret is made from. Optional.
   */
  APPLE_SERVICES_ID?: string
  APPLE_TEAM_ID?: string
  APPLE_KEY_ID?: string
  APPLE_PRIVATE_KEY?: string
  /** Tests only: Apple's key set as JSON, instead of fetching it. */
  APPLE_JWKS?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
  /** Sends sign-in codes. */
  RESEND_API_KEY?: string
  EMAIL_FROM?: string
  /** Free's monthly relay allowance, in bytes. */
  FREE_RELAY_BYTES?: string
  /** Past the allowance the phone can still read, up to this many times the allowance (4 unless set); then the relay stops. */
  RELAY_CEILING_FACTOR?: string
  /** Pro's fair-use ceiling on the relay each month, in bytes. */
  PRO_RELAY_BYTES?: string
  /** Days of Ambio Pro a new account gets before Free (default 14; 0 turns it off). */
  TRIAL_DAYS?: string
  /** Comma-separated `provider:product=plan`, e.g. `apple:com.maxwmeadow.ambio.pro.monthly=pro`. */
  PRODUCTS?: string
  /** Paddle Billing (desktop and web): the API key, the notification secret, Ambio Pro's prices, and sandbox or production. */
  PADDLE_API_KEY?: string
  PADDLE_WEBHOOK_SECRET?: string
  PADDLE_PRICE_MONTHLY?: string
  PADDLE_PRICE_YEARLY?: string
  PADDLE_ENVIRONMENT?: 'sandbox' | 'production'
  /** Paddle's client-side token, for Paddle.js on the checkout page (/pay). Public. */
  PADDLE_CLIENT_TOKEN?: string
  /** The admin page (/admin) behind Cloudflare Access: the team domain (`<team>.cloudflareaccess.com`) and the Access application's audience tag. */
  ACCESS_TEAM_DOMAIN?: string
  ACCESS_AUD?: string
  /** Tests only: Access's key set as JSON. */
  ACCESS_JWKS?: string
  /** Tests only: where Paddle's API is. */
  PADDLE_API_BASE?: string
  /** Tests only: the root certificate App Store JWS must chain to, instead of Apple's. */
  APPSTORE_TEST_ROOT?: string
  /** Tests only: sign-in codes go to the test_outbox table, readable at /v1/test/outbox. */
  TEST_MODE?: string
}
