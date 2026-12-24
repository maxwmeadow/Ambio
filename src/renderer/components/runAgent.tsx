import { useState, type ReactNode } from 'react'
import { RUN_NEEDS_INSTALL, agentName } from '../../shared/agentDelivery'
import type { AgentStatus } from '../store/agentStatus'
import { forgetAgentTest, startAgentTest, testKey, useAgentTests } from '../store/agentTests'
import { runIntegrationHost } from './agentConnectionsModel'
import { Spinner } from './AgentCards'
import { useAgentSignInFlow } from './AgentSignIn'
import { signInControls } from './agentSignInModel'

export interface AgentProject { id: string; name: string; rootPath: string }

/** One agent Ambio runs, with everything a person can do about it: the same in Settings and in setup. */
export function useRunAgent({ status, id, project }: { status: AgentStatus; id: string; project?: AgentProject }) {
  const name = agentName(id)
  const host = status.targets?.find(target => target.id === id)
  const integration = runIntegrationHost(id, status.hosts ?? [])
  const needs = RUN_NEEDS_INSTALL[id]
  const readiness = status.readiness(id)
  const flow = useAgentSignInFlow(host?.available ? host.signIn : undefined)
  const test = useAgentTests(state => state.tests[testKey(project?.id, id)])
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState<{ ok: boolean; text: string }>()

  const act = async (key: string, work: () => Promise<{ ok: boolean; detail: string }>, done = '') => {
    setBusy(key); setNote(undefined)
    try {
      const result = await work()
      if (result.detail !== 'Cancelled.') setNote(result.ok ? done ? { ok: true, text: done } : undefined : { ok: false, text: result.detail })
      if (result.ok) forgetAgentTest(project?.id, id)
    } catch (error) { setNote({ ok: false, text: error instanceof Error ? error.message : String(error) }) }
    finally { setBusy(''); void status.refresh() }
  }
  const addAmbio = () => integration && act('install', () => window.ambio.installAgent(integration.id, project?.rootPath), 'Added. New sessions you start will have it.')
  const removeAmbio = () => integration && act('remove', () => window.ambio.uninstallAgent(integration.id, project?.rootPath))
  const locate = () => act('locate', async () => { const result = await window.ambio.locateAgentExecutable(id); void status.checkAgain(); return result })
  const automatic = () => act('locate', async () => { const result = await window.ambio.clearAgentExecutableOverride(id); void status.checkAgain(); return result })
  const sendTest = () => { if (project && host) void startAgentTest(project, { host }).finally(() => { void status.refresh() }) }

  const checkAgain = <button type="button" className="ambio-settings__button" disabled={status.checking} onClick={() => { forgetAgentTest(project?.id, id); void status.checkAgain() }}>{status.checking ? 'Checking…' : 'Check again'}</button>
  const testButton = (label: string) => <button type="button" className="ambio-settings__button ambio-settings__button--primary" disabled={!project} title={project ? undefined : 'Open a project first'} onClick={sendTest}>{label}</button>

  /** The one thing that gets it ready. */
  const fix = (): ReactNode => {
    switch (readiness.state) {
      case 'signIn': return <button type="button" className="ambio-settings__button ambio-settings__button--primary" disabled={flow.busy}
        onClick={() => { forgetAgentTest(project?.id, id); void flow.run(() => window.ambio.agentSignIn.start(flow.hostId!)) }}>{(flow.state && signInControls(flow.state).start) ?? 'Sign in'}</button>
      case 'signingIn': return <button type="button" className="ambio-settings__button" disabled={flow.busy} onClick={() => void flow.run(() => window.ambio.agentSignIn.cancel(flow.hostId!))}>Cancel</button>
      case 'needsApp': return <button type="button" className="ambio-settings__button ambio-settings__button--primary" disabled={!!busy || !integration} onClick={() => void addAmbio()}>{busy === 'install' ? 'Adding…' : `Add Ambio to ${needs?.app}`}</button>
      case 'untested': return testButton('Send a test message')
      case 'testing': return <button type="button" className="ambio-settings__button" disabled><Spinner />Testing</button>
      case 'broken': return test?.state === 'failed' && host?.available && !status.versions[id]?.startError ? testButton('Try again') : checkAgain
      case 'missing': return checkAgain
      default: return null
    }
  }
  return { id, name, host, integration, needs, readiness, flow, test, busy, note, setNote, act, addAmbio, removeAmbio, locate, automatic, sendTest, testButton, fix }
}
export type RunAgent = ReturnType<typeof useRunAgent>
