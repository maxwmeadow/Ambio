/**
 * The nearest place on the screen's own pixels to `value`, given where the
 * layer it is measured from starts. Between two pixels, words and logos on a
 * layer of their own are smeared over both.
 */
export function onPixel(value: number, origin = 0, density = globalThis.devicePixelRatio || 1): number {
  return Math.round((value + origin) * density) / density - origin
}
