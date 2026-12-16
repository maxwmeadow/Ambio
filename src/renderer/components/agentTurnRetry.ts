import type { AgentAccess, DeliveryRun } from '../../shared/agentDelivery.ts'
import { commandInput } from '../../shared/agentCommands.ts'
import type { CanvasMessage } from '../store/sheetStore.ts'
import type { DeliveryTurnDraft } from './agentMessageQueue.ts'
import { messageReferences } from './inboxModel.ts'

export type TurnRetryPlan =
  | {
      mode: 'relaunch'
      messageId: string
      hostId: string
      model?: string
      options: {
        thinking?: string
        access?: AgentAccess
        codexTransport?: DeliveryRun['codexTransport']
        codexReview?: boolean
        command?: DeliveryRun['command']
      }
    }
  | { mode: 'resend'; draft: DeliveryTurnDraft }

/**
 * Decide how to retry an unanswered turn whose run ended without a reply.
 * A launch failure never started a host process, so the existing work order
 * can be retried in place; any other finished run keeps its receipt and
 * resends as a new turn in the same conversation.
 */
export function buildTurnRetryPlan({ message, run, access, id }: {
  message: Pick<CanvasMessage, 'id' | 'threadId' | 'note' | 'plan' | 'selection' | 'sheetId' | 'codeChecks'>
  run: Pick<DeliveryRun, 'state' | 'hostId' | 'model' | 'thinking' | 'codexTransport' | 'command'>
  access?: AgentAccess
  id: string
}): TurnRetryPlan {
  const legacyReview = run.command?.name === 'review' && !commandInput(message.note) && run.hostId === 'codex'
  const commandFields = legacyReview ? { codexReview: true } : run.command ? { command: run.command } : {}
  const sharedOptions = {
    ...(run.thinking ? { thinking: run.thinking } : {}),
    ...(access ? { access } : {}),
    ...(run.codexTransport ? { codexTransport: run.codexTransport } : {}),
    ...commandFields,
  }
  if (run.state === 'launch-failed') {
    return {
      mode: 'relaunch',
      messageId: message.id,
      hostId: run.hostId,
      ...(run.model ? { model: run.model } : {}),
      options: sharedOptions,
    }
  }
  const codeFitFileIds = [...new Set((message.codeChecks ?? []).map(check => check.sent.fileId).filter(Boolean))]
  return {
    mode: 'resend',
    draft: {
      id,
      note: message.note,
      plan: !!message.plan,
      selection: messageReferences(message.selection),
      sheetId: message.sheetId,
      hostId: run.hostId,
      ...(codeFitFileIds.length ? { codeFitFileIds } : {}),
      threadId: message.threadId || message.id,
      ...(run.model ? { model: run.model } : {}),
      where: 'here',
      ...sharedOptions,
    },
  }
}
