import { useEffect, useState } from 'react'
import { Alert, Linking, ScrollView, StyleSheet, Text, TextInput, View, useColorScheme } from 'react-native'
import * as AppleAuthentication from 'expo-apple-authentication'
import { formatBytes } from '@shared/remote/attachments.ts'
import { useComputers } from '../remote/connection'
import {
  PRO_PRODUCTS, addSignInWithBrowser, browserSignIns, buyPro, deleteAccount, signInWithBrowser, linkApple, proPrices, refreshAccount, restorePurchases, sendEmailCode, signInWithApple, signInWithEmailCode, signOut,
  useAmbioAccount, type AccountStatus,
} from '../remote/ambioAccount'
import { Button } from '../ui/Button'
import { type, usePalette } from '../ui/theme'

/**
 * The Ambio account: needed only for Ambio's hosted relay, which reaches a
 * computer away from home without Tailscale. The computer signs in to the
 * same account.
 */
export default function AccountScreen() {
  const palette = usePalette()
  const { computers } = useComputers()
  const { signedIn, status } = useAmbioAccount()
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  // Signed in or upgraded: reconnect at once rather than at the next retry.
  const reconnect = () => { for (const { client } of computers) client?.probe() }

  const run = async (work: () => Promise<AccountStatus | undefined | void>) => {
    setBusy(true)
    setProblem('')
    try {
      const next = await work()
      if (next && next.relay.allowed) reconnect()
    } catch (error) {
      // Cancelling the Apple sheet is not a problem to report.
      if ((error as { code?: string }).code !== 'ERR_REQUEST_CANCELED') setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { if (signedIn) void refreshAccount().catch(() => {}) }, [signedIn])

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={[type.body, { color: palette.ink }]}>
        Ambio works without an account. Signing in lets this phone reach your computer through Ambio's relay, away from
        home and without Tailscale. Sign in to the same account on the computer, in Settings, Account. Sessions are
        encrypted end to end, so the relay cannot read them.
      </Text>
      {!signedIn && <SignIn busy={busy} run={run} />}
      {signedIn && status && <Signedin status={status} busy={busy} run={run} />}
      {!!problem && <Text style={[type.small, { color: palette.danger }]}>{problem}</Text>}
    </ScrollView>
  )
}

export type Run = (work: () => Promise<AccountStatus | undefined | void>) => Promise<void>

export function SignIn({ busy, run, cta = 'sign-in' }: { busy: boolean; run: Run; cta?: 'sign-in' | 'continue' }) {
  const palette = usePalette()
  const dark = useColorScheme() === 'dark'
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [others, setOthers] = useState<('google' | 'github')[]>([])
  useEffect(() => { void browserSignIns().then(setOthers, () => {}) }, [])
  const input = [styles.input, { color: palette.ink, backgroundColor: palette.surface, borderColor: palette.line }]
  return (
    <View style={styles.group}>
      <AppleAuthentication.AppleAuthenticationButton
        buttonType={cta === 'continue' ? AppleAuthentication.AppleAuthenticationButtonType.CONTINUE : AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
        buttonStyle={dark ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
        cornerRadius={12} style={[styles.apple, busy && { opacity: 0.5 }]} onPress={() => { if (!busy) void run(signInWithApple) }} />
      {!codeSent && others.map(provider => (
        <Button key={provider} label={`Continue with ${provider === 'google' ? 'Google' : 'GitHub'}`} kind="secondary" disabled={busy}
          onPress={() => void run(() => signInWithBrowser(provider))} />
      ))}
      <Text style={[type.small, styles.or, { color: palette.muted }]}>or with email</Text>
      {!codeSent ? (
        <>
          <TextInput accessibilityLabel="Email" value={email} onChangeText={setEmail} placeholder="you@example.com" placeholderTextColor={palette.faint}
            autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="emailAddress" returnKeyType="send" style={input}
            onSubmitEditing={() => { if (email.includes('@')) void run(async () => { await sendEmailCode(email.trim()); setCodeSent(true) }) }} />
          <Button label="Email me a code" kind="secondary" disabled={busy || !email.includes('@')}
            onPress={() => void run(async () => { await sendEmailCode(email.trim()); setCodeSent(true) })} />
        </>
      ) : (
        <>
          <Text style={[type.small, { color: palette.muted }]}>We emailed a code to {email.trim()}.</Text>
          <TextInput accessibilityLabel="Sign-in code" value={code} onChangeText={setCode} placeholder="Code" placeholderTextColor={palette.faint}
            keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" autoFocus style={input}
            onSubmitEditing={() => void run(() => signInWithEmailCode(email.trim(), code.trim()))} />
          <Button label="Sign in" disabled={busy || !code.trim()} onPress={() => void run(() => signInWithEmailCode(email.trim(), code.trim()))} />
          <Button label="Use another email" kind="secondary" disabled={busy} onPress={() => { setCodeSent(false); setCode('') }} />
        </>
      )}
    </View>
  )
}

/** Adding Apple, Google or GitHub, so any of them signs in to this same account. */
function AddSignIns({ status, busy, run }: { status: AccountStatus; busy: boolean; run: Run }) {
  const palette = usePalette()
  const [others, setOthers] = useState<('google' | 'github')[]>([])
  useEffect(() => { void browserSignIns().then(setOthers, () => {}) }, [])
  const missing = others.filter(provider => !status.signIns.includes(provider))
  if (status.signIns.includes('apple') && !missing.length) return null
  return (
    <View style={styles.group}>
      <Text style={[type.small, { color: palette.muted }]}>Add a way to sign in to this same account.</Text>
      {!status.signIns.includes('apple') && <Button label="Add Apple" kind="secondary" disabled={busy} onPress={() => void run(linkApple)} />}
      {missing.map(provider => (
        <Button key={provider} label={`Add ${provider === 'google' ? 'Google' : 'GitHub'}`} kind="secondary" disabled={busy} onPress={() => void run(() => addSignInWithBrowser(provider))} />
      ))}
    </View>
  )
}

function Signedin({ status, busy, run }: { status: AccountStatus; busy: boolean; run: Run }) {
  const palette = usePalette()
  const [prices, setPrices] = useState<{ monthly?: string; yearly?: string }>({})
  const pro = status.plan === 'pro'
  // On the trial the plan is Pro, but Pro can still be bought.
  const subscribed = pro && !status.trialEnds
  const { relay } = status

  useEffect(() => {
    if (subscribed) return
    let current = true
    proPrices().then(next => { if (current) setPrices(next) }, () => {})
    return () => { current = false }
  }, [subscribed])

  const share = Math.min(1, relay.used / relay.allowance)
  const resets = new Date(relay.resetsAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })
  return (
    <View style={styles.group}>
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.line }]}>
        <Text style={[type.caption, { color: palette.muted }]}>{status.trialEnds ? 'Ambio Pro trial' : pro ? 'Ambio Pro' : 'Free'}</Text>
        <Text style={[type.body, { color: palette.ink }]}>{status.user.email}</Text>
        {relay.reason === 'blocked' ? (
          <Text style={[type.small, { color: palette.danger }]}>This account cannot use the relay. Tailscale still works.</Text>
        ) : pro ? (
          <>
            <Text style={[type.small, { color: palette.muted }]}>
              The relay without a monthly allowance.{status.trialEnds
                ? ` Until ${new Date(status.trialEnds).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}, then Free with a monthly allowance.`
                : status.subscription ? ` Renews or ends ${new Date(status.subscription.periodEnd).toLocaleDateString()}.` : ''}
            </Text>
            <Text style={[type.small, { color: relay.allowed ? palette.muted : palette.danger }]}>
              {relay.allowed ? `${formatBytes(relay.used)} of relay used this month.` : `The relay is paused until ${resets} after unusually heavy use. At home and over Tailscale, everything still works.`}
            </Text>
          </>
        ) : (
          <>
            <Text style={[type.small, { color: relay.allowed ? palette.muted : palette.danger }]}>
              {relay.allowed
                ? `${formatBytes(relay.used)} of ${formatBytes(relay.allowance)} of relay used this month. Resets ${resets}.`
                : relay.reason === 'allowance' ? `This month's free relay is used up. What is running finishes streaming, then the relay pauses until ${resets}, or until you get Ambio Pro. At home and over Tailscale, everything works.`
                : `The relay is stopped until ${resets}. At home and over Tailscale, everything works.`}
            </Text>
            <View style={[styles.track, { backgroundColor: palette.line }]}>
              <View style={[styles.fill, { width: `${Math.round(share * 100)}%`, backgroundColor: share >= 0.8 ? palette.danger : palette.accent }]} />
            </View>
          </>
        )}
      </View>
      {!subscribed && relay.reason !== 'blocked' && (
        <View style={styles.group}>
          <Button label={prices.monthly ? `Ambio Pro, ${prices.monthly} a month` : 'Ambio Pro, monthly'} disabled={busy}
            onPress={() => void run(() => buyPro(PRO_PRODUCTS.monthly, status.appAccountToken))} />
          <Button label={prices.yearly ? `Ambio Pro, ${prices.yearly} a year` : 'Ambio Pro, yearly'} kind="secondary" disabled={busy}
            onPress={() => void run(() => buyPro(PRO_PRODUCTS.yearly, status.appAccountToken))} />
          <Text style={[type.small, { color: palette.muted }]}>
            The relay without a monthly allowance, on every computer and phone signed in to this account. Renews until you
            cancel, at least a day before it renews, in Settings, your name, Subscriptions. Ambio on your computer,
            Tailscale and your own relay stay free.
          </Text>
          <View style={styles.links}>
            <Text style={[type.small, { color: palette.accent }]} accessibilityRole="link" onPress={() => void Linking.openURL('https://useambio.com/terms')}>Terms of use</Text>
            <Text style={[type.small, { color: palette.accent }]} accessibilityRole="link" onPress={() => void Linking.openURL('https://useambio.com/privacy')}>Privacy policy</Text>
          </View>
          <Button label="Restore purchases" kind="secondary" disabled={busy} onPress={() => void run(restorePurchases)} />
        </View>
      )}
      <AddSignIns status={status} busy={busy} run={run} />
      {pro && status.subscription?.provider === 'paddle' && (
        <Text style={[type.small, { color: palette.muted }]}>Bought on a computer: change or cancel it there, in Settings, Account.</Text>
      )}
      {pro && status.subscription?.provider === 'apple' && (
        <Button label="Manage subscription" kind="secondary" onPress={() => void Linking.openURL('https://apps.apple.com/account/subscriptions')} />
      )}
      <Button label="Sign out" kind="secondary" disabled={busy} onPress={() => Alert.alert('Sign out of Ambio?', 'This phone will reach your computers only at home or over Tailscale until you sign in again.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign out', style: 'destructive', onPress: () => void run(signOut) },
      ])} />
      <Button label="Delete account" kind="secondary" disabled={busy} onPress={() => Alert.alert(
        'Delete your Ambio account?',
        `This deletes the account, its usage and its sign-ins, on every device. It cannot be undone.${pro && status.subscription?.provider === 'apple' ? ' Cancel Ambio Pro in Settings, your name, Subscriptions, or it keeps renewing.' : ''}`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Delete', style: 'destructive', onPress: () => void run(deleteAccount) },
        ],
      )} />
    </View>
  )
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 18, paddingBottom: 48 },
  group: { gap: 10 },
  links: { flexDirection: 'row', gap: 18 },
  card: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 8 },
  apple: { height: 46 },
  or: { textAlign: 'center' },
  input: { minHeight: 48, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, fontSize: 17 },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6 },
})
