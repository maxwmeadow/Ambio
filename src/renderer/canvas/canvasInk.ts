/**
 * Authored colours as the canvas paints them. A system's colour is chosen and
 * stored once, as a hex that reads on the parchment Floor. On the charcoal
 * Floor the same hex is too dark to see, so the canvas lifts it toward white
 * in OKLab, which keeps its hue and lightens it evenly. Both values travel as
 * one CSS colour (light-dark()), so a theme change repaints without a render.
 */
export function canvasHue(color: string): string {
  if (!color.startsWith('#')) return color
  return `light-dark(${color}, color-mix(in oklab, ${color} 55%, #ffffff))`
}

/**
 * A system frame's fill: its depth stock, washed with its own colour. The
 * wash uses the colour as authored, not lifted, so on the charcoal Floor a
 * frame stays darker than the cards it holds and deeper frames do not glow.
 * It is scaled by `--system-tint-gain` (global.css), because a dark frame
 * needs more of a hue than a parchment one for the hue to read.
 */
export function systemFill(color: string, percent: number, base: string): string {
  if (percent <= 0) return base
  return `color-mix(in srgb, ${color} calc(${percent}% * var(--system-tint-gain, 1)), ${base})`
}
