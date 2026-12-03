import React from 'react'
import { create } from 'zustand'
import {
  CURATED_SYSTEM_COLORS,
  SYSTEM_PALETTE,
  SYSTEM_TINT_PCT,
  hsvToRgb,
  loadColorHistory,
  normalizeHexColor,
  parseHexRgb,
  rememberCustomColor,
  rgbToHex,
  rgbToHsv,
} from '../canvas/systemColors'
import { commitSystemColor, previewSystemColor } from '../canvas/systemColorActions'

interface WheelAnchorRect {
  left: number
  right: number
  top: number
  bottom: number
}

interface ColorWheelState {
  target: {
    workspaceId: string
    systemId: string
    systemName: string
    priorColor: string | null
    depth: number
    anchor: WheelAnchorRect
  } | null
  history: string[]
  open: (target: NonNullable<ColorWheelState['target']>) => void
  close: () => void
  refreshHistory: (next: string[]) => void
}

const useColorWheelStore = create<ColorWheelState>(set => ({
  target: null,
  history: loadColorHistory(),
  open: target => set({ target, history: loadColorHistory() }),
  close: () => set({ target: null }),
  refreshHistory: history => set({ history }),
}))

export function openSystemColorWheel(params: {
  workspaceId: string
  systemId: string
  systemName: string
  initialColor: string | null
  depth: number
  anchorRect: DOMRect
}) {
  useColorWheelStore.getState().open({
    workspaceId: params.workspaceId,
    systemId: params.systemId,
    systemName: params.systemName,
    priorColor: params.initialColor,
    depth: params.depth,
    anchor: {
      left: params.anchorRect.left,
      right: params.anchorRect.right,
      top: params.anchorRect.top,
      bottom: params.anchorRect.bottom,
    },
  })
}

function WheelTriggerIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1a7 7 0 0 1 6.06 3.5L8 8Z" fill="#b0513c" />
      <path d="M14.06 4.5A7 7 0 0 1 14.06 11.5L8 8Z" fill="#a06a34" />
      <path d="M14.06 11.5A7 7 0 0 1 8 15L8 8Z" fill="#5a7d4f" />
      <path d="M8 15A7 7 0 0 1 1.94 11.5L8 8Z" fill="#3c7d76" />
      <path d="M1.94 11.5A7 7 0 0 1 1.94 4.5L8 8Z" fill="#3b6ea5" />
      <path d="M1.94 4.5A7 7 0 0 1 8 1L8 8Z" fill="#7b528c" />
      <circle cx="8" cy="8" r="2.2" fill="#efede6" stroke="#46534e" strokeWidth="1" />
    </svg>
  )
}

export function SystemColorStrip({
  workspaceId,
  systemId,
  systemName,
  color,
  depth,
  includeHistory = false,
  onPicked,
}: {
  workspaceId: string
  systemId: string
  systemName: string
  color: string | null
  depth: number
  includeHistory?: boolean
  onPicked?: () => void
}) {
  const history = useColorWheelStore(state => state.history)
  const normalizedCurrent = normalizeHexColor(color)
  const visibleHistory = includeHistory ? history.slice(0, 4) : []

  const choose = (nextColor: string | null) => {
    void commitSystemColor(workspaceId, systemId, nextColor)
    onPicked?.()
  }

  return (
    <div className="ambio-color-strip" role="group" aria-label={`Color for ${systemName}`}>
      <button
        type="button"
        className="ambio-color-swatch ambio-color-swatch--reset"
        title="Default (inherit or depth palette)"
        aria-label="Reset system color to default"
        aria-pressed={normalizedCurrent === null}
        onClick={event => {
          event.stopPropagation()
          choose(null)
        }}
      />
      {CURATED_SYSTEM_COLORS.map(swatch => (
        <button
          key={swatch.hex}
          type="button"
          className="ambio-color-swatch"
          title={`${swatch.label} (${swatch.hex})`}
          aria-label={`Set color to ${swatch.label}`}
          aria-pressed={normalizedCurrent === swatch.hex}
          style={{ background: swatch.hex }}
          onClick={event => {
            event.stopPropagation()
            choose(swatch.hex)
          }}
        />
      ))}
      {visibleHistory.map(hex => (
        <button
          key={hex}
          type="button"
          className="ambio-color-swatch"
          title={`Saved custom (${hex})`}
          aria-label={`Set color to saved ${hex}`}
          aria-pressed={normalizedCurrent === hex}
          style={{ background: hex }}
          onClick={event => {
            event.stopPropagation()
            choose(hex)
          }}
        />
      ))}
      <button
        type="button"
        className="ambio-color-swatch ambio-color-swatch--wheel"
        title="Custom color wheel"
        aria-label="Open custom color wheel"
        onClick={event => {
          event.stopPropagation()
          const rect = event.currentTarget.getBoundingClientRect()
          onPicked?.()
          openSystemColorWheel({
            workspaceId,
            systemId,
            systemName,
            initialColor: normalizedCurrent,
            depth,
            anchorRect: rect,
          })
        }}
      >
        <WheelTriggerIcon />
      </button>
    </div>
  )
}

export function SystemColorHistoryStrip({
  workspaceId,
  systemId,
  systemName,
  color,
}: {
  workspaceId: string
  systemId: string
  systemName: string
  color: string | null
}) {
  const history = useColorWheelStore(state => state.history)
  if (history.length === 0) return null
  const normalizedCurrent = normalizeHexColor(color)

  return (
    <div className="ambio-inspector-color-recent">
      <span>Recent</span>
      <div className="ambio-color-strip" role="group" aria-label={`Saved custom colors for ${systemName}`}>
        {history.map(hex => (
          <button
            key={hex}
            type="button"
            className="ambio-color-swatch"
            title={hex}
            aria-label={`Use saved color ${hex}`}
            aria-pressed={normalizedCurrent === hex}
            style={{ background: hex }}
            onClick={() => { void commitSystemColor(workspaceId, systemId, hex) }}
          />
        ))}
      </div>
    </div>
  )
}

const WHEEL_SIZE = 168

export function SystemColorWheelHost() {
  const target = useColorWheelStore(state => state.target)
  const history = useColorWheelStore(state => state.history)
  const closeStore = useColorWheelStore(state => state.close)
  const refreshHistory = useColorWheelStore(state => state.refreshHistory)

  const popoverRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const valBarRef = React.useRef<HTMLDivElement>(null)

  const [hsv, setHsv] = React.useState<{ h: number; s: number; v: number }>({ h: 211, s: 0.64, v: 0.65 })
  const [hexDraft, setHexDraft] = React.useState('#3b6ea5')
  const [position, setPosition] = React.useState<{ left: number; top: number }>({ left: 16, top: 64 })

  const activeTargetId = target?.systemId ?? null
  React.useEffect(() => {
    if (!target) return
    const seed = target.priorColor ?? SYSTEM_PALETTE[Math.max(0, target.depth) % SYSTEM_PALETTE.length]
    const rgb = parseHexRgb(seed) ?? { r: 59, g: 110, b: 165 }
    const nextHsv = rgbToHsv(rgb.r, rgb.g, rgb.b)
    setHsv(nextHsv)
    setHexDraft(rgbToHex(rgb.r, rgb.g, rgb.b).toUpperCase())
  }, [activeTargetId, target?.priorColor, target?.depth])

  React.useLayoutEffect(() => {
    if (!target || !popoverRef.current) return
    const rect = popoverRef.current.getBoundingClientRect()
    const margin = 8
    const preferLeft = target.anchor.left - rect.width - margin
    const left = preferLeft >= margin
      ? preferLeft
      : Math.min(window.innerWidth - rect.width - margin, Math.max(margin, target.anchor.right + margin))
    const top = Math.max(48, Math.min(target.anchor.top - 32, window.innerHeight - rect.height - margin))
    setPosition({ left, top })
  }, [target])

  const currentRgb = React.useMemo(() => hsvToRgb(hsv.h, hsv.s, hsv.v), [hsv])
  const currentHex = React.useMemo(() => rgbToHex(currentRgb.r, currentRgb.g, currentRgb.b), [currentRgb])

  React.useEffect(() => {
    if (!target) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const w = canvas.width
    const h = canvas.height
    const cx = w / 2
    const cy = h / 2
    const radius = w / 2 - 2
    const img = ctx.createImageData(w, h)
    const data = img.data

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x - cx
        const dy = y - cy
        const dist = Math.hypot(dx, dy)
        const idx = (y * w + x) * 4
        if (dist <= radius) {
          let angle = (Math.atan2(dy, dx) * 180) / Math.PI
          if (angle < 0) angle += 360
          const sat = Math.min(1, dist / radius)
          const { r, g, b } = hsvToRgb(angle, sat, hsv.v)
          data[idx] = r
          data[idx + 1] = g
          data[idx + 2] = b
          data[idx + 3] = dist > radius - 1 ? Math.round((radius - dist) * 255) : 255
        } else {
          data[idx + 3] = 0
        }
      }
    }
    ctx.putImageData(img, 0, 0)
    ctx.beginPath()
    ctx.arc(cx, cy, radius, 0, Math.PI * 2)
    ctx.strokeStyle = '#5f6b68'
    ctx.lineWidth = 1
    ctx.stroke()
  }, [target, hsv.v])

  const cancel = React.useCallback(() => {
    const current = useColorWheelStore.getState().target
    if (current) {
      previewSystemColor(current.systemId, current.priorColor)
    }
    closeStore()
  }, [closeStore])

  const applyAndSave = React.useCallback(() => {
    const current = useColorWheelStore.getState().target
    if (!current) return
    const updatedHistory = rememberCustomColor(currentHex)
    refreshHistory(updatedHistory)
    void commitSystemColor(current.workspaceId, current.systemId, currentHex, current.priorColor)
    closeStore()
  }, [closeStore, currentHex, refreshHistory])

  React.useEffect(() => {
    if (!target) return
    const onMouseDown = (event: MouseEvent) => {
      if (popoverRef.current?.contains(event.target as Node)) return
      if ((event.target as HTMLElement | null)?.closest('.ambio-color-swatch--wheel')) return
      cancel()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      } else if (event.key === 'Enter' && (event.target as HTMLElement | null)?.tagName === 'INPUT') {
        event.preventDefault()
        applyAndSave()
      }
    }
    window.addEventListener('mousedown', onMouseDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [target, cancel, applyAndSave])

  if (!target) return null

  const updateFromHsv = (next: { h: number; s: number; v: number }) => {
    setHsv(next)
    const rgb = hsvToRgb(next.h, next.s, next.v)
    const hex = rgbToHex(rgb.r, rgb.g, rgb.b)
    setHexDraft(hex.toUpperCase())
    previewSystemColor(target.systemId, hex)
  }

  const pickWheel = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const cx = rect.width / 2
    const cy = rect.height / 2
    const radius = rect.width / 2 - 2
    const dx = clientX - rect.left - cx
    const dy = clientY - rect.top - cy
    let angle = (Math.atan2(dy, dx) * 180) / Math.PI
    if (angle < 0) angle += 360
    const sat = Math.min(1, Math.hypot(dx, dy) / radius)
    updateFromHsv({ h: angle, s: sat, v: hsv.v })
  }

  const pickValue = (clientY: number) => {
    const bar = valBarRef.current
    if (!bar) return
    const rect = bar.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
    updateFromHsv({ ...hsv, v: 1 - ratio })
  }

  const topRgb = hsvToRgb(hsv.h, hsv.s, 1)
  const topHex = rgbToHex(topRgb.r, topRgb.g, topRgb.b)
  const radius = WHEEL_SIZE / 2 - 2
  const rad = (hsv.h * Math.PI) / 180
  const reticleX = 6 + WHEEL_SIZE / 2 + Math.cos(rad) * hsv.s * radius
  const reticleY = 6 + WHEEL_SIZE / 2 + Math.sin(rad) * hsv.s * radius

  return (
    <div
      ref={popoverRef}
      className="ambio-color-wheel"
      role="dialog"
      aria-label={`Custom color for ${target.systemName}`}
      style={{ left: position.left, top: position.top }}
    >
      <div className="ambio-color-wheel__header">
        <span>Custom System Color</span>
        <button type="button" className="ambio-color-wheel__close" aria-label="Close color picker" onClick={cancel}>
          ×
        </button>
      </div>

      <div className="ambio-color-wheel__body">
        <div className="ambio-color-wheel__pickers">
          <div className="ambio-color-wheel__canvas-wrap">
            <canvas
              ref={canvasRef}
              className="ambio-color-wheel__canvas"
              width={WHEEL_SIZE}
              height={WHEEL_SIZE}
              onPointerDown={event => {
                event.currentTarget.setPointerCapture(event.pointerId)
                pickWheel(event.clientX, event.clientY)
              }}
              onPointerMove={event => {
                if (event.buttons & 1) pickWheel(event.clientX, event.clientY)
              }}
            />
            <div className="ambio-color-wheel__reticle" style={{ left: reticleX, top: reticleY }} />
          </div>

          <div className="ambio-color-wheel__val-wrap" title="Brightness">
            <div
              ref={valBarRef}
              className="ambio-color-wheel__val-bar"
              style={{ background: `linear-gradient(to bottom, ${topHex}, #000000)` }}
              onPointerDown={event => {
                event.currentTarget.setPointerCapture(event.pointerId)
                pickValue(event.clientY)
              }}
              onPointerMove={event => {
                if (event.buttons & 1) pickValue(event.clientY)
              }}
            >
              <div className="ambio-color-wheel__val-thumb" style={{ top: `${(1 - hsv.v) * 100}%` }} />
            </div>
          </div>
        </div>

        <div className="ambio-color-wheel__preview">
          <div className="ambio-color-wheel__preview-cell">
            <span className="ambio-color-wheel__preview-chip" style={{ background: currentHex }} />
            <span>Accent</span>
          </div>
          <div className="ambio-color-wheel__preview-cell">
            <span
              className="ambio-color-wheel__preview-chip"
              style={{ background: `color-mix(in srgb, ${currentHex} ${SYSTEM_TINT_PCT}%, #cccdc4)` }}
            />
            <span>15% Folder</span>
          </div>
        </div>

        <div className="ambio-color-wheel__fields">
          <label className="ambio-color-wheel__field">
            <span>Hex</span>
            <input
              type="text"
              maxLength={7}
              spellCheck={false}
              value={hexDraft}
              onChange={event => {
                const value = event.target.value
                setHexDraft(value)
                const parsed = parseHexRgb(value)
                if (!parsed) return
                const nextHsv = rgbToHsv(parsed.r, parsed.g, parsed.b)
                setHsv(nextHsv)
                previewSystemColor(target.systemId, rgbToHex(parsed.r, parsed.g, parsed.b))
              }}
            />
          </label>
          {(['r', 'g', 'b'] as const).map(channel => (
            <label key={channel} className="ambio-color-wheel__field">
              <span>{channel.toUpperCase()}</span>
              <input
                type="number"
                min={0}
                max={255}
                value={currentRgb[channel]}
                onChange={event => {
                  const clamped = Math.max(0, Math.min(255, Number(event.target.value) || 0))
                  const nextRgb = { ...currentRgb, [channel]: clamped }
                  updateFromHsv(rgbToHsv(nextRgb.r, nextRgb.g, nextRgb.b))
                }}
              />
            </label>
          ))}
        </div>

        <div className="ambio-color-wheel__history">
          <div className="ambio-color-wheel__history-head">
            <span>Saved History</span>
            <span>{history.length} / 8</span>
          </div>
          <div className="ambio-color-wheel__history-list">
            {history.length === 0 ? (
              <span className="ambio-color-wheel__history-empty">Custom colors you save appear here.</span>
            ) : history.map(hex => (
              <button
                key={hex}
                type="button"
                className="ambio-color-swatch"
                title={hex}
                aria-label={`Use saved color ${hex}`}
                aria-pressed={currentHex === hex}
                style={{ background: hex }}
                onClick={() => {
                  const parsed = parseHexRgb(hex)
                  if (parsed) updateFromHsv(rgbToHsv(parsed.r, parsed.g, parsed.b))
                }}
              />
            ))}
          </div>
        </div>

        <div className="ambio-color-wheel__actions">
          <button type="button" className="ambio-color-wheel__btn" onClick={cancel}>Cancel</button>
          <button type="button" className="ambio-color-wheel__btn ambio-color-wheel__btn--primary" onClick={applyAndSave}>
            Use &amp; Save
          </button>
        </div>
      </div>
    </div>
  )
}
