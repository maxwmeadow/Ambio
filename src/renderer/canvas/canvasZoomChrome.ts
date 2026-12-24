const ZOOM_CHROME_SELECTOR = [
  '.ambio-sheet-change-badge',
  '.ambio-surface-activity-pill',
  '.ambio-living-file-telemetry__badge',
  '.ambio-living-window-rail',
  '[data-ambio-activity-size]',
  // What other branches are doing to a system (branch maps).
  '.ambio-branch-elsewhere',
].join(',')

/** Keep text legible only where its target has room for it in screen pixels. */
function paintActivityDetail(element: HTMLElement | SVGElement, zoom: number) {
  const size = element.getAttribute('data-ambio-activity-size')
  if (!size) return
  const [width, height] = size.split(' ').map(Number)
  const screenWidth = width * zoom
  const screenHeight = height * zoom
  const detail = screenWidth < 96 || screenHeight < 36 ? 'outline'
    : screenWidth < 152 || screenHeight < 96 ? 'compact' : 'full'
  if (element.dataset.ambioActivityDetail !== detail) element.dataset.ambioActivityDetail = detail
  if (element instanceof HTMLElement && detail !== 'outline' && element.classList.contains('ambio-activity-tag')) {
    const labelWidth = `${Math.floor(screenWidth * 0.8)}px`
    if (element.style.getPropertyValue('--ambio-activity-label-width') !== labelWidth) {
      element.style.setProperty('--ambio-activity-label-width', labelWidth)
    }
  }
}

/** How long the zoom must hold still before the map is drawn normally again. */
const ZOOM_SETTLE_MS = 160

/**
 * The map is normally painted on the window's own surface, so each frame of a
 * zoom repaints everything in view. While the zoom changes it gets a surface
 * of its own; once still it goes back, so text at rest is drawn as ever. An
 * attribute rather than an inline style leaves the camera's style untouched.
 */
function zoomLayer(root: HTMLElement) {
  let viewport: HTMLElement | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const settle = () => {
    viewport?.removeAttribute('data-ambio-zooming')
    viewport = null
  }
  return {
    hold() {
      if (!viewport) {
        viewport = root.querySelector<HTMLElement>('.react-flow__viewport')
        viewport?.setAttribute('data-ambio-zooming', '')
      }
      clearTimeout(timer)
      timer = setTimeout(settle, ZOOM_SETTLE_MS)
    },
    dispose() { clearTimeout(timer); settle() },
  }
}

/**
 * Counter-scale only mounted activity chrome. A changing inherited variable
 * on the canvas root invalidates styles for the entire diagram on every frame,
 * even when it has no activity badges. Track mounts independently of the camera.
 */
export function canvasZoomChrome(root: HTMLElement, initialZoom: number) {
  const elements = new Set<HTMLElement | SVGElement>()
  const layer = zoomLayer(root)
  let zoom = initialZoom
  const paint = (element: HTMLElement | SVGElement) => {
    const value = String(zoom)
    if (element instanceof HTMLElement && element.style.getPropertyValue('--ambio-zoom') !== value) {
      element.style.setProperty('--ambio-zoom', value)
    }
    paintActivityDetail(element, zoom)
  }
  const collect = (element: Element) => {
    const candidates = element.matches(ZOOM_CHROME_SELECTOR)
      ? [element, ...element.querySelectorAll(ZOOM_CHROME_SELECTOR)]
      : element.querySelectorAll(ZOOM_CHROME_SELECTOR)
    for (const candidate of candidates) {
      if (!(candidate instanceof HTMLElement || candidate instanceof SVGElement) || candidate.closest('[data-ambio-canvas]') !== root) continue
      elements.add(candidate)
      paint(candidate)
    }
  }
  collect(root)
  const observer = new MutationObserver(records => {
    for (const element of elements) {
      if (!root.contains(element)) elements.delete(element)
    }
    for (const record of records) {
      if (record.type === 'attributes' && (record.target instanceof HTMLElement || record.target instanceof SVGElement) && elements.has(record.target)) paint(record.target)
      for (const node of record.addedNodes) if (node instanceof Element) collect(node)
    }
  })
  observer.observe(root, { childList: true, subtree: true, attributeFilter: ['data-ambio-activity-size'] })
  return {
    setZoom(next: number) {
      if (!Number.isFinite(next) || next <= 0 || zoom === next) return
      zoom = next
      layer.hold()
      for (const element of elements) paint(element)
    },
    dispose() {
      observer.disconnect()
      layer.dispose()
      for (const element of elements) {
        element.style.removeProperty('--ambio-zoom')
        element.style.removeProperty('--ambio-activity-label-width')
        delete element.dataset.ambioActivityDetail
      }
      elements.clear()
    },
  }
}
