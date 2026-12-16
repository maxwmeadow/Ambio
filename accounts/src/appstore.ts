/**
 * App Store purchases for Ambio Pro: StoreKit 2's signed transactions and App
 * Store Server Notifications V2 are JWS signed by Apple, with the
 * certificate chain in the header. The accounts service checks the chain up to Apple
 * Root CA - G3, pinned below (from apple.com/certificateauthority, SHA-256
 * 63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79,
 * valid to 2039), the marker extensions Apple puts on the intermediate and
 * leaf, each certificate's dates, and the JWS signature, as Apple's own
 * App Store Server Library does. No App Store key is needed.
 */

const APPLE_ROOT_CA_G3 = 'MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA=='

/** Apple's marker extensions: the WWDR intermediate, and the App Store receipt-signing leaf. */
const INTERMEDIATE_MARKER = '1.2.840.113635.100.6.2.1'
const LEAF_MARKER = '1.2.840.113635.100.6.11.1'

const fromBase64 = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))

interface Der { tag: number; start: number; header: number; length: number; end: number }

/** One DER element at `at`. */
function der(bytes: Uint8Array, at: number): Der {
  const tag = bytes[at]!
  let length = bytes[at + 1]!
  let header = 2
  if (length & 0x80) {
    const count = length & 0x7f
    if (count < 1 || count > 3) throw new Error('Unsupported DER length')
    length = 0
    for (let i = 0; i < count; i++) length = (length << 8) | bytes[at + 2 + i]!
    header += count
  }
  const end = at + header + length
  if (end > bytes.length) throw new Error('Truncated DER')
  return { tag, start: at, header, length, end }
}

function children(bytes: Uint8Array, parent: Der): Der[] {
  const out: Der[] = []
  for (let at = parent.start + parent.header; at < parent.end;) { const child = der(bytes, at); out.push(child); at = child.end }
  return out
}

const content = (bytes: Uint8Array, item: Der) => bytes.subarray(item.start + item.header, item.end)
const whole = (bytes: Uint8Array, item: Der) => bytes.subarray(item.start, item.end)

function oidText(value: Uint8Array): string {
  const parts = [Math.floor(value[0]! / 40), value[0]! % 40]
  let n = 0
  for (let i = 1; i < value.length; i++) { n = n * 128 + (value[i]! & 0x7f); if (!(value[i]! & 0x80)) { parts.push(n); n = 0 } }
  return parts.join('.')
}

function derTime(bytes: Uint8Array, item: Der): number {
  const text = new TextDecoder().decode(content(bytes, item))
  const full = item.tag === 0x17 ? `${Number(text.slice(0, 2)) >= 50 ? '19' : '20'}${text}` : text
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(full)
  if (!m) throw new Error('Unsupported certificate time')
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
}

interface Certificate {
  tbs: Uint8Array
  signatureAlgorithm: string
  /** DER ECDSA signature. */
  signature: Uint8Array
  spki: Uint8Array
  curve: string
  notBefore: number
  notAfter: number
  extensions: string[]
}

const EC_CURVES: Record<string, { name: 'P-256' | 'P-384'; size: number }> = {
  '1.2.840.10045.3.1.7': { name: 'P-256', size: 32 },
  '1.3.132.0.34': { name: 'P-384', size: 48 },
}
const SIGNATURE_HASH: Record<string, 'SHA-256' | 'SHA-384'> = { '1.2.840.10045.4.3.2': 'SHA-256', '1.2.840.10045.4.3.3': 'SHA-384' }

function parseCertificate(bytes: Uint8Array): Certificate {
  const cert = der(bytes, 0)
  const [tbsItem, algItem, sigItem] = children(bytes, cert)
  if (!tbsItem || !algItem || !sigItem || sigItem.tag !== 0x03) throw new Error('Not a certificate')
  const tbsParts = children(bytes, tbsItem)
  // [0] version is present on v3 certificates.
  const offset = tbsParts[0]!.tag === 0xa0 ? 1 : 0
  const validity = children(bytes, tbsParts[offset + 3]!)
  const spkiItem = tbsParts[offset + 5]!
  const spkiAlg = children(bytes, children(bytes, spkiItem)[0]!)
  const extensions: string[] = []
  const extWrapper = tbsParts.find(part => part.tag === 0xa3)
  if (extWrapper) {
    for (const ext of children(bytes, children(bytes, extWrapper)[0]!)) extensions.push(oidText(content(bytes, children(bytes, ext)[0]!)))
  }
  const sigBits = content(bytes, sigItem)
  return {
    tbs: whole(bytes, tbsItem),
    signatureAlgorithm: oidText(content(bytes, children(bytes, algItem)[0]!)),
    signature: sigBits.subarray(1),
    spki: whole(bytes, spkiItem),
    curve: spkiAlg[1] ? oidText(content(bytes, spkiAlg[1])) : '',
    notBefore: derTime(bytes, validity[0]!),
    notAfter: derTime(bytes, validity[1]!),
    extensions,
  }
}

/** A DER ECDSA signature as the raw r||s WebCrypto verifies. */
function rawSignature(signature: Uint8Array, size: number): Uint8Array {
  const seq = der(signature, 0)
  const [r, s] = children(signature, seq)
  const out = new Uint8Array(size * 2)
  for (const [index, part] of [r!, s!].entries()) {
    let value = content(signature, part)
    while (value.length > size && value[0] === 0) value = value.subarray(1)
    if (value.length > size) throw new Error('Bad signature')
    out.set(value, index * size + (size - value.length))
  }
  return out
}

async function signedBy(child: Certificate, parent: Certificate): Promise<boolean> {
  const curve = EC_CURVES[parent.curve]
  const hash = SIGNATURE_HASH[child.signatureAlgorithm]
  if (!curve || !hash) return false
  const key = await crypto.subtle.importKey('spki', new Uint8Array(parent.spki), { name: 'ECDSA', namedCurve: curve.name }, false, ['verify'])
  return crypto.subtle.verify({ name: 'ECDSA', hash }, key, new Uint8Array(rawSignature(child.signature, curve.size)), new Uint8Array(child.tbs))
}

const appleRoot = parseCertificate(fromBase64(APPLE_ROOT_CA_G3))

/** The pinned root's self-signature checks out: proves this parser and its P-384 path on Apple's own certificate. */
export const appleRootSelfSigned = () => signedBy(appleRoot, appleRoot)

/**
 * The payload of a JWS Apple signed: checks the chain in its header up to the
 * pinned root and the signature. Throws when anything does not check out.
 */
export async function verifyAppleJws<T = Record<string, unknown>>(jws: string, options: { now?: number; root?: string } = {}): Promise<T> {
  const now = options.now ?? Date.now()
  // Tests pass their own root; everything else uses Apple's.
  const root = options.root ? parseCertificate(fromBase64(options.root)) : appleRoot
  const [headerText, payloadText, signatureText] = jws.split('.')
  if (!headerText || !payloadText || !signatureText) throw new Error('Not a JWS')
  const header = JSON.parse(new TextDecoder().decode(fromBase64(headerText))) as { alg?: string; x5c?: string[] }
  if (header.alg !== 'ES256' || !Array.isArray(header.x5c) || header.x5c.length < 2) throw new Error('Unexpected JWS header')
  const leaf = parseCertificate(fromBase64(header.x5c[0]!))
  const intermediate = parseCertificate(fromBase64(header.x5c[1]!))
  for (const cert of [leaf, intermediate, root]) if (now < cert.notBefore || now > cert.notAfter) throw new Error('A certificate is out of date')
  if (!intermediate.extensions.includes(INTERMEDIATE_MARKER) || !leaf.extensions.includes(LEAF_MARKER)) throw new Error('Not an App Store certificate')
  if (!await signedBy(intermediate, root) || !await signedBy(leaf, intermediate)) throw new Error('The certificate chain does not lead to Apple')
  if (EC_CURVES[leaf.curve]?.name !== 'P-256') throw new Error('Unexpected key')
  const key = await crypto.subtle.importKey('spki', new Uint8Array(leaf.spki), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64(signatureText), new TextEncoder().encode(`${headerText}.${payloadText}`))
  if (!ok) throw new Error('The JWS signature does not check out')
  return JSON.parse(new TextDecoder().decode(fromBase64(payloadText))) as T
}

/** What the accounts service reads from a signed transaction (JWSTransactionDecodedPayload). */
export interface AppleTransaction {
  bundleId: string
  productId: string
  originalTransactionId: string
  transactionId: string
  expiresDate?: number
  revocationDate?: number
  appAccountToken?: string
  environment?: 'Sandbox' | 'Production' | 'Xcode' | 'LocalTesting'
  type?: string
}

/** The App Store's appAccountToken for an organization: a UUID derived from its id, so a purchase names who it is for. */
export async function appAccountToken(organizationId: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ambio-app-account:${organizationId}`))).slice(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
