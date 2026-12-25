import type { AlertFrame } from '../relay.ts'
import { isBox, isToken, push, pushBundle, type PushEnv } from './apns.ts'

/** All a phone shows when it cannot open the seal: nothing about what the work is. */
const GENERIC: Record<AlertFrame['kind'], string> = {
  waiting: 'An agent needs you.', finished: 'An agent finished.', failed: 'An agent couldn’t finish.',
}
const DAY = 24 * 3600

export function alertPayload(frame: AlertFrame) {
  if (!isToken(frame.token) || !isBox(frame.box) || !Object.hasOwn(GENERIC, frame.kind) || !Number.isSafeInteger(frame.expires) ||
      typeof frame.collapse !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(frame.collapse)) return
  return { aps: { alert: { title: 'Ambio', body: GENERIC[frame.kind] }, sound: 'default', 'mutable-content': 1 }, box: frame.box }
}

export async function deliverAlert(env: PushEnv, frame: AlertFrame): Promise<{ gone: boolean }> {
  const bundle = pushBundle(env)
  const payload = alertPayload(frame)
  if (!bundle || !payload) return { gone: false }
  return push(env, frame.token, {
    'apns-push-type': 'alert', 'apns-topic': bundle, 'apns-priority': '10', 'apns-collapse-id': frame.collapse,
    'apns-expiration': String(Math.min(frame.expires, Math.floor(Date.now() / 1000) + DAY)),
  }, payload, 'Notification')
}
