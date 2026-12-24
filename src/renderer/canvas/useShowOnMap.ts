import { useCallback } from 'react'
import { useReactFlow, useStoreApi } from '@xyflow/react'
import { isCanvasSourceFile } from '../../shared/fileKinds'
import { createLooseFileLookup, floorFilePlacement } from '../../shared/floorPlacement'
import { useGraphStore } from '../store/graphStore'
import { useSheetStore } from '../store/sheetStore'
import { canvasScene } from './scene/canonicalScene'
import { fetchFileSymbols } from './symbolCache'
import { getPerfMetrics } from './perfMetrics'
import { emitCommand } from '../app/commands'

export interface FlightOptions { duration?: number; maxZoom?: number; minZoom?: number; padding?: number }

const navigationRequests = new WeakMap<object, number>()
const navigationPrefetches = new WeakMap<object, AbortController>()

/**
 * Fly this React Flow surface to a node once it can be fitted. The caller has
 * already selected it, which reveals a node hidden at this zoom (see
 * revealNodePath); React Flow cannot fit a node that is hidden or unmeasured,
 * so the flight waits for both. A newer flight on the same surface, or
 * `stillWanted` turning false, supersedes this one.
 */
export function useFlyToNode(options: FlightOptions = {}, allowFloorNavigation = false): (nodeId: string, stillWanted?: () => boolean) => void {
  const { fitView, getInternalNode } = useReactFlow()
  const flowStore = useStoreApi()
  const duration = options.duration ?? 850, padding = options.padding ?? .5, maxZoom = options.maxZoom, minZoom = options.minZoom
  return useCallback((nodeId: string, stillWanted?: () => boolean) => {
    const key = flowStore.getState
    const request = (navigationRequests.get(key) ?? 0) + 1
    navigationRequests.set(key, request)
    // A wheel easing loop must yield to this camera flight. Dispatch on this
    // React Flow surface so a nested bin cannot cancel another canvas's camera.
    flowStore.getState().domNode?.dispatchEvent(new Event('ambio:camera-navigation', { bubbles: true }))
    // The canvas says a flight is on its way until it lands, so nothing takes
    // the camera's pause while the node is measured for the camera's resting place.
    const surface = () => flowStore.getState().domNode?.closest<HTMLElement>('[data-ambio-canvas]')
    const landed = () => {
      const canvas = surface()
      if (navigationRequests.get(key) === request && canvas?.dataset.cameraFlight === String(request)) delete canvas.dataset.cameraFlight
    }
    const flying = surface()
    if (flying) flying.dataset.cameraFlight = String(request)
    const deadline = performance.now() + 30000
    // A panel opening or closing slides the map's edge: a flight aimed at a
    // width on its way somewhere lands too far out to open the node.
    let size = ''
    const fly = () => {
      if (navigationRequests.get(key) !== request) return
      if (stillWanted && !stillWanted()) { landed(); return }
      const canvas = surface()
      const preparing = canvas?.dataset.scenePreparing === 'true'
      const node = getInternalNode(nodeId)
      const sheets = useSheetStore.getState()
      if (allowFloorNavigation && sheets.workspaceId && !preparing && !node && canvas?.dataset.activeSheet === sheets.activeSheetId
        && !canvasScene(flowStore)?.byId.has(nodeId)) {
        const graph = useGraphStore.getState()
        if (graph.systems.some(system => system.id === nodeId) || graph.files.some(file => file.id === nodeId)
          || graph.infraNodes.some(infra => infra.id === nodeId)) {
          void sheets.openSheet(sheets.workspaceId, null)
          requestAnimationFrame(fly)
          return
        }
      }
      const { width, height } = flowStore.getState()
      const resizing = size !== (size = `${width}x${height}`)
      if (!preparing && !resizing && node && !node.hidden && node.measured.width) {
        getPerfMetrics().navigationFlights++
        flowStore.getState().domNode?.dispatchEvent(new CustomEvent('ambio:camera-prewarm', { bubbles: true, detail: { nodeId, duration } }))
        void fitView({ nodes: [{ id: nodeId }], duration, padding, maxZoom, minZoom }).finally(landed)
      }
      else if (performance.now() < deadline) requestAnimationFrame(fly)
      else landed()
    }
    requestAnimationFrame(fly)
  }, [fitView, getInternalNode, flowStore, duration, padding, maxZoom, minZoom, allowFloorNavigation])
}

/**
 * Bring a Floor node into view from outside the canvas (a chip in a reply, a
 * row in a review list), as search does: open its system if it is closed,
 * select it, and fly to it once it has a size. A link only takes you there;
 * the properties panel opens from the node's own menu (Max, 2026-11-29).
 */
export function useShowOnMap(inspect = false, options: FlightOptions = {}): (nodeId: string) => void {
  const flowStore = useStoreApi()
  const flyToNode = useFlyToNode(options, true)
  return useCallback((nodeId: string) => {
    emitCommand('view.map')
    const key = flowStore.getState
    navigationPrefetches.get(key)?.abort()
    const prefetch = new AbortController()
    navigationPrefetches.set(key, prefetch)
    const graph = useGraphStore.getState()
    const systemId = graph.files.find(file => file.id === nodeId)?.systemId
    if (systemId && !graph.expandedSystemIds.has(systemId)) graph.toggleSystemExpanded(systemId)
    graph.setSelectedNode(nodeId)
    if (inspect) graph.setInspectedNode(nodeId)
    if (graph.currentProject && graph.files.some(file => file.id === nodeId)) {
      getPerfMetrics().prefetchedTargets++
      void fetchFileSymbols(graph.currentProject.id, nodeId, prefetch.signal).catch(() => {})
    }
    flyToNode(nodeId, () => {
      if (useGraphStore.getState().currentProject?.id === graph.currentProject?.id) return true
      prefetch.abort()
      return false
    })
  }, [flowStore, flyToNode, inspect])
}

/** Whether a project file currently lives on the active canvas or the Floor. */
export function useIsFileOnMap(): (file: { id: string; language?: string; relPath: string; systemId?: string | null }) => boolean {
  const flowStore = useStoreApi()
  return useCallback((file) => {
    if (!isCanvasSourceFile(file)) return false
    if (canvasScene(flowStore)?.byId.has(file.id)) return true
    const graph = useGraphStore.getState()
    return floorFilePlacement(graph.systems, createLooseFileLookup(graph.floorLayouts)).hasHome(file)
  }, [flowStore])
}
