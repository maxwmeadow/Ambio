import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { NavigationBar } from '../ui/NavigationBar'
import { ConnectionProvider } from '../remote/connection'
import { AlertsProvider } from '../remote/alerts'
import { LookoutProvider } from '../remote/lookout'
import { usePalette } from '../ui/theme'

export default function RootLayout() {
  const palette = usePalette()
  const chat = { headerShown: false }
  return (
    <ConnectionProvider>
      <AlertsProvider><LookoutProvider>
        <Stack screenOptions={{
          header: ({ options, back }) => <NavigationBar title={options.title ?? ''} back={!!back} />,
          contentStyle: { backgroundColor: palette.background },
        }}>
          <Stack.Screen name="index" options={{ headerShown: false, title: 'Home', statusBarStyle: 'light' }} />
          <Stack.Screen name="welcome" options={{ headerShown: false, title: 'Welcome' }} />
          <Stack.Screen name="pair" options={{ title: 'Connect your computer' }} />
          <Stack.Screen name="new" options={chat} />
          <Stack.Screen name="live/[id]" options={{ ...chat, animation: 'none' }} />
          <Stack.Screen name="machine/index" options={{ title: '' }} />
          <Stack.Screen name="machine/projects" options={{ title: 'Projects' }} />
          <Stack.Screen name="machine/usage" options={{ title: 'Agent usage' }} />
          <Stack.Screen name="machine/permissions" options={{ title: 'This phone may' }} />
          <Stack.Screen name="notifications" options={{ title: 'Notifications' }} />
          <Stack.Screen name="account" options={{ title: 'Ambio account' }} />
          <Stack.Screen name="conversation/[workspaceId]/[conversationId]" options={chat} />
          <Stack.Screen name="plan/[workspaceId]/[sheetId]" options={{ title: 'Plan' }} />
          <Stack.Screen name="review/[workspaceId]/[conversationId]/index" options={{ title: 'Changes' }} />
          <Stack.Screen name="review/[workspaceId]/[conversationId]/file" options={{ title: '' }} />
          <Stack.Screen name="memory/[workspaceId]/index" options={{ title: 'Memory' }} />
          <Stack.Screen name="memory/[workspaceId]/client" options={{ title: '' }} />
          <Stack.Screen name="memory/[workspaceId]/note" options={{ title: '' }} />
          <Stack.Screen name="memory/[workspaceId]/file" options={{ title: '' }} />
        </Stack>
        <StatusBar style="auto" />
      </LookoutProvider></AlertsProvider>
    </ConnectionProvider>
  )
}
