import type { MouseEvent } from 'react'
import type { AgentFileMark } from '../agentFileMarks'
import { openAgentFileStep } from '../../store/conversationPreferences'

/** A confirmed change uses its existing change label as the link. */
export function agentChangeStep(mark: AgentFileMark | undefined, effectKey: number | undefined) {
  return mark && mark.key === effectKey && mark.step.threadId ? mark.step : undefined
}

export function agentChangeLabelProps(step: ReturnType<typeof agentChangeStep>, label: string) {
  if (!step) return {}
  return {
    type: 'button' as const,
    'aria-label': `${label}, show agent step`,
    onClick: (event: MouseEvent) => { event.stopPropagation(); openAgentFileStep(step) },
  }
}
