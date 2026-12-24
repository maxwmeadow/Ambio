import { create } from 'zustand'
import type { DeliveryEvent, DeliveryHost } from '../../shared/agentDelivery'
import { chatMessageAnswer, type ChatProvider } from '../../shared/agentChat'
import { rememberedAccess } from '../components/AgentAccess'
import { connectionCheckPrompt } from '../components/agentConnectionsModel'
import { useSheetStore } from './sheetStore'

/**
 * "Try it": one short message sent the way every message is sent, so an
 * answer proves the agent starts, is signed in and reaches this project's map.
 * Kept here so closing the window that asked does not lose the answer.
 */
export interface AgentTest { state: 'sending' | 'answered' | 'failed'; reply?: string; usedMap?: boolean; error?: string }

export const CHAT_TEST = 'ambio-chat'
export const testKey = (workspaceId: string | undefined, agent: string) => `${workspaceId ?? ''}\0${agent}`
export const useAgentTests = create<{ tests: Record<string, AgentTest> }>(() => ({ tests: {} }))

const TEST_TIMEOUT = 180_000
const POLL_MS = 800
const pause = () => new Promise(resolve => setTimeout(resolve, POLL_MS))
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

interface Project { id: string; name: string; rootPath: string }

/** What a finished run answered, and whether it read the map to do it. */
export function testAnswer(events: readonly Pick<DeliveryEvent, 'kind' | 'text' | 'live'>[]): Pick<AgentTest, 'reply' | 'usedMap'> {
  return {
    reply: events.findLast(event => event.kind === 'text' && !event.live && event.text.trim())?.text.trim(),
    usedMap: events.some(event => event.kind === 'tool' && /get_architecture/i.test(event.text)),
  }
}

async function testRun(project: Project, host: DeliveryHost): Promise<AgentTest> {
  const messageId = crypto.randomUUID()
  // The person's own level, else the one that asks: reading the map needs neither.
  const saved = rememberedAccess(host.id)
  const access = saved && host.access?.includes(saved) ? saved : host.access?.[0]
  await useSheetStore.getState().sendToAgent(project.id, connectionCheckPrompt(project), [], null, messageId, [], { threadId: messageId })
  const { run, detail } = await window.ambio.deliverWorkOrder({ workspaceId: project.id, messageId, hostId: host.id, ...(access ? { access } : {}) })
  if (!run) return { state: 'failed', error: detail }
  const deadline = Date.now() + TEST_TIMEOUT
  let latest = run
  while (['starting', 'running', 'stopping'].includes(latest.state)) {
    if (Date.now() > deadline) {
      await window.ambio.stopDeliveryRun(project.id, latest.key).catch(() => {})
      return { state: 'failed', error: 'It did not answer within three minutes.' }
    }
    await pause()
    latest = (await window.ambio.listDeliveryRuns(project.id)).find(item => item.key === run.key) ?? latest
  }
  const events = await window.ambio.listDeliveryEvents(project.id, run.key, 0)
  const answer = testAnswer(events)
  if (latest.state !== 'completed') return { state: 'failed', error: latest.failure?.message ?? events.findLast(event => event.kind === 'error')?.text ?? latest.detail }
  return answer.reply ? { state: 'answered', ...answer } : { state: 'failed', error: 'It finished without an answer.' }
}

async function testChat(project: Project, provider: ChatProvider): Promise<AgentTest> {
  const conversation = await window.ambio.createChat(project.id, provider.id)
  await window.ambio.sendChat({ conversationId: conversation.id, text: connectionCheckPrompt(project) })
  const deadline = Date.now() + TEST_TIMEOUT
  for (;;) {
    await pause()
    const snapshot = await window.ambio.chatSnapshot(conversation.id)
    const { state, error } = snapshot.conversation
    if (state === 'working' && Date.now() < deadline) continue
    if (state !== 'idle') {
      if (state === 'working' || state === 'waiting') await window.ambio.stopChat(conversation.id).catch(() => {})
      return { state: 'failed', error: error ?? (state === 'working' ? 'It did not answer within three minutes.' : 'It stopped before it answered.') }
    }
    const reply = chatMessageAnswer(snapshot.messages.findLast(message => message.role === 'assistant'))
    const usedMap = snapshot.messages.some(message => message.parts.some(part => part.kind === 'tool' && /get_architecture/i.test(`${part.tool ?? ''} ${part.text}`)))
    return reply ? { state: 'answered', reply, usedMap } : { state: 'failed', error: error ?? 'It finished without an answer.' }
  }
}

export async function startAgentTest(project: Project, agent: { host: DeliveryHost } | { provider: ChatProvider }): Promise<void> {
  const key = testKey(project.id, 'host' in agent ? agent.host.id : CHAT_TEST)
  if (useAgentTests.getState().tests[key]?.state === 'sending') return
  const set = (test: AgentTest) => useAgentTests.setState(state => ({ tests: { ...state.tests, [key]: test } }))
  set({ state: 'sending' })
  try { set(await ('host' in agent ? testRun(project, agent.host) : testChat(project, agent.provider))) }
  catch (error) { set({ state: 'failed', error: reason(error) }) }
}

/** A repair or a new sign-in makes an old failure meaningless. */
export function forgetAgentTest(workspaceId: string | undefined, agent: string): void {
  useAgentTests.setState(state => { const { [testKey(workspaceId, agent)]: _gone, ...tests } = state.tests; return { tests } })
}
