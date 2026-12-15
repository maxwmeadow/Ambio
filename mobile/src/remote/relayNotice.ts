import { Alert } from 'react-native'
import { router } from 'expo-router'
import type { ConnectionStatus } from '@shared/remote/client/remoteClient.ts'
import { hasAccountSession, refreshAccount } from './ambioAccount'

/** Each problem is told once while the app runs, however many computers share the account. */
const told = new Set<string>()

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })
const nextMonth = () => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime() }
const pro = { text: 'Ambio Pro', onPress: () => router.push('/account') }

/**
 * Account and relay problems are an alert you dismiss, not a banner that
 * stays. Past the relay allowance, the turn under way finishes streaming,
 * then nothing crosses the relay until the reset; the computer still shows as
 * connected.
 */
export function tellRelayProblem(status: ConnectionStatus) {
  if (status.kind === 'online' && status.paused) {
    if (told.has('paused')) return
    told.add('paused')
    const until = day(status.paused.until)
    Alert.alert('This month’s relay is used up',
      status.paused.finishing
        ? `What your computer is working on now keeps streaming here until it finishes. Then the relay pauses until ${until}: nothing more is sent or received over it, though your computer still shows as connected. You can’t start anything new from this phone until then.\n\nAt home or over Tailscale, everything works as usual.`
        : `The relay is paused until ${until}. Nothing is sent or received over it, though your computer still shows as connected.\n\nAt home or over Tailscale, everything works as usual.`,
      [pro, { text: 'OK', style: 'cancel' }])
    return
  }
  if (status.kind !== 'offline' || !status.error) return
  const { code, message } = status.error
  if (code === 'relay-paused') {
    // Already told when the turn was finishing.
    if (told.has('paused')) return
    told.add('paused')
    Alert.alert('This month’s relay is used up',
      `The relay is paused until ${day(nextMonth())}. Your computer is still connected, but nothing is sent or received over the relay until then, so this phone shows what it last received.\n\nAt home or over Tailscale, everything works as usual.`,
      [pro, { text: 'OK', style: 'cancel' }])
    return
  }
  if (code !== 'account-required' && code !== 'allowance-used' && code !== 'account-mismatch') return
  // Signed in: the relay was reached before the account's token was. Fetch it; the connection tries again with it.
  if (code === 'account-required' && hasAccountSession()) { void refreshAccount().catch(() => {}); return }
  if (told.has(code)) return
  told.add(code)
  const title = code === 'account-required' ? 'Sign in to use the relay' : code === 'account-mismatch' ? 'Different Ambio accounts' : 'Relay stopped'
  Alert.alert(title, message, [
    { text: code === 'account-required' ? 'Sign in' : 'Ambio account', onPress: () => router.push('/account') },
    { text: 'OK', style: 'cancel' },
  ])
}
