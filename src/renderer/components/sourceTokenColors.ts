import { codeToTokensBase, type AmbioHighlightLanguage } from './shikiBundle.ts'
import { MAX_HIGHLIGHT_LENGTH } from './sourceHighlighting.ts'

// Bound the work and result size for unusually large or generated files.
const MAX_RANGES = 120_000
const bracketColors = ['#FFD700', '#DA70D6', '#179FFF']
const closingFor: Record<string, string | undefined> = { '(': ')', '[': ']', '{': '}' }
const prose = new Set<AmbioHighlightLanguage>(['markdown', 'mdx', 'rst', 'asciidoc'])

export interface SourceTokenColors {
  /** Consecutive triples of UTF-16 start, end, and index into styles. */
  ranges: Uint32Array<ArrayBuffer>
  styles: string[]
}

export async function tokenizeSourceColors(text: string, lang: AmbioHighlightLanguage): Promise<SourceTokenColors | null> {
  if (text.length > MAX_HIGHLIGHT_LENGTH) return null
  const lines = await codeToTokensBase(text, {
    lang, theme: 'dark-modern', includeExplanation: 'tokenType',
    tokenizeMaxLineLength: 20_000, tokenizeTimeLimit: 100,
  })
  const ranges: number[] = []
  const styles: string[] = []
  const styleIds = new Map<string, number>()
  const brackets: string[] = []
  const colorBrackets = !prose.has(lang)

  const add = (from: number, to: number, color: string, font: number) => {
    if (from >= to || (!color && !font)) return
    const key = `${color}/${font}`
    let styleId = styleIds.get(key)
    if (styleId === undefined) {
      styleId = styles.length
      styleIds.set(key, styleId)
      const decorations = [font & 4 ? 'underline' : '', font & 8 ? 'line-through' : ''].filter(Boolean)
      styles.push([
        color && `color:${color}`,
        font & 1 ? 'font-style:italic' : '',
        font & 2 ? 'font-weight:bold' : '',
        decorations.length && `text-decoration:${decorations.join(' ')}`,
      ].filter(Boolean).join(';'))
    }
    const end = ranges.length
    if (end && ranges[end - 1] === styleId && ranges[end - 2] === from) ranges[end - 2] = to
    else ranges.push(from, to, styleId)
  }

  for (const line of lines) {
    for (const token of line) {
      const { content, offset, color = '' } = token
      const font = Math.max(0, token.fontStyle ?? 0)
      let start = 0
      // Shiki classifies comments, strings and regex literals separately from code.
      if (colorBrackets && token.type === 0) {
        for (const match of content.matchAll(/[()[\]{}]/g)) {
          const at = match.index
          const closer = closingFor[match[0]]
          if (!closer && brackets.at(-1) !== match[0]) continue
          if (!closer) brackets.pop()
          const depth = brackets.length
          if (closer) brackets.push(closer)
          add(offset + start, offset + at, color, font)
          add(offset + at, offset + at + 1, bracketColors[depth % bracketColors.length], font)
          start = at + 1
        }
      }
      add(offset + start, offset + content.length, color, font)
    }
    if (ranges.length > MAX_RANGES * 3) return null
  }
  return { ranges: Uint32Array.from(ranges), styles }
}
