import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import test from 'node:test'
import { appleClientSecret } from './auth.ts'

test('Sign in with Apple’s web client secret is a JWT signed with the team’s key, for the Services ID', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const env = { APPLE_SERVICES_ID: 'com.maxwmeadow.ambio.web', APPLE_TEAM_ID: 'TEAM123456', APPLE_KEY_ID: 'KEY1234567', APPLE_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }) }
  const secret = await appleClientSecret(env, Date.UTC(2026, 11, 12))
  const [header, payload, signature] = secret.split('.')
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'ES256', kid: 'KEY1234567' })
  const claims = JSON.parse(Buffer.from(payload, 'base64url'))
  assert.equal(claims.iss, 'TEAM123456')
  assert.equal(claims.sub, 'com.maxwmeadow.ambio.web')
  assert.equal(claims.aud, 'https://appleid.apple.com')
  assert.ok(claims.exp - claims.iat <= 15_777_000, 'within Apple’s six months')
  assert.ok(verify('sha256', Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')))
  assert.equal(await appleClientSecret({}), undefined)
})
