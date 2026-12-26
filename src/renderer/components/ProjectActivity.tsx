import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { describeIndexing } from '../../shared/indexingProgress'
import { archdApi } from '../archdEndpoint'
import { emitCommand, useCommandHandlers } from '../app/commands'
import { useGraphStore } from '../store/graphStore'
import { raiseFailure, resolveInterruption, useInterruptionStore } from '../store/interruptionStore'

/** Routine updates stay quiet. Only a long read or lost live updates needs space. */
export function ProjectActivity({ workspaceId }: { workspaceId: string }) {
  const { reading, progress, connection, loaded } = useGraphStore(useShallow(state => ({
    loaded: state.mapLoadedFor === workspaceId,
    reading: state.isIndexing,
    progress: state.indexingProgress,
    connection: state.connectionStatus,
  })))
  const serviceIssue = useInterruptionStore(state => state.items.some(item => item.id === 'archd-status' || item.id === 'archd-failed'))
  // Opening already says it is slow (App's onTimeout): one notice for one wait.
  const slowOpen = useInterruptionStore(state => state.items.some(item => item.id === 'snapshot-cold-load'))
  const [showReading, setShowReading] = useState(false)
  const stopping = useRef(false)
  const readingStartedAt = useRef(Date.now())
  const stop = async () => {
    if (!reading || stopping.current) return
    stopping.current = true
    try {
      const response = await fetch(`${archdApi()}/api/workspace-index-cancel`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId }),
      })
      if (!response.ok) throw new Error(`Request failed (${response.status}).`)
      resolveInterruption('map-reading-stop')
    } catch {
      if (useGraphStore.getState().currentProject?.id === workspaceId) {
        raiseFailure('map-reading-stop', 'Could not stop reading the project', undefined, [
          { label: 'Try again', run: stop },
          { label: 'Project Settings', run: () => emitCommand('project.settings') },
        ])
      }
    } finally { stopping.current = false }
  }
  useCommandHandlers({ 'project.stopIndexing': () => { void stop() } })

  useEffect(() => {
    if (!reading) { setShowReading(false); resolveInterruption('map-reading-stop'); return }
    readingStartedAt.current = Date.now()
    const timer = setTimeout(() => setShowReading(true), 1500)
    return () => clearTimeout(timer)
  }, [reading])

  useEffect(() => {
    if (!reading || !showReading || slowOpen) { resolveInterruption('map-reading'); return }
    const { title, detail, value, max } = describeIndexing(progress)
    useInterruptionStore.getState().raise({
      id: 'map-reading', kind: 'progress', title: loaded ? 'Updating your map…' : 'Opening your map…', body: detail ? `${title}, ${detail}` : title,
      createdAt: readingStartedAt.current, dismissible: false,
      progress: value !== undefined && max !== undefined ? { value, max } : undefined,
      actions: [{ label: 'Stop', run: stop }],
    })
  }, [reading, showReading, slowOpen, loaded, progress, workspaceId])

  useEffect(() => {
    // Before the map is in there is nothing to be out of date: that wait is
    // the opening, and says so.
    if (connection === 'connected' || serviceIssue || !loaded) { resolveInterruption('map-connection'); return }
    const timer = setTimeout(() => {
      // Startup can finish while a delayed warning is queued. Recheck the
      // authoritative state before surfacing a problem that already resolved.
      const current = useGraphStore.getState()
      if (current.currentProject?.id !== workspaceId || current.connectionStatus === 'connected') return
      if (useInterruptionStore.getState().items.some(item => item.id === 'archd-status' || item.id === 'archd-failed')) return
      raiseFailure('map-connection', 'Your map isn’t updating', 'Ambio is reconnecting.', [
        { label: 'Try again', run: () => { void window.ambio?.restartArchd() } },
        { label: 'Diagnostics', run: () => emitCommand('help.copyDiagnostics') },
      ])
    }, 3000)
    return () => clearTimeout(timer)
  }, [connection, serviceIssue, loaded, workspaceId])

  useEffect(() => () => {
    resolveInterruption('map-reading')
    resolveInterruption('map-connection')
    resolveInterruption('map-reading-stop')
  }, [])
  return null
}
