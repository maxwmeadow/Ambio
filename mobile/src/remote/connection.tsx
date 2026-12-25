/**
 * The phone's connections to its paired computers, shared by every screen.
 * It stays connected to every paired computer at once (one inbox, plan §5.2):
 * what each pairing returned (the pinned host, this device's id, the routes),
 * when it was last connected, and which was used last are kept in the
 * Keychain. Each RemoteClient reconnects by itself and resubscribes from its
 * cursors (src/shared/remote/client/remoteClient.ts).
 *
 * A screen about one computer's things sits in a `ComputerScope`; there
 * `useConnection` and the hooks below speak to that computer. Elsewhere they
 * speak to the computer used last.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AppState } from 'react-native'
import * as Network from 'expo-network'
import * as SecureStore from 'expo-secure-store'
import Constants from 'expo-constants'
import {
  RemoteClient, pairWithHost,
  type ClientPlatform, type ConnectionStatus, type ConversationView, type FeedView, type PairedHost,
} from '@shared/remote/client/remoteClient.ts'
import { ReachTracker, TRYING, type Reach } from '@shared/remote/client/reach.ts'
import type { DeviceGrantsView, PairingLink } from '@shared/remote/protocol.ts'
import { parseAgentRoutes, type AgentRouteView } from '@shared/remote/routes.ts'
import { EMPTY_PREFERENCES, readPreferences, type AgentPreferences, type PreferencesPatch } from '@shared/remote/preferences.ts'
import { createPlatform } from './platform'
import { tellRelayProblem } from './relayNotice'
import { useAmbioAccount } from './ambioAccount'
import { dropKept, flushKept, keepConversation, keepFeed, keptConversation, keptFeed, loadKeptFeeds } from './cache'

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

/** What one computer said, as the phone last heard it. */
interface HostState {
  status: ConnectionStatus
  /** The same through its retries: what a screen says about the computer. */
  reach: Reach
  /** The agents this phone may start there, with their models and the levels within its limit. */
  agents: AgentRouteView[]
  routesLoaded?: boolean
  /** Why the phone cannot offer agents, when the computer's answer could not be used. */
  agentsProblem?: string
  /** The person's agent choices, kept by that computer and shared with its desktop. */
  preferences: AgentPreferences
}
const EMPTY_HOST: HostState = { status: { kind: 'offline' }, reach: TRYING, agents: [], preferences: EMPTY_PREFERENCES }

interface Hub {
  /** Still reading the Keychain. */
  loading: boolean
  computers: Paired[]
  /** The computer used last: where a new conversation starts unless another is chosen. */
  active?: string
  states: Record<string, HostState>
  clients: Record<string, RemoteClient>
  setActive(hostId: string): void
  pair(link: PairingLink): Promise<void>
  forget(hostId: string): void
  savePreferences(hostId: string, patch: PreferencesPatch): Promise<void>
  refreshPreferences(hostId: string): void
}

interface Connection {
  loading: boolean
  /** The computer this connection speaks to. */
  paired?: Paired
  /** Every computer this phone is paired with. */
  computers: Paired[]
  /** Makes another computer the one used last. */
  switchTo(hostId: string): void
  status: ConnectionStatus
  /** Whether it can be reached, steady through retries: what a screen says. */
  reach: Reach
  client?: RemoteClient
  agents: AgentRouteView[]
  routesLoaded?: boolean
  agentsProblem?: string
  preferences: AgentPreferences
  /** Remembers a choice on the computer; its desktop shows it too. */
  savePreferences(patch: PreferencesPatch): Promise<void>
  /** Refresh available agents, teams and remembered model choices together. */
  refreshPreferences(): void
  /** Pairs with a computer, which becomes the one used last; pairing again with one already paired replaces it. */
  pair(link: PairingLink): Promise<void>
  /** Forgets this computer. */
  forget(): Promise<void>
}

const HubContext = createContext<Hub | undefined>(undefined)
const ScopeContext = createContext<string | undefined>(undefined)

/** Screens inside speak to this computer (by its host id); unset or unknown: the one used last. */
export function ComputerScope({ hostId, children }: { hostId?: string; children: ReactNode }) {
  return <ScopeContext.Provider value={hostId || undefined}>{children}</ScopeContext.Provider>
}

/**
 * One paired computer's connection: made when it is paired, closed when it is
 * forgotten. What it hears goes to the hub.
 */
function HostLink({ platform, paired, round, report, touch, opened }: {
  platform: ClientPlatform
  paired: Paired
  round: number
  report: (hostId: string, change: (state: HostState) => HostState) => void
  touch: (hostId: string, patch: Partial<Paired>) => void
  opened: (hostId: string, client: RemoteClient | undefined) => void
}) {
  const hostId = paired.host.id
  const [client, setClient] = useState<RemoteClient>()
  const [online, setOnline] = useState(false)
  const { status: account } = useAmbioAccount()
  // Ambio Pro bought, or the new month: sending was paused on this connection, so connect again.
  // A fresh token: a relay refused before it arrived is tried again.
  const relayAllowed = account?.relay.allowed
  const entitlement = account?.entitlement
  useEffect(() => { if (relayAllowed) client?.renew() }, [client, relayAllowed, entitlement])
  const [ceiling, setCeiling] = useState<string>()

  useEffect(() => {
    const next = new RemoteClient(platform, paired)
    let wasOnline = false
    const tracker = new ReachTracker(reach => report(hostId, state => ({ ...state, reach })))
    // The computer's Noise key (for a phone paired before end-to-end sessions) and its current routes, the relay's included.
    const offKey = next.onLearned(update => touch(hostId, update))
    const off = next.onStatus(current => {
      report(hostId, state => ({ ...state, status: current }))
      tracker.status(current)
      tellRelayProblem(current)
      setOnline(current.kind === 'online')
      // Last seen: when it connected, and when it stopped being connected.
      if (current.kind === 'online') { wasOnline = true; setCeiling(current.grants.ceiling); touch(hostId, { grants: current.grants, lastSeen: Date.now() }) }
      else if (wasOnline) { wasOnline = false; touch(hostId, { lastSeen: Date.now() }) }
    })
    next.connect()
    setClient(next)
    opened(hostId, next)
    // A Wi-Fi to cellular switch can leave an apparently open socket with
    // no close event. Only check quiet connections while the app is active.
    let heartbeat: ReturnType<typeof setInterval> | undefined
    const watch = (active: boolean) => {
      clearInterval(heartbeat)
      if (active) heartbeat = setInterval(() => next.checkIdle(), 10_000)
    }
    watch(AppState.currentState === 'active')
    const foreground = AppState.addEventListener('change', state => {
      watch(state === 'active')
      if (state === 'active') {
        // One that had stopped answering is tried again now, and says so.
        if (next.connection.kind !== 'online') tracker.retry()
        next.resumed()
      }
      else if (state === 'background') flushKept(hostId)
    })
    let network: string | undefined
    void Network.getNetworkStateAsync().then(state => { network ??= state.type }, () => {})
    const switched = Network.addNetworkStateListener(({ type, isConnected }) => {
      // Without a network there is nothing to try; the next one is told as a change.
      if (!isConnected) { network = 'none'; return }
      const changed = network !== undefined && network !== type
      network = type
      if (changed && AppState.currentState === 'active') next.networkChanged()
    })
    return () => {
      clearInterval(heartbeat)
      switched.remove(); foreground.remove(); tracker.close(); off(); offKey(); next.close()
      setClient(undefined); opened(hostId, undefined)
      if (wasOnline) touch(hostId, { lastSeen: Date.now() })
      report(hostId, () => EMPTY_HOST)
    }
    // A new pairing with the same computer is a new device id.
  }, [platform, hostId, paired.deviceId])

  // Recheck routes when a conversation or the picker opens, including while connected.
  useEffect(() => {
    if (!client || !online) return
    let current = true
    client.request('routes.list', {}).then(result => {
      if (!current) return
      const parsed = parseAgentRoutes(result)
      report(hostId, state => ({
        ...state, agents: parsed ?? [], routesLoaded: true,
        agentsProblem: parsed ? undefined : 'This computer runs an older Ambio. Update it, or restart it, to start conversations from this phone.',
      }))
    }, () => {
      if (current) report(hostId, state => state.agents.length ? state : {
        ...state, routesLoaded: true, agentsProblem: 'Couldn’t load agents. Reopen the conversation to retry.',
      })
    })
    return () => { current = false }
  }, [client, online, ceiling, round, hostId, report])

  useEffect(() => {
    if (!client || !online) return
    let current = true
    // An older computer has no preferences.get; the phone then remembers nothing between conversations.
    client.request('preferences.get', {}).then(result => { if (current) report(hostId, state => ({ ...state, preferences: readPreferences(result) })) }, () => {})
    return () => { current = false }
  }, [client, online, round, hostId, report])

  return null
}

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [platform, setPlatform] = useState<ClientPlatform>()
  const [loading, setLoading] = useState(true)
  const [computers, setComputers] = useState<Computers>({ hosts: [] })
  const [states, setStates] = useState<Record<string, HostState>>({})
  const [clients, setClients] = useState<Record<string, RemoteClient>>({})
  const [rounds, setRounds] = useState<Record<string, number>>({})

  useEffect(() => {
    void (async () => {
      setPlatform(await createPlatform())
      const kept = await readComputers()
      await loadKeptFeeds(kept.hosts.map(item => item.host.id))
      setComputers(kept)
      setLoading(false)
    })()
  }, [])

  // Every change is kept, so the next start knows the same computers.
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
  const report = useCallback((hostId: string, change: (state: HostState) => HostState) => {
    setStates(current => ({ ...current, [hostId]: change(current[hostId] ?? EMPTY_HOST) }))
  }, [])
  const opened = useCallback((hostId: string, client: RemoteClient | undefined) => {
    setClients(current => {
      const next = { ...current }
      if (client) next[hostId] = client
      else delete next[hostId]
      return next
    })
  }, [])

  const pair = useCallback(async (link: PairingLink) => {
    if (!platform) throw new Error('The app is still starting.')
    const name = Constants.deviceName ?? 'iPhone'
    const result: Paired = { ...await pairWithHost(platform, link, name), lastSeen: Date.now() }
    update(current => ({ active: result.host.id, hosts: [...current.hosts.filter(item => item.host.id !== result.host.id), result] }))
  }, [platform, update])

  const forget = useCallback((hostId: string) => update(current => {
    dropKept(hostId)
    const hosts = current.hosts.filter(item => item.host.id !== hostId)
    return { active: current.active === hostId ? hosts[0]?.host.id : current.active, hosts }
  }), [update])

  const setActive = useCallback((hostId: string) => update(current => (current.active === hostId ? current : { ...current, active: hostId })), [update])

  const savePreferences = useCallback(async (hostId: string, patch: PreferencesPatch) => {
    const client = clients[hostId]
    if (!client) throw new Error('Not connected to this computer.')
    report(hostId, state => {
      const previous = state.preferences
      return {
        ...state, preferences: {
          ...previous,
          access: { ...previous.access, ...Object.fromEntries(Object.entries(patch.access ?? {}).filter(([, value]) => value)) } as AgentPreferences['access'],
          models: { ...previous.models, ...Object.fromEntries(Object.entries(patch.models ?? {}).filter(([, value]) => value)) } as AgentPreferences['models'],
          thinking: { ...previous.thinking, ...Object.fromEntries(Object.entries(patch.thinking ?? {}).filter(([, value]) => value)) } as AgentPreferences['thinking'],
          ...(patch.lastClient ? { lastClient: patch.lastClient } : {}),
        },
      }
    })
    const saved = await client.request('preferences.set', { patch })
    report(hostId, state => ({ ...state, preferences: readPreferences(saved) }))
  }, [clients, report])

  const refreshPreferences = useCallback((hostId: string) => setRounds(current => ({ ...current, [hostId]: (current[hostId] ?? 0) + 1 })), [])

  const active = computers.hosts.some(item => item.host.id === computers.active) ? computers.active : computers.hosts[0]?.host.id
  const hub = useMemo<Hub>(() => ({
    loading, computers: computers.hosts, active, states, clients, setActive, pair, forget, savePreferences, refreshPreferences,
  }), [loading, computers.hosts, active, states, clients, setActive, pair, forget, savePreferences, refreshPreferences])

  return (
    <HubContext.Provider value={hub}>
      {platform && computers.hosts.map(paired => (
        <HostLink key={`${paired.host.id}:${paired.deviceId}`} platform={platform} paired={paired} round={rounds[paired.host.id] ?? 0}
          report={report} touch={touch} opened={opened} />
      ))}
      {children}
    </HubContext.Provider>
  )
}

function useHub(): Hub {
  const value = useContext(HubContext)
  if (!value) throw new Error('useConnection outside ConnectionProvider')
  return value
}

/** Every paired computer, with what each said last and its connection. */
export function useComputers() {
  const hub = useHub()
  const computers = useMemo(() => hub.computers.map(paired => ({ paired, state: hub.states[paired.host.id] ?? EMPTY_HOST, client: hub.clients[paired.host.id] })), [hub.computers, hub.states, hub.clients])
  return { loading: hub.loading, computers, active: hub.active, setActive: hub.setActive }
}

/** The connection to the computer in scope, else the one used last. */
export function useConnection(): Connection {
  const hub = useHub()
  const scope = useContext(ScopeContext)
  const hostId = scope && hub.computers.some(item => item.host.id === scope) ? scope : hub.active
  const paired = hub.computers.find(item => item.host.id === hostId)
  const state = (hostId && hub.states[hostId]) || EMPTY_HOST
  const client = hostId ? hub.clients[hostId] : undefined
  const savePreferences = useCallback((patch: PreferencesPatch) => (hostId ? hub.savePreferences(hostId, patch) : Promise.reject(new Error('Not connected to your computer.'))), [hub, hostId])
  const refreshPreferences = useCallback(() => { if (hostId) hub.refreshPreferences(hostId) }, [hub.refreshPreferences, hostId])
  const forget = useCallback(async () => {
    if (!hostId) return
    // It keeps notifying a phone until told not to; one that cannot be told is not waited for.
    if (client?.connection.kind === 'online') {
      await Promise.race([client.request('alerts.register', { stop: true }).catch(() => {}), new Promise(resolve => setTimeout(resolve, 1500))])
    }
    hub.forget(hostId)
  }, [hub, hostId, client])
  return useMemo(() => ({
    loading: hub.loading, paired, computers: hub.computers, switchTo: hub.setActive,
    status: state.status, reach: state.reach, client, agents: state.agents, routesLoaded: state.routesLoaded, ...(state.agentsProblem ? { agentsProblem: state.agentsProblem } : {}), preferences: state.preferences,
    savePreferences, refreshPreferences, pair: hub.pair, forget,
  }), [hub.loading, paired, hub.computers, hub.setActive, state, client, savePreferences, refreshPreferences, hub.pair, forget])
}

/** The host id of the computer in scope, to carry into a screen it opens. */
export function useHostParam(): { host: string } | Record<string, never> {
  const { paired } = useConnection()
  return paired ? { host: paired.host.id } : {}
}

/** Every computer's conversation feed, each with its host id. */
export function useFeeds(): Array<{ hostId: string; view: FeedView }> {
  const hub = useHub()
  const [views, setViews] = useState<Record<string, FeedView>>({})
  useEffect(() => {
    const offs = Object.entries(hub.clients).map(([hostId, client]) => client.followFeed(view => {
      setViews(current => ({ ...current, [hostId]: view }))
      if (!view.stale) keepFeed(hostId, view.conversations)
    }, keptFeed(hostId)))
    return () => { for (const off of offs) off() }
  }, [hub.clients])
  return hub.computers.map(paired => ({ hostId: paired.host.id, view: views[paired.host.id] ?? { conversations: keptFeed(paired.host.id) ?? [], stale: true } }))
}

/** A conversation as the computer sends it, opening on what this phone kept of it until then. */
export function useConversation(workspaceId: string, conversationId: string): ConversationView {
  const { client, paired } = useConnection()
  const hostId = paired?.host.id
  const [entry, setEntry] = useState<{ hostId: string; conversationId: string; workspaceId: string; view: ConversationView }>()
  useEffect(() => {
    // A new conversation has no id until its first message: nothing to follow yet.
    if (!conversationId || !client || !hostId) return
    let current = true
    let off: (() => void) | undefined
    let paint: number | undefined
    let latest: ConversationView
    const publish = () => {
      paint = undefined
      if (current) setEntry({ hostId, workspaceId, conversationId, view: latest })
    }
    void keptConversation(hostId, workspaceId, conversationId).then(kept => {
      if (!current) return
      off = client.followConversation(workspaceId, conversationId, next => {
        latest = next
        if (next.state && !next.stale) keepConversation(hostId, conversationId, next.state)
        // Fold every update, but render at most once per frame while work
        // streams. Staleness and attention must still be visible immediately.
        if (!next.stale && !next.listed && next.state?.summary.status === 'running' && !next.state.attention.length) {
          if (paint === undefined) paint = requestAnimationFrame(publish)
        } else {
          if (paint !== undefined) cancelAnimationFrame(paint)
          publish()
        }
      }, kept)
    })
    return () => {
      current = false
      if (paint !== undefined) cancelAnimationFrame(paint)
      off?.()
    }
  }, [client, hostId, workspaceId, conversationId])
  return entry && entry.hostId === hostId && entry.workspaceId === workspaceId && entry.conversationId === conversationId
    ? entry.view : { stale: true }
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
