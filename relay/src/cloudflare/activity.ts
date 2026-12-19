import type { ActivityFrame } from '../relay.ts'

export interface ActivityEnv {
  APNS_TEAM_ID?: string
  APNS_KEY_ID?: string
  APNS_PRIVATE_KEY?: string
  APNS_BUNDLE?: string
  APNS_SANDBOX?: string
}

export function activityBundle(env: ActivityEnv) {
  return env.APNS_TEAM_ID && env.APNS_KEY_ID && env.APNS_PRIVATE_KEY &&
    /^com\.maxwmeadow\.ambio(\.(dev|preview))?$/.test(env.APNS_BUNDLE ?? '') ? env.APNS_BUNDLE : undefined
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const part = (object: object) => encode(new TextEncoder().encode(JSON.stringify(object)))
let cached: { id: string; at: number; jwt: string } | undefined

async function providerToken(env: ActivityEnv, now: number) {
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

export function activityPayload(frame: ActivityFrame, now: number) {
  if (typeof frame.token !== 'string' || !/^[a-f0-9]{64,256}$/.test(frame.token) ||
      typeof frame.box !== 'string' || !/^[A-Za-z0-9+/]{40,3000}={0,2}$/.test(frame.box) ||
      !['update', 'waiting', 'end'].includes(frame.event) || !Number.isSafeInteger(frame.expires)) return
  const end = frame.event === 'end'
  return { aps: {
    timestamp: now, event: end ? 'end' : 'update', 'content-state': { box: frame.box },
    ...(end ? { 'dismissal-date': now + 90 } : { 'stale-date': Math.min(frame.expires, now + 900) }),
    ...(frame.event === 'waiting' ? { alert: { title: 'Ambio', body: 'Your agent needs you.' } } : {}),
  } }
}

export async function deliverActivity(env: ActivityEnv, frame: ActivityFrame) {
  const bundle = activityBundle(env)
  const now = Math.floor(Date.now() / 1000)
  const payload = activityPayload(frame, now)
  if (!bundle || !payload) return
  const server = env.APNS_SANDBOX === '1' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com'
  const response = await fetch('https://' + server + '/3/device/' + frame.token, {
    method: 'POST', redirect: 'error',
    headers: {
      authorization: 'bearer ' + await providerToken(env, now),
      'apns-push-type': 'liveactivity', 'apns-topic': bundle + '.push-type.liveactivity',
      'apns-priority': frame.event === 'update' ? '5' : '10',
      'apns-expiration': String(now + 90),
    },
    body: JSON.stringify(payload),
  })
  if (!response.ok) console.warn('Live Activity delivery failed', response.status)
}
