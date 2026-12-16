/**
 * The addresses the gateway may listen on: the Tailscale interface only, in
 * Phases A and B (docs/REMOTE_AND_MOBILE_PLAN.md §7.8). No plain LAN listener.
 */
import os from 'node:os'

const inCgnat = (address: string) => {
  const parts = address.split('.').map(Number)
  // 100.64.0.0/10
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127
}
const inTailnetV6 = (address: string) => /^fd7a:115c:a1e0:/i.test(address)

/**
 * Tailscale's addresses on this machine; empty when Tailscale is not running.
 * Some networks hand out 100.64.0.0/10 addresses themselves (carrier-grade
 * NAT, some campus and hotspot Wi-Fi), so an interface counts only when it is
 * Tailscale's: named for it, or carrying a Tailscale IPv6 address too.
 */
export function tailscaleAddresses(interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): string[] {
  const found: string[] = []
  for (const [name, entries] of Object.entries(interfaces)) {
    const external = (entries ?? []).filter(entry => !entry.internal)
    const tailscale = /tailscale/i.test(name) || external.some(entry => entry.family === 'IPv6' && inTailnetV6(entry.address))
    if (!tailscale) continue
    for (const entry of external) {
      if (entry.family === 'IPv4' && inCgnat(entry.address)) found.push(entry.address)
      else if (entry.family === 'IPv6' && inTailnetV6(entry.address)) found.push(entry.address)
    }
  }
  return found
}

export const wsRoute = (address: string, port: number) => (address.includes(':') ? `ws://[${address}]:${port}` : `ws://${address}:${port}`)
