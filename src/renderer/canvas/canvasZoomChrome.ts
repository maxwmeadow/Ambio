const ZOOM_CHROME_SELECTOR = [
  '.ambio-sheet-change-badge',
  '.ambio-surface-activity-pill',
  '.ambio-living-file-telemetry__badge',
  '.ambio-living-window-rail',
  '.ambio-agent-file-badge',
  '[data-ambio-activity-size]',
  // Other checkouts' work (GIT_AND_PROJECT_SHAPES stage 2).
  '.ambio-branch-overlay-mark',
  '.ambio-branch-arrivals',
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

/**
 * Counter-scale only mounted activity chrome. A changing inherited variable
 * on the canvas root invalidates styles for the entire diagram on every frame,
 * even when it has no activity badges. Track mounts independently of the camera.
 */
export function canvasZoomChrome(root: HTMLElement, initialZoom: number) {
  const elements = new Set<HTMLElement | SVGElement>()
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
      for (const element of elements) paint(element)
    },
    dispose() {
      observer.disconnect()
      for (const element of elements) {
        element.style.removeProperty('--ambio-zoom')
        element.style.removeProperty('--ambio-activity-label-width')
        delete element.dataset.ambioActivityDetail
      }
      elements.clear()
    },
  }
}
