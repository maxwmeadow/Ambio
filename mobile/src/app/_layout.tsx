import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { ConnectionProvider } from '../remote/connection'
import { usePalette } from '../ui/theme'

export default function RootLayout() {
  const palette = usePalette()
  return (
    <ConnectionProvider>
      <Stack screenOptions={{ headerStyle: { backgroundColor: palette.background }, headerTintColor: palette.ink, contentStyle: { backgroundColor: palette.background } }}>
        <Stack.Screen name="index" options={{ title: 'Ambio' }} />
        <Stack.Screen name="pair" options={{ title: 'Pair with your computer' }} />
        <Stack.Screen name="new" options={{ title: 'New conversation', presentation: 'modal' }} />
        <Stack.Screen name="conversation/[workspaceId]/[conversationId]" options={{ title: 'Conversation' }} />
      </Stack>
      <StatusBar style="auto" />
    </ConnectionProvider>
  )
}
