import { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Linking, ScrollView, StyleSheet, Text, View, useColorScheme } from 'react-native'
import * as AppleAuthentication from 'expo-apple-authentication'
import { formatBytes } from '@shared/remote/attachments.ts'
import { useComputers } from '../remote/connection'
import { relayAccountStatus, relayOrigin, relayProductPrice, restoreRelayPurchases, signInWithApple, signOutOfRelay, subscribeToRelay, useRelayAccounts, type RelayAccountStatus } from '../remote/relayAccounts'
import { Button } from '../ui/Button'
import { type, usePalette } from '../ui/theme'

/**
 * The relay account: needed to reach a computer through a hosted relay
 * without Tailscale. One per relay the paired computers use.
 */
export default function AccountScreen() {
  const palette = usePalette()
  const { computers } = useComputers()
  const tokens = useRelayAccounts()
  const relays = useMemo(() => {
    const byOrigin = new Map<string, string[]>()
    for (const { paired } of computers) {
      for (const route of paired.routes) {
        const origin = relayOrigin(route)
        if (origin) byOrigin.set(origin, [...new Set([...(byOrigin.get(origin) ?? []), paired.host.name])])
      }
    }
    return [...byOrigin]
  }, [computers])
  // Signed in: reconnect at once rather than at the next retry.
  const retry = useCallback(() => { for (const { client } of computers) client?.probe() }, [computers])

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={[type.body, { color: palette.ink }]}>
        Away from your computer's network, this phone reaches it through a relay. Sessions are encrypted end to end, so the
        relay cannot read them. Signing in with Apple gives the relay an account to count your use against; it never sees
        your name or email.
      </Text>
      {relays.length === 0 && (
        <Text style={[type.small, { color: palette.muted }]}>
          None of your computers uses a relay yet. On the computer, open Settings, Devices, and set one under Reach this
          computer without Tailscale; this phone learns it the next time it connects.
        </Text>
      )}
      {relays.map(([origin, names]) => (
        <RelayAccount key={origin} origin={origin} names={names} signedIn={!!tokens[origin]} onSignedIn={retry} />
      ))}
    </ScrollView>
  )
}

function RelayAccount({ origin, names, signedIn, onSignedIn }: { origin: string; names: string[]; signedIn: boolean; onSignedIn: () => void }) {
  const palette = usePalette()
  const dark = useColorScheme() === 'dark'
  const [status, setStatus] = useState<RelayAccountStatus>()
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [price, setPrice] = useState<string>()

  useEffect(() => {
    if (!signedIn || status?.subscribed) return
    let current = true
    relayProductPrice().then(next => { if (current) setPrice(next) }, () => {})
    return () => { current = false }
  }, [signedIn, status?.subscribed])

  const run = async (work: () => Promise<RelayAccountStatus | undefined>) => {
    setBusy(true)
    setProblem('')
    try {
      const next = await work()
      if (next) { setStatus(next); if (next.allowed) onSignedIn() }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!signedIn) { setStatus(undefined); return }
    let current = true
    relayAccountStatus(origin).then(next => { if (current) setStatus(next) }, error => { if (current) setProblem(error instanceof Error ? error.message : String(error)) })
    return () => { current = false }
  }, [origin, signedIn])

  const signIn = async () => {
    setBusy(true)
    setProblem('')
    try {
      setStatus(await signInWithApple(origin))
      onSignedIn()
    } catch (error) {
      // Cancelling the Apple sheet is not a problem to report.
      if ((error as { code?: string }).code !== 'ERR_REQUEST_CANCELED') setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const host = origin.replace(/^https?:\/\//, '')
  const share = status && !status.subscribed ? Math.min(1, status.used / status.allowance) : 0
  return (
    <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.line }]}>
      <Text style={[type.caption, { color: palette.muted }]}>{host}</Text>
      <Text style={[type.small, { color: palette.muted }]}>Used by {names.join(' and ')}</Text>
      {!signedIn && (
        <AppleAuthentication.AppleAuthenticationButton
          buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
          buttonStyle={dark ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
          cornerRadius={12} style={[styles.apple, busy && { opacity: 0.5 }]} onPress={() => { if (!busy) void signIn() }} />
      )}
      {signedIn && status && (
        <View style={styles.usage}>
          <Text style={[type.body, { color: palette.ink }]}>
            {status.subscribed ? 'Subscribed' : status.reason === 'blocked' ? 'This account cannot use the relay.'
              : status.allowed ? `${formatBytes(status.used)} of ${formatBytes(status.allowance)} free used` : 'Free allowance used'}
          </Text>
          {!status.subscribed && status.reason !== 'blocked' && (
            <View style={[styles.track, { backgroundColor: palette.line }]}>
              <View style={[styles.fill, { width: `${Math.round(share * 100)}%`, backgroundColor: status.allowed ? palette.accent : palette.danger }]} />
            </View>
          )}
          {status.subscribed && status.subscribedUntil && (
            <Text style={[type.small, { color: palette.muted }]}>Renews or ends {new Date(status.subscribedUntil).toLocaleDateString()}.</Text>
          )}
        </View>
      )}
      {signedIn && status && !status.subscribed && status.reason !== 'blocked' && (
        <View style={styles.usage}>
          <Button label={price ? `Subscribe, ${price} a month` : 'Subscribe'} disabled={busy} onPress={() => void run(() => subscribeToRelay(origin, status.appAccountToken))} />
          <Text style={[type.small, { color: palette.muted }]}>
            Unlimited use of this relay. Renews monthly until you cancel, at least a day before it renews, in Settings, your
            name, Subscriptions. Tailscale and your own relay stay free.
          </Text>
          <Button label="Restore purchases" kind="secondary" disabled={busy} onPress={() => void run(() => restoreRelayPurchases(origin))} />
        </View>
      )}
      {signedIn && status?.subscribed && (
        <Button label="Manage subscription" kind="secondary" onPress={() => void Linking.openURL('https://apps.apple.com/account/subscriptions')} />
      )}
      {!!problem && <Text style={[type.small, { color: palette.danger }]}>{problem}</Text>}
      {signedIn && (
        <Button label="Sign out" kind="secondary" onPress={() => Alert.alert('Sign out of the relay?', 'This phone will reach your computers only over Tailscale until you sign in again.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Sign out', style: 'destructive', onPress: () => { void signOutOfRelay(origin) } },
        ])} />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 18, paddingBottom: 48 },
  card: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 10 },
  apple: { height: 46 },
  usage: { gap: 8 },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6 },
})
