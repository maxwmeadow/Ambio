import { Alert } from 'react-native'
import { router } from 'expo-router'
import type { ConnectionStatus } from '@shared/remote/client/remoteClient.ts'

/** Each problem is told once while the app runs, however many computers share the account. */
const told = new Set<string>()

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })

/**
 * Account and relay problems are an alert you dismiss, not a banner that stays:
 * past the allowance the phone keeps reading and only sending is paused.
 */
export function tellRelayProblem(status: ConnectionStatus) {
  if (status.kind === 'online' && status.paused) {
    const key = `paused:${status.paused.until}`
    if (told.has(key)) return
    told.add(key)
    Alert.alert('Sending paused',
      `This month’s free relay is used up. You can still read everything, but sending from your phone is paused until ${day(status.paused.until)}. At home or over Tailscale, everything works.`,
      [{ text: 'Ambio Pro', onPress: () => router.push('/account') }, { text: 'OK', style: 'cancel' }])
    return
  }
  if (status.kind !== 'offline' || !status.error) return
  const { code, message } = status.error
  if (code !== 'account-required' && code !== 'allowance-used' && code !== 'account-mismatch') return
  if (told.has(code)) return
  told.add(code)
  const title = code === 'account-required' ? 'Sign in to use the relay' : code === 'account-mismatch' ? 'Different Ambio accounts' : 'Relay stopped'
  Alert.alert(title, message, [
    { text: code === 'account-required' ? 'Sign in' : 'Ambio account', onPress: () => router.push('/account') },
    { text: 'OK', style: 'cancel' },
  ])
}
