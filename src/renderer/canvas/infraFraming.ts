import type { FitViewOptions } from '@xyflow/react'

/**
 * Padding for bringing something into view while the infrastructure sidebar
 * is open. The sidebar lies over the canvas's left edge, so whatever is
 * framed is centred in the part of the canvas still showing.
 */
export function infraFramePadding(margin = 56): NonNullable<FitViewOptions['padding']> {
  const sidebar = document.querySelector('.ambio-infra-sidebar:not([data-closing])')
  const canvas = sidebar?.closest('[data-ambio-canvas]')
  const covered = sidebar && canvas
    ? Math.max(0, sidebar.getBoundingClientRect().right - canvas.getBoundingClientRect().left)
    : 0
  return { top: `${margin}px`, right: `${margin}px`, bottom: `${margin}px`, left: `${Math.round(covered + margin)}px` }
}

/**
 * Runs `frame` once the canvas has stopped changing width. Choosing a row
 * also opens Properties, which narrows the canvas as it slides in; a fit made
 * meanwhile is measured for the old width, and the canvas then re-centres
 * for the new one (useCanvasResizeCamera), undoing the framing.
 */
export function whenCanvasSettles(frame: () => void, maxWait = 700): void {
  const canvas = document.querySelector('[data-ambio-canvas]')
  if (!canvas) { frame(); return }
  const started = performance.now()
  let width = -1
  let steady = 0
  const check = () => {
    const now = canvas.getBoundingClientRect().width
    steady = now === width ? steady + 1 : 0
    width = now
    // Four unchanged frames: past the slide and the resize camera's own
    // two-frame wait, so its re-centring lands before this fit, not after.
    if (steady >= 4 || performance.now() - started > maxWait) frame()
    else requestAnimationFrame(check)
  }
  requestAnimationFrame(check)
}
