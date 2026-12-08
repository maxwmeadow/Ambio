/**
 * The phone's one connection to its paired computer, shared by every screen.
 * What pairing returned (the pinned host, this device's id, the routes) is kept
 * in the Keychain; the RemoteClient reconnects by itself and resubscribes from
 * its cursors (src/shared/remote/client/remoteClient.ts).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AppState } from 'react-native'
import * as SecureStore from 'expo-secure-store'
import Constants from 'expo-constants'
import {
  RemoteClient, pairWithHost,
  type ClientPlatform, type ConnectionStatus, type ConversationView, type FeedView, type PairedHost,
} from '@shared/remote/client/remoteClient.ts'
import type { DeviceGrantsView, PairingLink } from '@shared/remote/protocol.ts'
import { parseAgentRoutes, type AgentRouteView } from '@shared/remote/routes.ts'
import { EMPTY_PREFERENCES, readPreferences, type AgentPreferences, type PreferencesPatch } from '@shared/remote/preferences.ts'
import { createPlatform } from './platform'

const PAIRED_ITEM = 'ambio.paired-host'
const keychain: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }

interface Paired extends PairedHost { grants: DeviceGrantsView }

interface Connection {
  /** Still reading the Keychain. */
  loading: boolean
  paired?: Paired
  status: ConnectionStatus
  client?: RemoteClient
  /** The agents this phone may start, with their models and the levels within its limit, as the computer last said. */
  agents: AgentRouteView[]
  /** Why the phone cannot offer agents, when the computer's answer could not be used. */
  agentsProblem?: string
  /** The person's agent choices, kept by the computer and shared with the desktop. */
  preferences: AgentPreferences
  /** Remembers a choice on the computer; the desktop shows it too. */
  savePreferences(patch: PreferencesPatch): Promise<void>
  /** Reads the choices again: the desktop may have changed them. */
  refreshPreferences(): void
  pair(link: PairingLink): Promise<void>
  forget(): Promise<void>
}

const ConnectionContext = createContext<Connection | undefined>(undefined)

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [platform, setPlatform] = useState<ClientPlatform>()
  const [paired, setPaired] = useState<Paired>()
  const [loading, setLoading] = useState(true)
  const [client, setClient] = useState<RemoteClient>()
  const [status, setStatus] = useState<ConnectionStatus>({ kind: 'offline' })
  const [agents, setAgents] = useState<AgentRouteView[]>([])
  const [agentsProblem, setAgentsProblem] = useState<string>()
  const [preferences, setPreferences] = useState<AgentPreferences>(EMPTY_PREFERENCES)
  const [preferencesRound, setPreferencesRound] = useState(0)

  useEffect(() => {
    void (async () => {
      const next = await createPlatform()
      setPlatform(next)
      const stored = await SecureStore.getItemAsync(PAIRED_ITEM, keychain)
      if (stored) { try { setPaired(JSON.parse(stored) as Paired) } catch { /* pair again */ } }
      setLoading(false)
    })()
  }, [])

  useEffect(() => {
    if (!platform || !paired) return
    const next = new RemoteClient(platform, paired)
    const off = next.onStatus(current => {
      setStatus(current)
      if (current.kind === 'online') setPaired(previous => previous ? { ...previous, grants: current.grants } : previous)
    })
    next.connect()
    setClient(next)
    // Back in the foreground: check the connection now rather than at the next heartbeat.
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') next.probe() })
    return () => { foreground.remove(); off(); next.close(); setClient(undefined) }
  }, [platform, paired?.deviceId, paired?.host.id])

  // Asked again on every connection: the computer's agents, models and this phone's limit can change while away.
  const online = status.kind === 'online'
  const ceiling = status.kind === 'online' ? status.grants.ceiling : undefined
  useEffect(() => {
    if (!client || !online) return
    let current = true
    client.request('routes.list', {}).then(result => {
      if (!current) return
      const parsed = parseAgentRoutes(result)
      setAgents(parsed ?? [])
      setAgentsProblem(parsed ? undefined : 'Your computer runs an older Ambio. Update it, or restart it, to start conversations from this phone.')
    }, () => { /* kept from the last answer */ })
    return () => { current = false }
  }, [client, online, ceiling])

  useEffect(() => {
    if (!client || !online) return
    let current = true
    // An older computer has no preferences.get; the phone then remembers nothing between conversations.
    client.request('preferences.get', {}).then(result => { if (current) setPreferences(readPreferences(result)) }, () => {})
    return () => { current = false }
  }, [client, online, preferencesRound])
  const refreshPreferences = useCallback(() => setPreferencesRound(round => round + 1), [])

  const savePreferences = useCallback(async (patch: PreferencesPatch) => {
    if (!client) throw new Error('Not connected to your computer.')
    setPreferences(previous => ({
      ...previous,
      access: { ...previous.access, ...Object.fromEntries(Object.entries(patch.access ?? {}).filter(([, value]) => value)) } as AgentPreferences['access'],
      models: { ...previous.models, ...Object.fromEntries(Object.entries(patch.models ?? {}).filter(([, value]) => value)) } as AgentPreferences['models'],
      thinking: { ...previous.thinking, ...Object.fromEntries(Object.entries(patch.thinking ?? {}).filter(([, value]) => value)) } as AgentPreferences['thinking'],
      ...(patch.lastClient ? { lastClient: patch.lastClient } : {}),
    }))
    const saved = await client.request('preferences.set', { patch })
    setPreferences(readPreferences(saved))
  }, [client])

  const pair = useCallback(async (link: PairingLink) => {
    if (!platform) throw new Error('The app is still starting.')
    const name = Constants.deviceName ?? 'iPhone'
    const result = await pairWithHost(platform, link, name)
    await SecureStore.setItemAsync(PAIRED_ITEM, JSON.stringify(result), keychain)
    setPaired(result)
  }, [platform])

  const forget = useCallback(async () => {
    await SecureStore.deleteItemAsync(PAIRED_ITEM, keychain)
    setPaired(undefined)
    setAgents([])
    setAgentsProblem(undefined)
    setPreferences(EMPTY_PREFERENCES)
    setStatus({ kind: 'offline' })
  }, [])

  const value = useMemo(() => ({ loading, paired, status, client, agents, agentsProblem, preferences, savePreferences, refreshPreferences, pair, forget }),
    [loading, paired, status, client, agents, agentsProblem, preferences, savePreferences, refreshPreferences, pair, forget])
  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>
}

export function useConnection(): Connection {
  const value = useContext(ConnectionContext)
  if (!value) throw new Error('useConnection outside ConnectionProvider')
  return value
}

export function useFeed(): FeedView {
  const { client } = useConnection()
  const [view, setView] = useState<FeedView>({ conversations: [], stale: true })
  useEffect(() => client?.followFeed(setView), [client])
  return view
}

export function useConversation(workspaceId: string, conversationId: string): ConversationView {
  const { client } = useConnection()
  const [view, setView] = useState<ConversationView>({ stale: true })
  // A new conversation has no id until its first message: nothing to follow yet.
  useEffect(() => (conversationId ? client?.followConversation(workspaceId, conversationId, setView) : undefined), [client, workspaceId, conversationId])
  return view
}

/** A request whose result or error the screen shows. A new request id each time: the user asked again. */
export function useRequest() {
  const { client } = useConnection()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = useCallback(async <T,>(op: string, args: unknown): Promise<T | undefined> => {
    if (!client) { setError('Not connected to your computer.'); return undefined }
    setBusy(true)
    setError('')
    try {
      return await client.request(op, args) as T
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      return undefined
    } finally {
      setBusy(false)
    }
  }, [client])
  return { run, busy, error, clearError: () => setError('') }
}

/**
 * A read from the computer that a screen shows: asked when the phone is
 * online, again when `key` changes or on `reload`. The last answer stays on
 * screen while a new one is on its way.
 */
export function useRead<T>(op: string, args: unknown, key: string, enabled = true) {
  const { client, status } = useConnection()
  const online = status.kind === 'online'
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [round, setRound] = useState(0)
  useEffect(() => {
    if (!client || !online || !enabled) return
    let current = true
    setLoading(true)
    client.request<T>(op, args).then(
      result => { if (current) { setData(result); setError('') } },
      failure => { if (current) setError(failure instanceof Error ? failure.message : String(failure)) },
    ).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
    // args is described by key.
  }, [client, online, enabled, op, key, round])
  const reload = useCallback(() => setRound(value => value + 1), [])
  return { data, error, loading, reload }
}
