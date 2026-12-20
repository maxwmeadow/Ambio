/**
 * Sign-in for Ambio accounts (Better Auth on D1). Ambio itself never needs an
 * account; only the services Ambio hosts do (docs/DECISIONS.md 2026-12-12).
 *
 * - Apple: the phone's native Sign in with Apple identity token, and the web
 *   flow when a Services ID is configured.
 * - Google and GitHub: the web flow, when their client ids are set.
 * - Email: a one-time code.
 * - Sign-ins link to an account only while signed in to it, never by
 *   matching email, and the last one cannot be removed.
 * - The desktop signs in through the browser with the device flow (RFC 8628).
 * - Every user gets a personal organization; plans belong to organizations.
 */
import { betterAuth } from 'better-auth'
import { bearer, deviceAuthorization, emailOTP, organization } from 'better-auth/plugins'
import { APIError } from 'better-auth/api'
import { deletePersonalOrganization, personalId } from './billing.ts'
import { cancelPaddleForDeletion } from './paddle.ts'
import type { AccountsEnv } from './env.ts'

/** The desktop app's id in the device flow. */
export const DESKTOP_CLIENT = 'ambio-desktop'

const list = (value: string | undefined) => (value ?? '').split(',').map(item => item.trim()).filter(Boolean)

let appleKeys: { at: number; keys: JsonWebKey[] } | undefined

const fromBase64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))

/** Checks a Sign in with Apple identity token: Apple's key, issuer, audience and expiry. */
/** Who Sign in with Apple tokens may be for: the app bundle ids, and the web Services ID. */
const appleAudiences = (env: AccountsEnv) => [...list(env.APPLE_AUDIENCES), ...(env.APPLE_SERVICES_ID ? [env.APPLE_SERVICES_ID] : [])]

export async function verifyAppleToken(env: AccountsEnv, token: string, now = Date.now()): Promise<boolean> {
  const parts = token.split('.')
  if (parts.length !== 3) return false
  try {
    const header = JSON.parse(new TextDecoder().decode(fromBase64url(parts[0]!)))
    const claims = JSON.parse(new TextDecoder().decode(fromBase64url(parts[1]!)))
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') return false
    if (claims.iss !== 'https://appleid.apple.com' || !appleAudiences(env).includes(claims.aud) || typeof claims.sub !== 'string') return false
    if (typeof claims.exp !== 'number' || claims.exp * 1000 < now) return false
    const jwk = (await appleJwks(env, now)).find(key => (key as { kid?: string }).kid === header.kid)
    if (!jwk) return false
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromBase64url(parts[2]!), new TextEncoder().encode(`${parts[0]}.${parts[1]}`))
  } catch {
    return false
  }
}

async function appleJwks(env: AccountsEnv, now: number): Promise<JsonWebKey[]> {
  if (env.APPLE_JWKS) return (JSON.parse(env.APPLE_JWKS) as { keys: JsonWebKey[] }).keys
  if (appleKeys && now - appleKeys.at < 3_600_000) return appleKeys.keys
  const response = await fetch('https://appleid.apple.com/auth/keys')
  if (!response.ok) throw new Error('Apple keys unavailable')
  appleKeys = { at: now, keys: ((await response.json()) as { keys: JsonWebKey[] }).keys }
  return appleKeys.keys
}

/** Sends a sign-in code: through Resend when configured; in tests, to the outbox table. */
async function sendCode(env: AccountsEnv, email: string, otp: string): Promise<void> {
  if (env.TEST_MODE === '1') {
    await env.DB.prepare('INSERT OR REPLACE INTO test_outbox (email, otp) VALUES (?, ?)').bind(email, otp).run()
    return
  }
  if (!env.RESEND_API_KEY) throw new Error('Email is not set up on this server')
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: env.EMAIL_FROM ?? 'Ambio <accounts@ambio.dev>',
      to: [email],
      subject: `${otp} is your Ambio sign-in code`,
      text: `Your Ambio sign-in code is ${otp}. It expires in 10 minutes. If you did not ask for it, you can ignore this email.`,
    }),
  })
  if (!response.ok) throw new Error('The sign-in code could not be sent')
}

/** Whether the web sign-in page offers Apple: it needs the Services ID and its key. */
export const appleWebReady = (env: AccountsEnv) => !!(env.APPLE_SERVICES_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY)

let appleSecret: { at: number; value: string; key: string } | undefined

/**
 * Sign in with Apple's client secret for the web: a JWT signed with the
 * team's Sign in with Apple key, valid for up to six months; made here and
 * remade daily, so nothing expires unnoticed.
 */
export async function appleClientSecret(env: AccountsEnv, now = Date.now()): Promise<string | undefined> {
  if (!appleWebReady(env)) return undefined
  const cacheKey = `${env.APPLE_TEAM_ID}:${env.APPLE_KEY_ID}:${env.APPLE_SERVICES_ID}`
  if (appleSecret && appleSecret.key === cacheKey && now - appleSecret.at < 86_400_000) return appleSecret.value
  const pem = env.APPLE_PRIVATE_KEY!.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), char => char.charCodeAt(0)), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const part = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const iat = Math.floor(now / 1000)
  const body = `${part({ alg: 'ES256', kid: env.APPLE_KEY_ID })}.${part({ iss: env.APPLE_TEAM_ID, iat, exp: iat + 60 * 60 * 24 * 150, aud: 'https://appleid.apple.com', sub: env.APPLE_SERVICES_ID })}`
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(body)))
  let text = ''
  for (const byte of signature) text += String.fromCharCode(byte)
  const value = `${body}.${btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
  appleSecret = { at: now, value, key: cacheKey }
  return value
}

/** The auth for a request, with Apple's web client secret when it is set up. */
export async function authFor(env: AccountsEnv) {
  return createAuth(env, await appleClientSecret(env).catch(() => undefined))
}

export function createAuth(env: AccountsEnv, appleSecretValue?: string) {
  const apple = appleAudiences(env)
  return betterAuth({
    appName: 'Ambio',
    baseURL: env.BASE_URL,
    basePath: '/v1/auth',
    secret: env.AUTH_SECRET,
    database: env.DB,
    trustedOrigins: [env.BASE_URL],
    session: {
      // Phones and computers stay signed in; each use within a day extends it.
      expiresIn: 60 * 60 * 24 * 365,
      updateAge: 60 * 60 * 24,
    },
    user: {
      deleteUser: {
        enabled: true,
        // Better Auth removes the user, sessions and sign-ins; the personal organization and its records go too.
        // A Paddle subscription is cancelled first; if Paddle can't confirm, the account stays so billing never outlives it.
        beforeDelete: async user => {
          try { await cancelPaddleForDeletion(env, personalId(user.id)) } catch (error) {
            throw new APIError('BAD_GATEWAY', { message: `Ambio Pro could not be cancelled, so the account was not deleted. ${error instanceof Error ? error.message : ''}`.trim() })
          }
        },
        afterDelete: async user => { await deletePersonalOrganization(env.DB, user.id) },
      },
    },
    account: {
      accountLinking: {
        enabled: true,
        // Never link a sign-in to an account because the email matches.
        disableImplicitLinking: true,
        // Linked explicitly while signed in, so the provider's email may differ (Apple's private relay addresses do).
        allowDifferentEmails: true,
        allowUnlinkingAll: false,
      },
    },
    socialProviders: {
      ...(apple.length ? {
        apple: {
          // The web flow uses the Services ID; the app's native tokens are checked against the bundle ids too.
          clientId: env.APPLE_SERVICES_ID ?? apple[0]!,
          clientSecret: appleSecretValue ?? '',
          audience: apple,
          verifyIdToken: (token: string) => verifyAppleToken(env, token),
        },
      } : {}),
      ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, prompt: 'select_account' } } : {}),
      ...(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET ? { github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET } } : {}),
    },
    plugins: [
      bearer(),
      emailOTP({ expiresIn: 600, sendVerificationOTP: ({ email, otp }) => sendCode(env, email, otp) }),
      organization(),
      deviceAuthorization({
        expiresIn: '10m',
        interval: '3s',
        validateClient: clientId => clientId === DESKTOP_CLIENT,
        verificationUri: '/device',
      }),
    ],
  })
}

export type Auth = ReturnType<typeof createAuth>
