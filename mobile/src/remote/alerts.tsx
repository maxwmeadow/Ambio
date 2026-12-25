/**
 * Notifications from paired computers (docs/REMOTE_AND_MOBILE_PLAN.md §8.4).
 * This phone gives each computer its push token and a key; the computer
 * decides what to send and seals it, and targets/alerts opens it. While the
 * app is in front it stays quiet, and tapping one opens its conversation.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AppState, Platform } from 'react-native'
import Constants from 'expo-constants'
import * as Notifications from 'expo-notifications'
import { router } from 'expo-router'
import { RemoteError, type RemoteClient } from '@shared/remote/client/remoteClient.ts'
import type { AlertChoices } from '@shared/remote/alerts.ts'
import { alertKeys } from './alertKeys'
import { changeAlertSettings, loadAlertSettings, useAlertSettings } from './alertSettings'
import { useComputers } from './connection'

/** Only the iPhone app has the extension that opens them. */
const supported = Platform.OS === 'ios'
const BUNDLE = Constants.expoConfig?.ios?.bundleIdentifier ?? ''
/** The computer asks again after this long while its relay is still connecting. */
const RETRY_MS = 15_000

/** Whether a computer can notify this phone. */
export type Delivery = 'ready' | 'relay' | 'old' | 'insecure'
/** What iOS lets Ambio do. */
type Permission = 'ask' | 'granted' | 'denied'

interface Alerts {
  permission?: Permission
  /** By host id; a computer not heard from yet is missing. */
  deliveries: Readonly<Record<string, Delivery>>
  /** Why this phone has no push address, when Apple gave none. */
  problem?: string
  turnOn(): Promise<void>
}
const AlertsContext = createContext<Alerts>({ deliveries: {}, turnOn: async () => {} })
export const useAlerts = () => useContext(AlertsContext)

if (supported) {
  void loadAlertSettings()
  // The screen in front already shows what happened.
  Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false }) })
}

const permissionOf = ({ granted, status }: Notifications.NotificationPermissionsStatus): Permission =>
  granted ? 'granted' : status === 'denied' ? 'denied' : 'ask'

/** Tells one computer where notifications go, or that none are wanted, each time it connects or that changes. */
function Registration({ hostId, client, secure, address, choices, report }: {
  hostId: string
  client: RemoteClient
  secure: boolean
  /** Unset: this phone wants none from it. */
  address?: { token: string; key: string }
  choices: AlertChoices
  report: (hostId: string, delivery: Delivery | undefined) => void
}) {
  const token = address?.token
  const key = address?.key
  const { waiting, finished, failed } = choices
  useEffect(() => {
    if (!secure) return report(hostId, 'insecure')
    let gone = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const args = token && key ? { token, key, bundle: BUNDLE, choices: { waiting, finished, failed } } : { stop: true, bundle: BUNDLE }
    const tell = () => {
      client.request<{ delivers: boolean | null }>('alerts.register', args).then(({ delivers }) => {
        if (gone) return
        if (delivers === null) timer = setTimeout(tell, RETRY_MS)
        else report(hostId, delivers ? 'ready' : 'relay')
      }, failure => {
        if (gone) return
        // An older computer does not know the request. Anything else is a lost connection, and the next one tells it again.
        if (failure instanceof RemoteError && failure.code === 'invalid') report(hostId, 'old')
      })
    }
    tell()
    return () => { gone = true; clearTimeout(timer) }
  }, [hostId, client, secure, token, key, waiting, finished, failed, report])
  return null
}

/** Opens what a tapped notification is about, on a computer this phone still knows. */
function useTaps() {
  const { computers, loading } = useComputers()
  const [tapped, setTapped] = useState<Record<string, unknown>>()
  useEffect(() => {
    if (!supported) return
    // Heard directly, not through useLastNotificationResponse: a later notification about the same
    // conversation replaces the one before under the same id, which that hook takes for the same tap.
    const hear = (response: Notifications.NotificationResponse | null) => {
      if (!response) return
      Notifications.clearLastNotificationResponse()
      setTapped({ ...response.notification.request.content.data })
    }
    hear(Notifications.getLastNotificationResponse())
    const sub = Notifications.addNotificationResponseReceivedListener(hear)
    return () => sub.remove()
  }, [])
  useEffect(() => {
    if (!tapped || loading) return
    setTapped(undefined)
    const { host, workspace, conversation } = tapped
    if (typeof host !== 'string' || typeof workspace !== 'string' || typeof conversation !== 'string') return
    if (!computers.some(({ paired }) => paired.host.id === host && paired.grants.projects.some(project => project.id === workspace))) return
    router.navigate({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { host, workspaceId: workspace, conversationId: conversation } })
  }, [tapped, loading, computers])
}

export function AlertsProvider({ children }: { children: ReactNode }) {
  const { computers, loading } = useComputers()
  const settings = useAlertSettings()
  const [permission, setPermission] = useState<Permission>()
  const [token, setToken] = useState<string>()
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<string>()
  const [deliveries, setDeliveries] = useState<Record<string, Delivery>>({})
  const wanted = !!settings?.on && permission === 'granted'
  useTaps()

  useEffect(() => {
    if (!supported) return
    const look = () => {
      void Notifications.getPermissionsAsync().then(status => setPermission(permissionOf(status)), () => {})
      // Ambio is open now: what they said is in the list.
      void Notifications.dismissAllNotificationsAsync().catch(() => {})
    }
    if (AppState.currentState === 'active') look()
    const sub = AppState.addEventListener('change', state => { if (state === 'active') look() })
    return () => sub.remove()
  }, [])

  useEffect(() => {
    if (!wanted) return
    let gone = false
    const sub = Notifications.addPushTokenListener(next => { if (!gone) setToken(String(next.data).toLowerCase()) })
    Notifications.getDevicePushTokenAsync().then(next => {
      if (gone) return
      setProblem(undefined)
      setToken(String(next.data).toLowerCase())
    }, () => { if (!gone) setProblem('Apple didn’t give this iPhone a notification address. Check its connection, then open Ambio again.') })
    return () => { gone = true; sub.remove() }
  }, [wanted])

  // A forgotten computer's key goes with it.
  const hosts = computers.map(entry => entry.paired.host.id).join('\n')
  useEffect(() => {
    if (!supported || loading) return
    let gone = false
    alertKeys(hosts ? hosts.split('\n') : []).then(next => { if (!gone) setKeys(next) },
      () => { if (!gone) setProblem('This iPhone couldn’t save the key that keeps notifications private.') })
    return () => { gone = true }
  }, [hosts, loading])

  const report = useCallback((hostId: string, delivery: Delivery | undefined) => setDeliveries(current => {
    if (current[hostId] === delivery) return current
    const { [hostId]: _old, ...rest } = current
    return delivery ? { ...rest, [hostId]: delivery } : rest
  }), [])

  const turnOn = useCallback(async () => {
    changeAlertSettings({ on: true })
    setPermission(permissionOf(await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } })))
  }, [])

  const value = useMemo<Alerts>(() => ({ permission, deliveries, ...(problem ? { problem } : {}), turnOn }), [permission, deliveries, problem, turnOn])
  return <AlertsContext.Provider value={value}>
    {supported && settings && permission && computers.map(({ paired, client, state }) => {
      const key = keys[paired.host.id]
      // Wanted, but the address or the key is still on its way: say nothing yet, so nothing is switched off meanwhile.
      if (!client || state.status.kind !== 'online' || (wanted && (!token || !key))) return null
      return <Registration key={paired.host.id} hostId={paired.host.id} client={client} secure={!!paired.noiseKey}
        address={wanted && token && key ? { token, key } : undefined} choices={settings.choices} report={report} />
    })}
    {children}
  </AlertsContext.Provider>
}
