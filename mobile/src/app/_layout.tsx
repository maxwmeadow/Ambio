import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { Platform } from 'react-native'
import { ConnectionProvider } from '../remote/connection'
import { usePalette } from '../ui/theme'

export default function RootLayout() {
  const palette = usePalette()
  // Chats scroll under a see-through header, as chat apps do; the screen sets its own title.
  const chat = { title: '', headerTransparent: Platform.OS === 'ios', headerBlurEffect: 'systemChromeMaterial' as const }
  return (
    <ConnectionProvider>
      <Stack screenOptions={{
        headerStyle: { backgroundColor: palette.background }, headerTintColor: palette.accent, headerTitleStyle: { color: palette.ink },
        headerShadowVisible: false, contentStyle: { backgroundColor: palette.background },
        headerBackButtonDisplayMode: 'minimal',
      }}>
        <Stack.Screen name="index" options={{ headerShown: false, title: 'Home', statusBarStyle: 'light' }} />
        <Stack.Screen name="welcome" options={{ headerShown: false, title: 'Welcome' }} />
        <Stack.Screen name="pair" options={{ title: 'Connect your computer' }} />
        <Stack.Screen name="new" options={chat} />
        <Stack.Screen name="machine" options={{ title: 'Computer' }} />
        <Stack.Screen name="account" options={{ title: 'Ambio account' }} />
        <Stack.Screen name="conversation/[workspaceId]/[conversationId]" options={chat} />
        <Stack.Screen name="plan/[workspaceId]/[sheetId]" options={{ title: 'Plan' }} />
        <Stack.Screen name="review/[workspaceId]/[conversationId]/index" options={{ title: 'Review' }} />
        <Stack.Screen name="review/[workspaceId]/[conversationId]/file" options={{ title: '' }} />
      </Stack>
      <StatusBar style="auto" />
    </ConnectionProvider>
  )
}
