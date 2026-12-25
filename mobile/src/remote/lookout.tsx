import { requireOptionalNativeModule } from 'expo'
import { getRandomBytes, randomUUID } from 'expo-crypto'
import Constants from 'expo-constants'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, AppState } from 'react-native'
import { finishedActivity, lookoutUpdate } from '@shared/remote/lookout.ts'
import type { ConversationState } from '@shared/remote/projection.ts'
import type { RemoteClient } from '@shared/remote/client/remoteClient.ts'
import { useComputers, useConnection } from './connection'
import { useAnswers } from './inbox'
import { useAlertSettings } from './alertSettings'
import { toBase64 } from './encoding'
import { agentName } from '../ui/Artwork'
import { tap } from '../ui/feedback'
import type { MenuAction } from '../ui/NavigationBar'

interface Follow {
  id: string; host: string; workspace: string; conversation: string; turn: string
  preview: boolean; key: string; token: string; bundle: string
}

interface ActivityModule {
  addListener(event: 'changed', listener: () => void): { remove(): void }
  enabled(): boolean
  current(): Follow[]
  recent(id: string): Pick<Follow, 'host' | 'workspace' | 'conversation' | 'turn'> | null
  begin(attributes: string, update: string): Promise<void>
  sync(id: string, update: string, finish: boolean): Promise<void>
  resolve(id: string, action: string, proof: string): { request: string; question: string; choice?: string } | null
}
export const activity = requireOptionalNativeModule<ActivityModule>('AmbioActivity')
const Following = createContext<Follow[]>([])
/** Turns followed since the app started: one the person dismissed does not come back. */
const followed = new Set<string>()
/** Those chosen by hand. Work opened later does not take their place, and only they say when updates won't come. */
const chosen = new Set<string>()
const stop = (id: string) => activity?.sync(id, '', true).catch(() => {})

function Monitor({ item, client, online, preview, secure }: {
  item: Follow; client?: RemoteClient; online: boolean; preview: boolean; secure: boolean
}) {
  const warned = useRef(!chosen.has(item.turn))
  const answers = useAnswers(client)
  const latest = answers?.findLast(answer => answer.conversationId === item.conversation && answer.turnId === item.turn)
  const receipt = useRef(latest?.id)
  const sentUntil = useRef(0)
  useEffect(() => {
    if (!latest || latest.id === receipt.current) return
    receipt.current = latest.id
    const at = Date.now()
    sentUntil.current = at + 1400
    void activity?.sync(item.id, JSON.stringify({ phase: 'sent', at }), false).catch(() => {})
  }, [latest, item.id])
  useEffect(() => {
    if (!client || !online) return
    let gone = false
    function unavailable() {
      if (gone || warned.current) return
      warned.current = true
      Alert.alert('Background updates unavailable', 'The timer will keep running. Open Ambio to refresh the status until your computer and relay support Live Activities.')
    }
    if (!secure) return unavailable()
    if (!item.token) {
      const timeout = setTimeout(unavailable, 10000)
      return () => clearTimeout(timeout)
    }
    const { token, key, bundle, turn, conversation } = item
    void client.request('activity.watch', { token, key, bundle, turn, conversation, preview }).catch(unavailable)
    return () => {
      gone = true
      if (client.connection.kind === 'online') void client.request('activity.watch', { token, stop: true }).catch(() => {})
    }
  }, [client, online, item.token, item.id, preview, secure])

  useEffect(() => {
    if (!client) return
    let last = ''
    let previous = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    let gone = false
    const off = client.followConversation(item.workspace, item.conversation, ({ state, stale }) => {
      if (stale || !state || state.summary.workspaceId !== item.workspace || state.summary.id !== item.conversation) return
      const next = lookoutUpdate(state, item.turn, preview, Date.now())
      const value = JSON.stringify(next)
      if (value === last) return
      const resumed = previous === 'waiting' && next.phase !== 'waiting'
      previous = next.phase
      last = value
      clearTimeout(timer)
      const finish = finishedActivity(next.phase)
      const send = () => {
        if (!gone) void activity?.sync(item.id, value, finish).catch(() => { last = '' })
      }
      if (finish || next.phase === 'waiting') send()
      else timer = setTimeout(send, Math.max(resumed ? 500 : 350, sentUntil.current - Date.now()))
    })
    return () => { gone = true; off(); clearTimeout(timer) }
  }, [client, item.id, preview, latest?.id, online])
  return null
}

/** Remain subscribed when the user navigates away. Restore any activity iOS
 * kept across a cold launch, and follow token rotations and swipe dismissals. */
export function LookoutProvider({ children }: { children: ReactNode }) {
  const { computers, loading } = useComputers()
  const [items, setItems] = useState<Follow[]>(() => activity?.current() ?? [])
  useEffect(() => {
    if (!activity) return
    const refresh = () => setItems(activity.current())
    const sub = activity.addListener('changed', refresh)
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') refresh() })
    refresh()
    return () => { sub.remove(); foreground.remove() }
  }, [])
  useEffect(() => {
    if (!loading) for (const item of items) {
      if (!computers.some(c => c.paired.host.id === item.host && c.paired.grants.projects.some(p => p.id === item.workspace))) void stop(item.id)
    }
  }, [loading, computers, items])
  return <Following.Provider value={items}>
    {items.map(item => {
      const computer = computers.find(c => c.paired.host.id === item.host)
      return computer && <Monitor key={item.id} item={item} client={computer.client}
        secure={!!computer.paired.noiseKey}
        online={computer.state.status.kind === 'online'} preview={item.preview && computer.paired.grants.approve} />
    })}
    {children}
  </Following.Provider>
}

/** Starts following a turn, in place of whatever was followed. */
async function follow(host: string, state: ConversationState, turn: ConversationState['turns'][number], items: Follow[], preview: boolean, approve: boolean) {
  const { summary } = state
  followed.add(turn.id)
  const attributes = {
    id: randomUUID(), host, workspace: summary.workspaceId, conversation: summary.id, turn: turn.id,
    start: Math.min(turn.at, Date.now()), agent: agentName(summary.client).slice(0, 32), client: summary.client,
    title: preview ? (summary.title || 'Conversation').slice(0, 80) : undefined,
    scheme: Constants.expoConfig?.scheme, secret: toBase64(getRandomBytes(32)),
  }
  await activity!.begin(JSON.stringify(attributes), JSON.stringify(lookoutUpdate(state, turn.id, preview && approve, Date.now())))
  for (const item of items) await stop(item.id)
}

/**
 * Follows the turn under way in the conversation on screen, once, unless the
 * person turned that off. ActivityKit starts one only while the app is in
 * front, so work begun elsewhere is followed from when it is opened here.
 */
export function useAutoFollow(state?: ConversationState, stale = true) {
  const { paired, status } = useConnection()
  const items = useContext(Following)
  const settings = useAlertSettings()
  const [front, setFront] = useState(AppState.currentState === 'active')
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => setFront(next === 'active'))
    return () => sub.remove()
  }, [])
  const turn = state?.turns.at(-1)
  const running = !!state && !!turn && !turn.ended && turn.id === state.summary.activeTurnId
  const ready = running && !stale && front && !!settings?.follow && !!paired && status.kind === 'online'
  useEffect(() => {
    if (!ready || !activity || followed.has(turn!.id) || items.some(item => item.turn === turn!.id || chosen.has(item.turn))) return
    if (!activity.enabled()) return
    void follow(paired!.host.id, state!, turn!, items, settings!.previews, paired!.grants.approve).catch(() => {})
  }, [ready, turn?.id, items])
}

export function useFollowAction(state?: ConversationState, stale = true): MenuAction[] {
  const { paired, status } = useConnection()
  const items = useContext(Following)
  const summary = state?.summary
  const turn = state?.turns.at(-1)
  if (!activity || !paired || !state || !summary || !turn) return []
  const host = paired.host.id
  const current = items.find(item => item.host === host && item.conversation === summary.id)
  if (current) return [{ icon: 'live', label: 'Stop Live Activity', onPress: () => { tap(); void stop(current.id) } }]
  if (turn.ended || turn.id !== summary.activeTurnId || stale || status.kind !== 'online') return []
  const start = async (preview: boolean) => {
    tap()
    chosen.add(turn.id)
    try { await follow(host, state, turn, items, preview, paired.grants.approve) }
    catch { Alert.alert('Couldn’t start the Live Activity', 'Try again while Ambio is open.') }
  }
  return [{ icon: 'live', label: 'Follow on Lock Screen', onPress: () => {
    if (!activity.enabled()) return Alert.alert('Live Activities are off', 'Allow Live Activities for Ambio in iPhone Settings.')
    Alert.alert('Follow this turn?', (items.length ? 'This replaces your current Live Activity. ' : '') +
      'Anyone who can see your screen may see the agent, timer and status. Previews also show the title and short questions. Your relay and Apple receive timing, status and encrypted updates.', [
      { text: 'Status only', onPress: () => void start(false) },
      { text: 'Include previews', onPress: () => void start(true) },
      { text: 'Cancel', style: 'cancel' },
    ])
  } }]
}
