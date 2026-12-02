import React from 'react'
import { useBranchMapStore } from '../../store/branchMapStore'
import { useGraphStore } from '../../store/graphStore'
import { branchLabel, type ElsewhereMark } from '../../components/branchMapModel'

const NO_MARKS: ElsewhereMark[] = []

/**
 * What other branches are doing to this system (DECISIONS 2026-11-24): a tab
 * below its frame per branch changing it, in its map or its code, in the
 * colour of the agent working there. A quieter tab says a branch changes
 * something inside. Clicking one shows that branch's map.
 */
export function BranchElsewhereMark({ systemId }: { systemId?: string }) {
  const marks = useBranchMapStore(state => (systemId ? state.elsewhere.get(systemId) : undefined) ?? NO_MARKS)
  const workspaceId = useGraphStore(state => state.currentProject?.id ?? '')
  if (!marks.length) return null
  const direct = marks.filter(mark => mark.direct)
  const shown = (direct.length ? direct : marks).slice(0, 3)
  const more = (direct.length ? direct : marks).length - shown.length
  return (
    <div className="ambio-branch-elsewhere nodrag nopan">
      {shown.map(mark => {
        const name = branchLabel(mark.branch)
        const title = `On ${name}: ${mark.detail}.${mark.activity ? ` ${mark.activity}.` : ''}${mark.rootId ? ` Click to show ${name}'s map.` : ' No checkout has this branch open.'}`
        return (
          <button key={mark.branch} type="button" className="ambio-branch-elsewhere__tab"
            data-direct={mark.direct ? 'true' : 'false'} data-working={mark.activity ? 'true' : 'false'}
            style={{ '--branch-ink': mark.color } as React.CSSProperties}
            title={title} aria-label={title} disabled={!mark.rootId}
            onPointerDown={event => event.stopPropagation()}
            onDoubleClick={event => event.stopPropagation()}
            onClick={event => {
              event.stopPropagation()
              if (mark.rootId) void useBranchMapStore.getState().showCheckout(workspaceId, mark.rootId, mark.branch)
            }}>
            <span className="ambio-branch-elsewhere__mark" aria-hidden="true" />
            <span className="ambio-branch-elsewhere__branch">{name}</span>
            {mark.direct && mark.activity && <span className="ambio-branch-elsewhere__activity">{mark.activity}</span>}
          </button>
        )
      })}
      {more > 0 && <span className="ambio-branch-elsewhere__tab" data-direct="false" style={{ '--branch-ink': 'var(--border)' } as React.CSSProperties}>+{more}</span>}
    </div>
  )
}
