import type { CSSProperties, MouseEvent } from 'react'
import type { AgentFileMark } from '../agentAttentionProjection'
import { livingActivityColor } from '../livingChoreography'
import { openAgentFileStep } from '../../store/conversationPreferences'
import '../../styles/canvasAgentActivity.css'

function activityInk(operation: 'read' | 'write'): string {
  return operation === 'read' ? 'var(--run-ink)' : livingActivityColor('edit')
}

export function AgentFileActivityOutline({ mark, path, size }: { mark?: AgentFileMark; path: string; size: string }) {
  if (mark?.operation !== 'read' && mark?.operation !== 'write') return null
  return <g aria-hidden="true" data-ambio-activity-size={size} style={{ '--agent-activity-ink': activityInk(mark.operation) } as CSSProperties}>
    <path className="ambio-agent-file-outline" data-operation={mark.operation} d={path} />
    {mark.operation === 'read' && <path key={mark.key} className="ambio-agent-file-highlight" data-operation="read" d={path} pathLength={1} />}
  </g>
}

export function AgentFileActivityBadge({ mark, size, showFileName = false }: { mark?: AgentFileMark; size: string; showFileName?: boolean }) {
  if (mark?.operation !== 'read' && mark?.operation !== 'write') return null
  const label = mark.operation === 'write' ? 'Editing' : mark.step?.phase === 'running' ? 'Reading' : 'Read'
  const step = mark.step
  const target = step?.targets.length === 1 ? step.targets[0].path.split(/[\\/]/).at(-1) : undefined
  const style = { '--living-label-color': activityInk(mark.operation) } as CSSProperties
  const content = <>
    <span className="ambio-living-window-label__dot" aria-hidden="true" />
    <span className="ambio-living-window-label__verb">{label.toUpperCase()}</span>
    {showFileName && target && <span className="ambio-living-window-label__name">{target}</span>}
  </>
  const className = 'ambio-living-window-label ambio-agent-file-badge ambio-activity-tag'
  if (!step?.threadId) return <span className={className} data-ambio-activity-size={size} data-operation={mark.operation} style={style}>{content}</span>
  return <button type="button" className={`${className} ambio-agent-step-link nodrag nopan`} data-ambio-activity-size={size} data-operation={mark.operation} style={style}
    title={target ? `${label} ${target}` : undefined}
    aria-label={`${label}, show agent step`} onClick={event => { event.stopPropagation(); openAgentFileStep(step) }}>{content}</button>
}

/** A confirmed change uses its existing change label as the link. */
export function agentChangeStep(mark: AgentFileMark | undefined, effectKey: number | undefined) {
  if (mark?.key !== effectKey || !mark?.step?.threadId || mark.operation === 'read' || mark.operation === 'write') return
  return mark.step
}

export function agentChangeLabelProps(step: ReturnType<typeof agentChangeStep>, label: string) {
  if (!step) return {}
  return {
    type: 'button' as const,
    'aria-label': `${label}, show agent step`,
    onClick: (event: MouseEvent) => { event.stopPropagation(); openAgentFileStep(step) },
  }
}
