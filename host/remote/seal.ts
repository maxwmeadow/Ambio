import { createCipheriv, randomBytes } from 'node:crypto'

/** Seals what only the phone may read. CryptoKit's AES.GCM.SealedBox.combined is nonce || ciphertext || tag. */
export function seal(key: Buffer, value: object): string {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  return Buffer.concat([nonce, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]).toString('base64')
}

/** An AES-256 key as a phone sends it. */
export const isSealKey = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(value)
/** An Apple push token, in hexadecimal. */
export const isPushToken = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64,256}$/.test(value)
