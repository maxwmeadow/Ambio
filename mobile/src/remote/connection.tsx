/**
 * The phone's connection to the computer it is using, shared by every screen.
 * It may be paired with several computers and uses one at a time: what each
 * pairing returned (the pinned host, this device's id, the routes), when it
 * was last connected, and which is in use are kept in the Keychain. The
 * RemoteClient reconnects by itself and resubscribes from its cursors
 * (src/shared/remote/client/remoteClient.ts).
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

/** The single pairing kept before several computers: read once, then moved into the list. */
const PAIRED_ITEM = 'ambio.paired-host'
const COMPUTERS_ITEM = 'ambio.paired-computers'
const keychain: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }

export interface Paired extends PairedHost {
  grants: DeviceGrantsView
  /** When this phone was last connected to it. */
  lastSeen?: number
}

interface Computers { active?: string; hosts: Paired[] }

async function readComputers(): Promise<Computers> {
  try {
    const stored = await SecureStore.getItemAsync(COMPUTERS_ITEM, keychain)
    if (stored) {
      const parsed = JSON.parse(stored) as Computers
      if (Array.isArray(parsed.hosts)) return parsed
    }
    const single = await SecureStore.getItemAsync(PAIRED_ITEM, keychain)
    if (single) {
      const host = JSON.parse(single) as Paired
      const moved = { active: host.host.id, hosts: [host] }
      await SecureStore.setItemAsync(COMPUTERS_ITEM, JSON.stringify(moved), keychain)
      await SecureStore.deleteItemAsync(PAIRED_ITEM, keychain)
      return moved
    }
  } catch { /* pair again */ }
  return { hosts: [] }
}

interface Connection {
  /** Still reading the Keychain. */
  loading: boolean
  /** The computer in use. */
  paired?: Paired
  /** Every computer this phone is paired with, the one in use among them. */
  computers: Paired[]
  /** Uses another paired computer. */
  switchTo(hostId: string): void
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
  /** Pairs with a computer, which becomes the one in use; pairing again with one already paired replaces it. */
  pair(link: PairingLink): Promise<void>
  /** Forgets the computer in use; the phone moves to another paired one, if any. */
  forget(): Promise<void>
}

const ConnectionContext = createContext<Connection | undefined>(undefined)

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [platform, setPlatform] = useState<ClientPlatform>()
  const [computers, setComputers] = useState<Computers>({ hosts: [] })
  const paired = computers.hosts.find(item => item.host.id === computers.active) ?? computers.hosts[0]
  // Every change is kept, so the next start uses the same computer.
  const update = useCallback((change: (current: Computers) => Computers) => {
    setComputers(current => {
      const next = change(current)
      void SecureStore.setItemAsync(COMPUTERS_ITEM, JSON.stringify(next), keychain).catch(() => {})
      return next
    })
  }, [])
  const touch = useCallback((hostId: string, patch: Partial<Paired>) => update(current => ({
    ...current, hosts: current.hosts.map(item => (item.host.id === hostId ? { ...item, ...patch } : item)),
  })), [update])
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
      setComputers(await readComputers())
      setLoading(false)
    })()
  }, [])

  useEffect(() => {
    if (!platform || !paired) return
    const hostId = paired.host.id
    const next = new RemoteClient(platform, paired)
    let wasOnline = false
    const off = next.onStatus(current => {
      setStatus(current)
      // Last seen: when it connected, and when it stopped being connected.
      if (current.kind === 'online') { wasOnline = true; touch(hostId, { grants: current.grants, lastSeen: Date.now() }) }
      else if (wasOnline) { wasOnline = false; touch(hostId, { lastSeen: Date.now() }) }
    })
    next.connect()
    setClient(next)
    // Back in the foreground: check the connection now rather than at the next heartbeat.
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') next.probe() })
    return () => {
      foreground.remove(); off(); next.close(); setClient(undefined)
      if (wasOnline) touch(hostId, { lastSeen: Date.now() })
      // What one computer said is not another's.
      setStatus({ kind: 'offline' }); setAgents([]); setAgentsProblem(undefined); setPreferences(EMPTY_PREFERENCES)
    }
  }, [platform, paired?.deviceId, paired?.host.id, touch])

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
    const result: Paired = { ...await pairWithHost(platform, link, name), lastSeen: Date.now() }
    update(current => ({ active: result.host.id, hosts: [...current.hosts.filter(item => item.host.id !== result.host.id), result] }))
  }, [platform, update])

  const forget = useCallback(async () => {
    const hostId = paired?.host.id
    update(current => {
      const hosts = current.hosts.filter(item => item.host.id !== hostId)
      return { active: hosts[0]?.host.id, hosts }
    })
  }, [paired?.host.id, update])

  const switchTo = useCallback((hostId: string) => update(current => ({ ...current, active: hostId })), [update])

  const value = useMemo(() => ({ loading, paired, computers: computers.hosts, switchTo, status, client, agents, agentsProblem, preferences, savePreferences, refreshPreferences, pair, forget }),
    [loading, paired, computers.hosts, switchTo, status, client, agents, agentsProblem, preferences, savePreferences, refreshPreferences, pair, forget])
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
