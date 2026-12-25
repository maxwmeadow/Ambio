/** Apple's push service, for the relay: one signing key covers Live Activities and notifications. */
export interface PushEnv {
  APNS_TEAM_ID?: string
  APNS_KEY_ID?: string
  APNS_PRIVATE_KEY?: string
  APNS_BUNDLE?: string
  APNS_SANDBOX?: string
}

/** The app this relay may push to; undefined when it is not set up to. */
export function pushBundle(env: PushEnv) {
  return env.APNS_TEAM_ID && env.APNS_KEY_ID && env.APNS_PRIVATE_KEY &&
    /^com\.maxwmeadow\.ambio(\.(dev|preview))?$/.test(env.APNS_BUNDLE ?? '') ? env.APNS_BUNDLE : undefined
}

export const isToken = (token: unknown): token is string => typeof token === 'string' && /^[a-f0-9]{64,256}$/.test(token)
export const isBox = (box: unknown): box is string => typeof box === 'string' && /^[A-Za-z0-9+/]{40,3000}={0,2}$/.test(box)

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const part = (object: object) => encode(new TextEncoder().encode(JSON.stringify(object)))
let cached: { id: string; at: number; jwt: string } | undefined

async function providerToken(env: PushEnv, now: number) {
  const id = env.APNS_TEAM_ID + '/' + env.APNS_KEY_ID
  if (cached?.id === id && now - cached.at < 3000) return cached.jwt
  const pem = env.APNS_PRIVATE_KEY!.replace(/-----[^-]+-----|\s/g, '')
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const body = part({ alg: 'ES256', kid: env.APNS_KEY_ID }) + '.' + part({ iss: env.APNS_TEAM_ID, iat: now })
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(body))
  const jwt = body + '.' + encode(new Uint8Array(signature))
  cached = { id, at: now, jwt }
  return jwt
}

/** Sends one push. `gone`: nothing receives this token any more. */
export async function push(env: PushEnv, token: string, headers: Record<string, string>, payload: object, what: string): Promise<{ gone: boolean }> {
  const server = env.APNS_SANDBOX === '1' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com'
  const response = await fetch('https://' + server + '/3/device/' + token, {
    method: 'POST', redirect: 'error',
    headers: { authorization: 'bearer ' + await providerToken(env, Math.floor(Date.now() / 1000)), ...headers },
    body: JSON.stringify(payload),
  })
  if (response.ok) return { gone: false }
  const { reason } = await response.json().catch(() => ({})) as { reason?: string }
  console.warn(what + ' delivery failed', response.status, reason ?? '')
  return { gone: response.status === 410 || reason === 'BadDeviceToken' }
}
