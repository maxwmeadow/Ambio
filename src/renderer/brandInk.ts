/**
 * A brand's mark as Ambio paints it. Brands publish one colour, and many of
 * them (Vercel, GitHub, Render, Kafka, Rust) publish black, which disappears
 * on dark stock. The registry may carry a `darkColor`; without one the colour
 * is lifted toward white just far enough to read on the lightest dark surface
 * a mark sits on (canvas cards). Brands that already read keep their colour.
 * Both values travel as one CSS colour (light-dark()), so a theme change
 * repaints without a render.
 */
export type BrandColor = { color: string; darkColor?: string }

/** The lightest dark-theme stock a brand mark is drawn on (global.css cards). */
const DARK_BACKDROP = '#3a3a3e'
/** WCAG non-text contrast: a mark must separate from its stock by 3:1. */
const MIN_CONTRAST = 3

export function brandInk(brand: BrandColor): string {
  const dark = brand.darkColor ?? liftForDark(brand.color)
  return dark === brand.color ? brand.color : `light-dark(${brand.color}, ${dark})`
}

/** The colour mixed toward white until it reaches MIN_CONTRAST on dark stock. */
export function liftForDark(color: string): string {
  const rgb = parseHex(color)
  if (!rgb) return color
  const backdrop = luminance(parseHex(DARK_BACKDROP)!)
  for (let step = 0; step <= 20; step++) {
    const t = step / 20
    const mixed = rgb.map(channel => Math.round(channel + (255 - channel) * t)) as Rgb
    if (contrast(luminance(mixed), backdrop) >= MIN_CONTRAST) return step === 0 ? color : toHex(mixed)
  }
  return '#ffffff'
}

type Rgb = [number, number, number]

function parseHex(color: string): Rgb | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!match) return null
  const hex = match[1].length === 3 ? [...match[1]].map(c => c + c).join('') : match[1]
  return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)) as Rgb
}

function luminance([r, g, b]: Rgb): number {
  const linear = (channel: number) => {
    const c = channel / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map(channel => channel.toString(16).padStart(2, '0')).join('')}`
}
