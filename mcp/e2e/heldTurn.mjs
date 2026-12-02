import { directTurnPrompt, turnAnswer } from '../../electron/directTurn.ts'

/**
 * What electron/main.ts does for a turn it runs (holdTurn, DECISIONS
 * 2026-11-16), for live tests that drive a real agent through the runner:
 * take the request, give it to the agent in its prompt, and record what it
 * last wrote as the answer, or let the request go when there is none.
 */
export async function heldTurn(fetch, apiBase, workspaceId, messageId, hostId, place) {
  const post = async (path, body) => {
    const response = await fetch(`${apiBase}/api/canvas/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json().catch(() => null) }
  }
  const claimed = await post('claim', { workspaceId, connectionId: `ambio-run:${hostId}:${messageId}`, agent: hostId, messageId })
  const item = claimed.body?.messages?.[0]
  if (claimed.status !== 200 || item?.id !== messageId) throw new Error(`Could not hold ${messageId}: ${JSON.stringify(claimed.body)}`)
  const leaseToken = item.leaseToken
  let context = ''
  for (let offset = 0; offset >= 0;) {
    const page = await post('context', { workspaceId, msgId: messageId, leaseToken, offset })
    if (page.status !== 200) break
    context += page.body.text
    offset = page.body.nextOffset
  }
  const request = {
    note: item.note, mode: item.mode, selection: item.selection, sheetId: item.sheetId, sentSheetName: item.sentSheetName, context,
    conversation: item.conversation, conversationOmitted: item.conversationOmitted,
    ...(item.review?.decision === 'reopened' ? { review: item.review, priorReply: item.priorReplies?.at(-1)?.body } : {}),
  }
  return {
    prompt: withConversation => directTurnPrompt(request, { ...place, withConversation }),
    ended: async (run, events) => {
      const answer = run.state === 'completed' ? turnAnswer(events) : ''
      if (answer) await post('reply', { workspaceId, msgId: messageId, leaseToken, body: answer.slice(0, 64000) })
      else await post('release', { workspaceId, msgId: messageId, leaseToken })
    },
  }
}
