import { StatusBar } from 'expo-status-bar'
import { StyleSheet, Text, View } from 'react-native'
import Constants from 'expo-constants'
import { PROTOCOL_VERSION } from '@shared/remote/protocol.ts'

// A placeholder until pairing lands (WORK.md `remote-slice-app`). It proves the
// signed development build runs on the phone and bundles src/shared code.
export default function App() {
  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Ambio</Text>
      <Text style={styles.body}>Pairing with your computer comes next.</Text>
      <Text style={styles.detail}>
        {Constants.expoConfig?.name} {Constants.expoConfig?.version}, protocol {PROTOCOL_VERSION}
      </Text>
      <StatusBar style="light" />
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#244b45',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
    gap: 12,
  },
  title: { color: '#f5f3ed', fontSize: 34, fontWeight: '600' },
  body: { color: '#f5f3ed', fontSize: 17, textAlign: 'center' },
  detail: { color: '#f5f3ed', opacity: 0.6, fontSize: 13 },
})
