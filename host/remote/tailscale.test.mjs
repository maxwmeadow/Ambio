import assert from 'node:assert/strict'
import test from 'node:test'
import { tailscaleAddresses } from './tailscale.ts'

const v4 = address => ({ address, family: 'IPv4', internal: false })
const v6 = address => ({ address, family: 'IPv6', internal: false })

test('only Tailscale interfaces count, not a network that hands out 100.64.0.0/10 itself', () => {
  assert.deepEqual(tailscaleAddresses({ 'Wi-Fi': [v4('100.64.0.67')] }), [])
  assert.deepEqual(tailscaleAddresses({ Tailscale: [v4('100.101.2.3')] }), ['100.101.2.3'])
  assert.deepEqual(tailscaleAddresses({ utun4: [v4('100.101.2.3'), v6('fd7a:115c:a1e0::1')] }), ['100.101.2.3', 'fd7a:115c:a1e0::1'])
  assert.deepEqual(tailscaleAddresses({ en0: [v4('192.168.1.5')], lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] }), [])
})
