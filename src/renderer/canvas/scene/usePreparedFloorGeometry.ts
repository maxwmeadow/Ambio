import { zoomVisibilitySteps } from '../semanticZoom'
import { useEffect, useRef, useState } from 'react'
import type { DbSystem, DbFile, DbInfraNode, DbDependency, FloorLayout } from '../../../shared/types'
import { numericGeometryInputSteps, type GeometryFile, type FloorGeometryInput, type GeneratedPlacement, type PreparedFloorGeometry } from './sceneGeometry'
import type { SceneController } from './sceneController'
import { beginPerfStage } from '../perfTrace'
import { runSceneSteps } from './sceneSteps'
import { projectFloorNodeSteps } from '../floorSceneProjection'
import type { Node } from '@xyflow/react'
import { sameGeometryInputSteps } from './sceneInputs'
import { prepareCanonicalSceneSteps, type CanonicalScene } from './canonicalScene'
import { prepareFloorSceneIntegritySteps } from '../sceneIntegrity'
import type { SheetHome } from '../sheetArrangement'
import { fitAutomaticSheetContentsSteps } from '../compactSheetSystems'

export interface FloorModel {
  systems: DbSystem[]; files: DbFile[]; infraNodes: DbInfraNode[]
  notes?: GeometryFile[]
  dependencies: DbDependency[]; layouts: FloorLayout[]; scope: string
  incomingParents?: Map<string, string>
  sheetHomes?: Map<string, SheetHome>
  sheetPlaced?: Set<string>
  /** Every system, when `systems` holds only some (`FloorSceneProjectionInput`). */
  colorSystems?: DbSystem[]
  separateOverlaps?: boolean
  sizeUnplacedSystems?: boolean
  /** Defined for sheets, even when empty: incoming authored proposals can
   * compress live context that also needs its final body clearance restored. */
  automaticSheetSystems?: ReadonlySet<string>
}
export function usePreparedFloorGeometry(controller: SceneController, channel: string, input: FloorModel | null, placements: Map<string, GeneratedPlacement>, retry: number, currentZoom: () => number = () => 0.5, visibility?: () => { zoom: number; depth?: number; revealPx: number }, canonicalNodeIds?: ReadonlySet<string>) {
  const [state, setState] = useState<{ input: FloorModel; geometry: PreparedFloorGeometry; nodes: Node[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const cached = useRef<{ controller: SceneController; scope: string; input: FloorGeometryInput; promise: Promise<PreparedFloorGeometry> }>()
  const prepared = useRef<{ scope: string; scene: CanonicalScene }>()
  useEffect(() => () => {
    // The cached promise belongs to this mounted controller/channel lifecycle.
    // StrictMode replays effects with refs intact: reusing the cancelled job
    // on its second setup would leave preparation pending forever.
    cached.current = undefined
    controller.cancel(channel)
  }, [controller, channel])
  useEffect(() => controller.subscribe(() => {}, () => {
    if (input) setError('Canvas preparation stopped. Retry to restart it.')
  }), [controller, input])
  useEffect(() => {
    if (!input) { cached.current = undefined; prepared.current = undefined; controller.cancel(channel); setState(null); setError(null); return }
    if (prepared.current?.scope !== input.scope) prepared.current = undefined
    setState(previous => previous?.input.scope === input.scope ? previous : null)
    const abort = new AbortController()
    setError(null)
    void (async () => {
      const finishNumeric = beginPerfStage('scene.numeric-input')
      let numeric: FloorGeometryInput
      try { numeric = await runSceneSteps(numericGeometryInputSteps(input.systems, input.files, input.infraNodes, input.dependencies, input.layouts, placements, input.notes, input.separateOverlaps, input.sizeUnplacedSystems), abort.signal) }
      finally { finishNumeric() }
      if (input.incomingParents?.size) numeric.incomingParents = input.incomingParents
      if (input.sheetHomes?.size) { numeric.sheetHomes = input.sheetHomes; numeric.sheetPlaced = input.sheetPlaced }
      if (abort.signal.aborted) return
      let entry = cached.current
      if (!entry || entry.controller !== controller || entry.scope !== input.scope || !await runSceneSteps(sameGeometryInputSteps(entry.input, numeric), abort.signal)) {
        if (abort.signal.aborted) return
        entry = { controller, scope: input.scope, input: numeric, promise: controller.prepare(channel, numeric) }
        cached.current = entry
      }
      const placedGeometry = await entry.promise
      const geometry = input.automaticSheetSystems ? await runSceneSteps(fitAutomaticSheetContentsSteps(placedGeometry, input.automaticSheetSystems, input.layouts), abort.signal) : placedGeometry
      if (abort.signal.aborted) return
      const finishProjection = beginPerfStage('scene.floor-projection', geometry.descriptors.length)
      let nodes: Node[]
      try { nodes = await runSceneSteps(projectFloorNodeSteps({ ...input, ...geometry, currentZoom: currentZoom() }), abort.signal) }
      finally { finishProjection() }
      if (visibility) {
        const { zoom, depth, revealPx } = visibility()
        nodes = await runSceneSteps(zoomVisibilitySteps(nodes, zoom, undefined, depth, revealPx), abort.signal)
        const finishCanonical = beginPerfStage('scene.canonical-preparation', nodes.length)
        let scene: CanonicalScene
        try { scene = await runSceneSteps(prepareCanonicalSceneSteps(nodes, prepared.current?.scene), abort.signal) }
        finally { finishCanonical() }
        if (abort.signal.aborted) return
        prepared.current = { scope: input.scope, scene }
        if (canonicalNodeIds) {
          const finishIntegrity = beginPerfStage('scene.integrity-preparation', nodes.length)
          try { await runSceneSteps(prepareFloorSceneIntegritySteps(nodes, canonicalNodeIds.size, canonicalNodeIds), abort.signal) }
          finally { finishIntegrity() }
        }
      }
      if (abort.signal.aborted) return
      // Only a complete current projection may publish or remember guesses.
      placements.clear()
      for (const [id, value] of geometry.generatedPlacements) placements.set(id, value)
      entry.input.placements = new Map(placements)
      setState({ input, geometry, nodes })
    })().catch(error => {
      if (!abort.signal.aborted && error.name !== 'AbortError') setError(error.message)
    })
    return () => { abort.abort() }
  }, [controller, channel, input, placements, retry, canonicalNodeIds])
  const coherent = state?.input.scope === input?.scope ? state : null
  return { value: coherent, current: coherent?.input === input, pending: Boolean(input && coherent?.input !== input && !error), error }
}
