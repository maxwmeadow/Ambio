import type { AmbioHighlightLanguage } from './shikiBundle.ts'
import { tokenizeSourceColors, type SourceTokenColors } from './sourceTokenColors.ts'

export interface ColorRequest {
  id: number
  text: string
  language: AmbioHighlightLanguage
}

export interface ColorResponse {
  id: number
  colors: SourceTokenColors | null
}

self.onmessage = async ({ data }: MessageEvent<ColorRequest>) => {
  const { id, text, language } = data
  const colors = await tokenizeSourceColors(text, language).catch(() => null)
  const result: ColorResponse = { id, colors }
  self.postMessage(result, colors ? { transfer: [colors.ranges.buffer] } : undefined)
}
