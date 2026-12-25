import type { ActivityFrame } from '../relay.ts'
import { isBox, isToken, push, pushBundle, type PushEnv } from './apns.ts'

export function activityPayload(frame: ActivityFrame, now: number) {
  if (!isToken(frame.token) || !isBox(frame.box) ||
      !['update', 'waiting', 'end'].includes(frame.event) || !Number.isSafeInteger(frame.expires)) return
  const end = frame.event === 'end'
  return { aps: {
    timestamp: now, event: end ? 'end' : 'update', 'content-state': { box: frame.box },
    ...(end ? { 'dismissal-date': now + 90 } : { 'stale-date': Math.min(frame.expires, now + 900) }),
    ...(frame.event === 'waiting' && frame.quiet !== true ? { alert: { title: 'Ambio', body: 'Your agent needs you.' } } : {}),
  } }
}

export async function deliverActivity(env: PushEnv, frame: ActivityFrame) {
  const bundle = pushBundle(env)
  const now = Math.floor(Date.now() / 1000)
  const payload = activityPayload(frame, now)
  if (!bundle || !payload) return
  await push(env, frame.token, {
    'apns-push-type': 'liveactivity', 'apns-topic': bundle + '.push-type.liveactivity',
    'apns-priority': frame.event === 'update' ? '5' : '10', 'apns-expiration': String(now + 90),
  }, payload, 'Live Activity')
}
