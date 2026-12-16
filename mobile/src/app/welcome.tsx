import { useEffect, useState } from 'react'
import { router } from 'expo-router'
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { setWithoutAccount, useAmbioAccount, type AccountStatus } from '../remote/ambioAccount'
import { type, usePalette } from '../ui/theme'
import { SignIn } from './account'

/**
 * The first screen: sign in or create an Ambio account, so the phone reaches
 * the computer through Ambio's relay anywhere. Tailscale or one's own relay,
 * without an account, is the quieter choice at the bottom.
 */
export default function Welcome() {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const { signedIn } = useAmbioAccount()
  // Only a finished sign-in moves on: sending an email code is a step within it.
  useEffect(() => { if (signedIn) { void setWithoutAccount(false); router.replace('/pair') } }, [signedIn])

  const run = async (work: () => Promise<AccountStatus | undefined | void>) => {
    setBusy(true)
    setProblem('')
    try {
      await work()
    } catch (error) {
      if ((error as { code?: string }).code !== 'ERR_REQUEST_CANCELED') setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <KeyboardAvoidingView style={[styles.flex, { backgroundColor: palette.background }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={[styles.content, { paddingTop: insets.top + 56, paddingBottom: insets.bottom + 24 }]} keyboardShouldPersistTaps="handled">
        <View style={styles.top}>
          <Text style={[styles.brand, { color: palette.ink }]}>Ambio</Text>
          <Text style={[styles.title, { color: palette.ink }]}>Your agents, wherever you are.</Text>
          <Text style={[type.body, { color: palette.muted }]}>
            Sign in, or create a free account the same way. Your phone then reaches Ambio on your computer through
            Ambio's relay, on Wi-Fi or cellular, encrypted end to end.
          </Text>
        </View>
        <SignIn busy={busy} run={run} cta="continue" />
        {!!problem && <Text accessibilityRole="alert" style={[type.small, { color: palette.danger }]}>{problem}</Text>}
        <View style={styles.spacer} />
        <Pressable accessibilityRole="button" hitSlop={8} disabled={busy}
          onPress={() => { void setWithoutAccount(true).then(() => router.replace('/pair')) }}>
          <Text style={[type.small, styles.quiet, { color: palette.muted }]}>
            Use Ambio without an account, over <Text style={{ color: palette.accent }}>Tailscale or your own relay</Text>
          </Text>
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: 24, gap: 28 },
  top: { gap: 14 },
  brand: { fontSize: 22, fontWeight: '700', letterSpacing: -0.8 },
  title: { fontSize: 38, lineHeight: 41, fontWeight: '600', letterSpacing: -1.8, marginTop: 28 },
  spacer: { flex: 1, minHeight: 12 },
  quiet: { textAlign: 'center' },
})
