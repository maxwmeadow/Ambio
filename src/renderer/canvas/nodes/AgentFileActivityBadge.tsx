import { useEffect, useId, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { canvasAccentInk } from '../systemColors'
import type { AgentFileMark } from '../agentAttentionProjection'
import { livingActivityColor } from '../livingChoreography'
import { openAgentFileStep } from '../../store/conversationPreferences'
import '../../styles/canvasAgentActivity.css'

function activityInk(mark: AgentFileMark): string {
  return mark.color ?? (mark.operation === 'read' ? 'var(--run-ink)' : livingActivityColor('edit'))
}

/** How long a node keeps a faint tint after the agent leaves it. */
const AFTERGLOW_MS = 4500

/**
 * An agent working on this node, in the agent's own colour. Who and what are
 * on the agent's cursor (AgentCursorLayer); the node shows where: a scan
 * sweeping down what is being read, a dashed edge while it is being changed,
 * and a tint that fades once the agent moves on, so you can glance back at
 * where it has been. A container standing in for something hidden inside it
 * keeps only the edge: the cursor's peek shows the file itself.
 */
export function AgentFileActivityOutline({ mark, path, size, height }: { mark?: AgentFileMark; path: string; size: string; height: number }) {
  const active = mark?.operation === 'read' || mark?.operation === 'write' ? mark : undefined
  const [after, setAfter] = useState<{ ink: string; key: number } | null>(null)
  const last = useRef<AgentFileMark | undefined>(undefined)
  const clipId = `ambio-scan-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  useEffect(() => {
    if (active) { last.current = active; setAfter(null); return }
    const left = last.current
    if (!left) return
    last.current = undefined
    setAfter({ ink: activityInk(left), key: left.key })
    const timer = window.setTimeout(() => setAfter(null), AFTERGLOW_MS)
    return () => window.clearTimeout(timer)
  }, [active?.key, active?.operation])
  if (!active && !after) return null
  if (!active) {
    return <g aria-hidden="true" data-ambio-activity-size={size} style={{ '--agent-activity-ink': canvasAccentInk(after!.ink) } as CSSProperties}>
      <path key={after!.key} className="ambio-agent-file-outline ambio-agent-file-outline--after" d={path} />
    </g>
  }
  const reading = active.operation === 'read' && !active.surfaced
  // A slim band: an eighth of the card, never a slab.
  const band = Math.max(6, Math.min(16, height * 0.12))
  return <g aria-hidden="true" data-ambio-activity-size={size} data-surfaced={active.surfaced ? 'true' : undefined}
    style={{ '--agent-activity-ink': canvasAccentInk(activityInk(active)), '--scan-band': `${band}px`, '--scan-travel': `${Math.max(0, height - band)}px` } as CSSProperties}>
    {reading && <>
      <clipPath id={clipId}><path d={path} /></clipPath>
      <g clipPath={`url(#${clipId})`}>
        <rect key={active.key} className="ambio-agent-file-scan" data-running={active.step?.phase === 'running' ? 'true' : undefined}
          x={0} y={0} width="100%" />
      </g>
    </>}
    <path className="ambio-agent-file-outline" data-operation={active.operation} d={path} />
  </g>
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
