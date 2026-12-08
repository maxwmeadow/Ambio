import type { Locator, Page } from '@playwright/test'

export function contrast(fg: string, bg: string): number {
  const luminance = (color: string) => {
    const [r, g, b] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(value => {
      const channel = Number(value) / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [lighter, darker] = [luminance(fg), luminance(bg)].sort((a, b) => b - a)
  return (lighter + 0.05) / (darker + 0.05)
}

export async function paintContrast(ink: Locator, surface: Locator = ink, property = 'color', pseudo?: string): Promise<number> {
  const [foreground, background] = await Promise.all([
    ink.evaluate((element, [property, pseudo]) => getComputedStyle(element, pseudo).getPropertyValue(property), [property, pseudo] as const),
    surface.evaluate(element => getComputedStyle(element).backgroundColor),
  ])
  return contrast(foreground, background)
}

/** Electron page zoom scales the rendered screenshot, but locator boxes stay in page CSS pixels. */
export async function captureZoomedControl(page: Page, locator: Locator, path: string): Promise<void> {
  await locator.scrollIntoViewIfNeeded()
  const [box, zoom] = await Promise.all([
    locator.boundingBox(),
    page.evaluate(async () => (await window.ambio.getSettings()).uiZoom),
  ])
  const viewport = page.viewportSize()
  if (!box || !viewport) throw new Error('A visible control and a fixed viewport are required for the screenshot')
  const x = Math.max(0, Math.floor(box.x * zoom))
  const y = Math.max(0, Math.floor(box.y * zoom))
  const right = Math.min(viewport.width, Math.ceil((box.x + box.width) * zoom))
  const bottom = Math.min(viewport.height, Math.ceil((box.y + box.height) * zoom))
  await page.screenshot({ path, animations: 'disabled', clip: { x, y, width: right - x, height: bottom - y } })
}
