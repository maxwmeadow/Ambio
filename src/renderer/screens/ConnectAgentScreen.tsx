import { useCallback, useEffect, useState } from 'react'
import type { ProjectConfig } from '../../shared/types'
import type { MappingAttempt } from '../../shared/agentDelivery'
import { useProposalStore } from '../store/architectureProposalStore'
import { startMapping, stopMappingRun, MappingActivity, rememberedMappingRun, type MappingRun } from './MapWithAgent'
import { MappingReady } from './MappingReady'
import { useOutsideProposals } from './outsideProposals'
import { useCommandHandlers } from '../app/commands'
import { AgentSetup } from '../components/AgentSetup'
import { ProposalDraftProgress } from '../components/ProposalDraftProgress'
import { WorkbenchTitleBar } from '../components/ui/WorkbenchTitleBar'
import { ProgressReport } from '../components/ui/ProgressReport'
import { useGraphStore } from '../store/graphStore'
import { describeIndexing } from '../../shared/indexingProgress'
import { archdApi } from '../archdEndpoint.ts'

const POLL_MS = 2000

interface Props {
  project: ProjectConfig
  indexing: boolean
  blankProject: boolean
  optionalMapping?: boolean
  backLabel?: string
  onComplete: () => void
  onReview: () => void
  onSkip: () => void
  onBack: () => void
}

/**
 * A project before it has a map: set an agent up, follow it while it maps,
 * then hand its map over to review. What shows follows from what exists, so
 * reopening the project returns to it. A map an agent drafted outside Ambio
 * arrives here the same way.
 */
export function ConnectAgentScreen({
  project, indexing, blankProject, optionalMapping = false, backLabel = '← Projects', onComplete, onReview, onSkip, onBack,
}: Props) {
  const [mappingRun, setMappingRun] = useState<MappingRun | null>(() => blankProject ? null : rememberedMappingRun(project.id))
  const [mappingRecord, setMappingRecord] = useState<MappingAttempt | null>(null)
  const [mappingError, setMappingError] = useState('')
  // Back from a finished map returns to the session that made it.
  const [showingActivity, setShowingActivity] = useState(false)
  const [confirmSkipOpen, setConfirmSkipOpen] = useState(false)
  const outside = useOutsideProposals(project.id, !blankProject && !mappingRun)
  const readyForReview = !!mappingRun?.attemptId && mappingRecord?.id === mappingRun.attemptId && mappingRecord.state === 'submitted' && !!mappingRecord.endedAt
  const follow = useCallback((run: MappingRun | null) => {
    setMappingRecord(null); setMappingError(''); setShowingActivity(false); setMappingRun(run)
  }, [])
  // Agent setup in its own window can start a mapping while this screen is up.
  useCommandHandlers({ 'project.map': () => { if (!blankProject) follow(rememberedMappingRun(project.id)) } })
  const handleRetry = useCallback(async () => {
    if (!mappingRun) return
    try {
      await stopMappingRun(mappingRun)
      setMappingError('')
      let choice
      if (mappingRun.kind === 'run') {
        const host = (await window.ambio.listDeliveryHosts()).find(item => item.id === mappingRun.hostId)
        if (!host) throw new Error('This agent is unavailable. Choose another agent.')
        choice = { id: host.id, label: mappingRun.label, kind: 'run' as const, host }
      } else {
        const conversation = (await window.ambio.chatConversations(project.id)).find(item => item.id === mappingRun.conversationId)
        const provider = (await window.ambio.chatProviders()).find(item => item.id === conversation?.providerId)
        if (!provider) throw new Error('This model service is unavailable. Choose another agent.')
        choice = { id: `chat:${provider.id}`, label: mappingRun.label, kind: 'chat' as const, provider }
      }
      const run = await startMapping({ choice, workspaceId: project.id, projectRoot: project.rootPath, model: mappingRun.model, thinking: mappingRun.kind === 'run' ? mappingRun.thinking : undefined })
      follow(run)
    } catch (error) { setMappingError(error instanceof Error ? error.message : String(error)) }
  }, [mappingRun, project.id, project.rootPath, follow])

  useEffect(() => {
    if (!confirmSkipOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setConfirmSkipOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [confirmSkipOpen])

  // The mapping's own record says when it is submitted and its agent has stopped.
  useEffect(() => {
    const attemptId = mappingRun?.attemptId
    if (!attemptId) return
    let active = true
    const poll = async () => {
      try {
        const response = await fetch(`${archdApi()}/api/mapping-attempts/${encodeURIComponent(attemptId)}?workspace=${encodeURIComponent(project.id)}`)
        if (response.ok && active) setMappingRecord(await response.json() as MappingAttempt)
      } catch { /* without a confirmed shutdown, review stays closed */ }
    }
    void poll()
    const timer = setInterval(poll, POLL_MS)
    return () => { active = false; clearInterval(timer) }
  }, [project.id, mappingRun?.attemptId])

  const mappingLabel = mappingRun ? (mappingRun.kind === 'chat' ? 'Ambio chat' : mappingRun.label) : ''
  const review = (proposalId?: string) => {
    if (proposalId) useProposalStore.setState({ pinned: { workspaceId: project.id, id: proposalId } })
    onReview()
  }
  const phase = mappingRun ? readyForReview && !showingActivity ? 'review' : 'mapping' : outside.arrived ? 'review' : 'setup'

  return (
    <div className="ambio-connect">
      <WorkbenchTitleBar className="ambio-connect__titlebar" />

      <main className="ambio-connect__card" data-phase={phase}>
        <header className="ambio-connect__header">
          <button type="button" className="ambio-connect__back" onClick={onBack}>{backLabel}</button>
          {indexing && <IndexingReport />}
        </header>

        <div className="ambio-connect__stage">
          {phase === 'setup' && <div className="ambio-connect__step-panel">
            {outside.waiting && <div className="ambio-draft-notice" role="status">
              <span>A map of this project is waiting for your review.</span>
              <button type="button" className="ambio-settings__button ambio-settings__button--primary" onClick={() => review(outside.waiting!.id)}>Review it</button>
            </div>}
            {!blankProject && !outside.waiting && <ProposalDraftProgress workspaceId={project.id} inline />}
            {mappingError && <p className="ambio-map-activity__detail" role="alert">{mappingError}</p>}
            <AgentSetup project={project} mapping={blankProject ? undefined : { onStarted: follow }} />
          </div>}

          {phase === 'mapping' && mappingRun && <div className="ambio-connect__step-panel">
            <h2>{readyForReview ? 'Project mapping is complete' : mappingRecord?.state === 'submitted' ? 'Closing the mapping session' : mappingRecord?.state === 'cancelled' ? 'Project mapping stopped' : `Project mapping with ${mappingLabel}`}</h2>
            <p className="ambio-connect__step-copy">Review opens after the complete map is submitted and the agent session has stopped.</p>
            <MappingActivity run={mappingRun} onRetry={handleRetry} onDismiss={() => follow(null)} />
            {mappingError && <p className="ambio-map-activity__detail" role="alert">{mappingError}</p>}
          </div>}

          {phase === 'review' && <div className="ambio-connect__step-panel">
            {mappingRun
              ? <MappingReady projectName={project.name} attempt={mappingRecord} agentLabel={mappingLabel} onReview={() => review(mappingRecord?.proposalId)} />
              : <MappingReady projectName={project.name} systemCount={outside.arrived!.round?.systems?.length} agentLabel="Drafted by your agent" onReview={() => review(outside.arrived!.id)} />}
          </div>}
        </div>

        <footer className="ambio-connect__footer">
          {phase === 'review'
            ? <button type="button" className="ambio-settings__button" onClick={() => { if (mappingRun) setShowingActivity(true); else outside.setAside() }}>Back</button>
            : phase === 'mapping' && readyForReview
              ? <button type="button" className="ambio-settings__button ambio-settings__button--primary" onClick={() => setShowingActivity(false)}>Review the map</button>
              : <span />}
          {blankProject
            ? <button type="button" className="ambio-settings__button ambio-settings__button--primary" onClick={onComplete}>Open canvas</button>
            : <button type="button" className="ambio-settings__link" onClick={() => setConfirmSkipOpen(true)}>{optionalMapping ? 'Continue without mapping' : 'Open canvas without mapping'}</button>}
        </footer>
      </main>

      {confirmSkipOpen && (
        <div className="ambio-create__scrim" onClick={() => setConfirmSkipOpen(false)}>
          <div
            className="ambio-remove-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="skip-mapping-title"
            onClick={event => event.stopPropagation()}
            tabIndex={-1}
          >
            <div className="ambio-remove-modal__head">
              <span className="ambio-remove-modal__kicker">OPEN WITHOUT MAPPING</span>
              <h3 id="skip-mapping-title">{optionalMapping ? 'Return to the workspace?' : 'Are you sure?'}</h3>
              <button
                type="button"
                className="ambio-remove-modal__close"
                onClick={() => setConfirmSkipOpen(false)}
                aria-label="Cancel"
              >
                ×
              </button>
            </div>

            <p className="ambio-remove-modal__body">
              {optionalMapping ? 'You can map this project later from the canvas.' : 'You can work in this project and map it later.'}
            </p>

            <div className="ambio-remove-modal__actions">
              <button
                type="button"
                className="ambio-remove-modal__cancel"
                onClick={() => setConfirmSkipOpen(false)}
                autoFocus
              >
                Cancel
              </button>
              <button
                type="button"
                className="ambio-remove-modal__danger"
                onClick={() => {
                  setConfirmSkipOpen(false)
                  if (mappingRun && !readyForReview) void stopMappingRun(mappingRun).then(onSkip).catch(error => setMappingError(String(error)))
                  else onSkip()
                }}
              >
                {optionalMapping ? 'Return to workspace' : 'Open without mapping'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** On its own, so ten updates a second redraw only this. */
function IndexingReport() {
  const progress = useGraphStore(state => state.indexingProgress)
  return <ProgressReport {...describeIndexing(progress)} />
}
