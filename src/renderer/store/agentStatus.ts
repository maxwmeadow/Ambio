import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentHostInfo } from '../../../electron/preload'
import type { ChatProvider } from '../../shared/agentChat'
import { CLI_CLIENTS, RUN_NEEDS_INSTALL, type AgentToolSetup, type DeliveryHost } from '../../shared/agentDelivery'
import { agentReadiness, type AgentReadiness } from '../../shared/agentReadiness'
import type { AgentSignInHost } from '../../shared/agentSignIn'
import { archdApi } from '../archdEndpoint.ts'
import { discoveryRequest } from '../components/agentDiscovery'
import type { AgentPresenceEntry } from '../components/agentConnectionsModel.ts'
import { CHAT_PROVIDERS_CHANGED } from '../components/AgentChatPanel'
import { runIntegrationHost } from '../components/agentConnectionsModel'
import { refreshAgentSignIn, useAgentSignIns } from './agentSignIns'
import { refreshAgentVersions, useAgentVersions } from './agentVersions'
import { testKey, useAgentTests } from './agentTests'

const POLL_MS = 6000

/**
 * Everything Settings and setup say about the agents on this computer, read
 * together: what is installed, who is signed in, which versions, and which
 * apps have Ambio. It stays current while its screen is open, with or without
 * a project.
 */
export function useAgentStatus({ workspaceId, projectRoot }: { workspaceId?: string; projectRoot?: string }) {
  const [hosts, setHosts] = useState<AgentHostInfo[]>()
  const [targets, setTargets] = useState<DeliveryHost[]>()
  const [providers, setProviders] = useState<ChatProvider[]>()
  const [presence, setPresence] = useState<AgentPresenceEntry[]>([])
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const generation = useRef(0)
  const versions = useAgentVersions()
  const tests = useAgentTests(state => state.tests)
  const signInHosts = useMemo(() => (targets ?? []).flatMap(target => target.available && target.signIn ? [target.signIn] : []), [targets])
  const signIns = useAgentSignIns(signInHosts)

  const refresh = useCallback(async () => {
    // An older, slower scan never replaces a newer one.
    const request = ++generation.current
    const current = () => generation.current === request
    const failed: string[] = []
    await Promise.all([
      discoveryRequest(() => window.ambio.listAgentHosts(projectRoot)).then(found => { if (current()) setHosts(found) }, () => { failed.push('apps') }),
      discoveryRequest(() => window.ambio.listDeliveryHosts()).then(found => {
        if (current()) setTargets(CLI_CLIENTS.map(client => found.find(host => host.id === client.id && host.route === 'run') ?? { ...client, route: 'run', available: false, detail: '' }))
      }, () => { failed.push('CLIs') }),
      Promise.resolve().then(() => window.ambio.chatProviders()).then(found => { if (current()) setProviders(found) }, () => {}),
      workspaceId ? fetch(`${archdApi()}/api/agent/presence?workspace=${encodeURIComponent(workspaceId)}`)
        .then(async response => response.ok ? (await response.json() as { connections?: AgentPresenceEntry[] }).connections ?? [] : [])
        .then(found => { if (current()) setPresence(found) }, () => { if (current()) setPresence([]) }) : undefined,
    ])
    if (current()) setError(failed.length ? `Could not check the installed ${failed.sort().join(' and ')}. What is shown may be out of date.` : '')
  }, [workspaceId, projectRoot])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => { void refresh() }, POLL_MS)
    const now = () => { void refresh() }
    window.addEventListener(CHAT_PROVIDERS_CHANGED, now)
    window.addEventListener('focus', now)
    const unsubscribe = window.ambio?.onAgentConfigurationChanged?.(now)
    return () => { ++generation.current; clearInterval(timer); window.removeEventListener(CHAT_PROVIDERS_CHANGED, now); window.removeEventListener('focus', now); unsubscribe?.() }
  }, [refresh])

  /** The person's "Check again": everything, past every cache. */
  const checkAgain = async () => {
    setChecking(true)
    try { await Promise.all([refresh(), refreshAgentVersions(true), ...signInHosts.map((host: AgentSignInHost) => refreshAgentSignIn(host))]) }
    finally { setChecking(false) }
  }

  const readiness = (id: string): AgentReadiness => {
    const host = targets?.find(target => target.id === id)
    const integration = runIntegrationHost(id, hosts ?? [])
    const toolSetup: AgentToolSetup | undefined = !RUN_NEEDS_INSTALL[id] || !hosts ? undefined
      : integration?.configured ? 'configured' : !integration || integration.unreadablePaths.length ? 'unavailable' : 'missing'
    return agentReadiness({ host, toolSetup, signIn: host?.signIn && signIns[host.signIn], startError: versions[id]?.startError, test: tests[testKey(workspaceId, id)] })
  }
  return { hosts, targets, providers, presence, versions, error, checking, refresh, checkAgain, readiness }
}
export type AgentStatus = ReturnType<typeof useAgentStatus>
