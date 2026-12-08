import type { DbSystem } from '../../shared/types'

/**
 * Depth accents for systems without a custom color (or without a colored ancestor).
 * Darkened teal/amber/sage/rose so each reads against the parchment board.
 */
export const SYSTEM_PALETTE = ['#3c7d76', '#a06a34', '#5a7d4f', '#8a5a67'] as const

export const CURATED_SYSTEM_COLORS = [
  { label: 'Slate Blue', hex: '#3b6ea5' },
  { label: 'Teal', hex: '#3c7d76' },
  { label: 'Sage', hex: '#5a7d4f' },
  { label: 'Amber', hex: '#a06a34' },
  { label: 'Terracotta', hex: '#b0513c' },
  { label: 'Rose', hex: '#8a5a67' },
  { label: 'Indigo', hex: '#5b58b0' },
  { label: 'Slate', hex: '#58656b' },
] as const

export const SYSTEM_TINT_PCT = 15
export const MAX_COLOR_HISTORY = 8
const HISTORY_STORAGE_KEY = 'ambio:system-color-history'

export interface ResolvedSystemColor {
  color: string
  colorRgb: string
  hasCustomTint: boolean
  inherited: boolean
  tintPercent: number
}

export function normalizeHexColor(raw: string | null | undefined): string | null {
  if (!raw) return null
  const clean = raw.trim().replace(/^#/, '')
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    const expanded = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
    return `#${expanded.toLowerCase()}`
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return `#${clean.toLowerCase()}`
  }
  return null
}

/** Keep the authored hue for paint while lifting dark accents off dark stock. */
export function canvasAccentInk(color: string): string {
  if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) return color
  return `light-dark(${color}, oklch(from ${color} max(l, 0.73) min(c, 0.1) h))`
}

export function parseHexRgb(hex: string): { r: number; g: number; b: number } | null {
  const normalized = normalizeHexColor(hex)
  if (!normalized) return null
  const body = normalized.slice(1)
  return {
    r: Number.parseInt(body.slice(0, 2), 16),
    g: Number.parseInt(body.slice(2, 4), 16),
    b: Number.parseInt(body.slice(4, 6), 16),
  }
}

export function hexToRgb(hex: string): string {
  const rgb = parseHexRgb(hex)
  if (!rgb) return '95, 107, 104'
  return `${rgb.r}, ${rgb.g}, ${rgb.b}`
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (value: number) => Math.max(0, Math.min(255, Math.round(value)))
  return `#${[clampByte(r), clampByte(g), clampByte(b)]
    .map(n => n.toString(16).padStart(2, '0'))
    .join('')}`
}

export function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const hue = ((h % 360) + 360) % 360
  const sat = Math.max(0, Math.min(1, s))
  const val = Math.max(0, Math.min(1, v))
  const c = val * sat
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = val - c
  let r1 = 0, g1 = 0, b1 = 0
  if (hue < 60) { r1 = c; g1 = x }
  else if (hue < 120) { r1 = x; g1 = c }
  else if (hue < 180) { g1 = c; b1 = x }
  else if (hue < 240) { g1 = x; b1 = c }
  else if (hue < 300) { r1 = x; b1 = c }
  else { r1 = c; b1 = x }
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  }
}

export function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const r1 = Math.max(0, Math.min(255, r)) / 255
  const g1 = Math.max(0, Math.min(255, g)) / 255
  const b1 = Math.max(0, Math.min(255, b)) / 255
  const max = Math.max(r1, g1, b1)
  const min = Math.min(r1, g1, b1)
  const delta = max - min
  let h = 0
  if (delta !== 0) {
    if (max === r1) h = 60 * (((g1 - b1) / delta) % 6)
    else if (max === g1) h = 60 * ((b1 - r1) / delta + 2)
    else h = 60 * ((r1 - g1) / delta + 4)
  }
  if (h < 0) h += 360
  return { h, s: max === 0 ? 0 : delta / max, v: max }
}

/**
 * Resolve a system's display color:
 * - Explicit `system.color` uses a 15% folder tint.
 * - Uncolored children inherit the nearest colored ancestor's hue stepped darker (+7% per level, max 26%).
 * - Systems with no custom color anywhere in their lineage fall back to `SYSTEM_PALETTE[depth % 4]` with 0% tint.
 */
export function resolveSystemColor(
  systemId: string,
  systemsById: ReadonlyMap<string, Pick<DbSystem, 'id' | 'parentId' | 'color'>>,
  depth: number,
): ResolvedSystemColor {
  const self = systemsById.get(systemId)
  const ownColor = normalizeHexColor(self?.color)
  if (ownColor) {
    return {
      color: ownColor,
      colorRgb: hexToRgb(ownColor),
      hasCustomTint: true,
      inherited: false,
      tintPercent: SYSTEM_TINT_PCT,
    }
  }

  let steps = 0
  let currentParentId = self?.parentId ?? null
  const visited = new Set<string>([systemId])
  while (currentParentId && !visited.has(currentParentId)) {
    visited.add(currentParentId)
    steps += 1
    const ancestor = systemsById.get(currentParentId)
    if (!ancestor) break
    const ancestorColor = normalizeHexColor(ancestor.color)
    if (ancestorColor) {
      return {
        color: ancestorColor,
        colorRgb: hexToRgb(ancestorColor),
        hasCustomTint: true,
        inherited: true,
        tintPercent: Math.min(26, SYSTEM_TINT_PCT + steps * 7),
      }
    }
    currentParentId = ancestor.parentId
  }

  const fallback = SYSTEM_PALETTE[Math.max(0, depth) % SYSTEM_PALETTE.length]
  return {
    color: fallback,
    colorRgb: hexToRgb(fallback),
    hasCustomTint: false,
    inherited: false,
    tintPercent: 0,
  }
}

export function loadColorHistory(): string[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const result: string[] = []
    for (const item of parsed) {
      if (typeof item !== 'string') continue
      const hex = normalizeHexColor(item)
      if (!hex || seen.has(hex)) continue
      seen.add(hex)
      result.push(hex)
      if (result.length >= MAX_COLOR_HISTORY) break
    }
    return result
  } catch {
    return []
  }
}

export function rememberCustomColor(rawHex: string): string[] {
  const hex = normalizeHexColor(rawHex)
  const current = loadColorHistory()
  if (!hex) return current
  if (CURATED_SYSTEM_COLORS.some(swatch => swatch.hex === hex)) return current
  const next = [hex, ...current.filter(entry => entry !== hex)].slice(0, MAX_COLOR_HISTORY)
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next))
    }
  } catch { /* retained in memory for this session */ }
  return next
}
