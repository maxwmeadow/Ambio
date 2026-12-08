import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { ConnectionProvider } from '../remote/connection'
import { usePalette } from '../ui/theme'

export default function RootLayout() {
  const palette = usePalette()
  return (
    <ConnectionProvider>
      <Stack screenOptions={{
        headerStyle: { backgroundColor: palette.background }, headerTintColor: palette.accent, headerTitleStyle: { color: palette.ink },
        headerShadowVisible: false, contentStyle: { backgroundColor: palette.background },
      }}>
        <Stack.Screen name="index" options={{ headerShown: false, title: 'Home' }} />
        <Stack.Screen name="pair" options={{ title: 'Pair with your computer' }} />
        <Stack.Screen name="new" options={{ title: 'New conversation', presentation: 'modal' }} />
        <Stack.Screen name="machine" options={{ title: 'Computer' }} />
        <Stack.Screen name="conversation/[workspaceId]/[conversationId]" options={{ title: '' }} />
        <Stack.Screen name="review/[workspaceId]/[conversationId]/index" options={{ title: 'Review' }} />
        <Stack.Screen name="review/[workspaceId]/[conversationId]/file" options={{ title: '' }} />
      </Stack>
      <StatusBar style="auto" />
    </ConnectionProvider>
  )
}
