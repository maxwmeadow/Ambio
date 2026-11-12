import type { AmbioHighlightLanguage } from './shikiBundle.ts'

export const MAX_HIGHLIGHT_LENGTH = 1_000_000

export interface SyntaxToken {
  content: string
  color?: string
  bgColor?: string
  fontStyle?: number
}

export interface HighlightedSource {
  tokens: SyntaxToken[][]
  foreground?: string
  background?: string
}

const LANGUAGE_ALIASES: Readonly<Record<string, AmbioHighlightLanguage | undefined>> = {
  typescript: 'typescript', javascript: 'javascript', python: 'python', rust: 'rust',
  csharp: 'csharp', cpp: 'cpp', ruby: 'ruby', kotlin: 'kotlin', swift: 'swift',
  scala: 'scala', groovy: 'groovy', shellscript: 'shellscript', elixir: 'elixir',
  markdown: 'markdown', asciidoc: 'asciidoc', sh: 'shellscript', bash: 'shellscript', shell: 'shellscript',
  'c#': 'csharp',
  'c++': 'cpp',
}

const EXTENSION_LANGUAGES: Readonly<Record<string, AmbioHighlightLanguage | undefined>> = {
  ts: 'typescript', tsx: 'tsx', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  py: 'python', go: 'go', rs: 'rust', cs: 'csharp', c: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp',
  h: 'c', hpp: 'cpp', hxx: 'cpp', hh: 'cpp', 'c++': 'cpp', rb: 'ruby', java: 'java',
  css: 'css', scss: 'scss', sass: 'sass', less: 'less',
  kt: 'kotlin', kts: 'kotlin', swift: 'swift', php: 'php', scala: 'scala', sc: 'scala',
  groovy: 'groovy', lua: 'lua', sh: 'shellscript', bash: 'shellscript', ex: 'elixir', exs: 'elixir',
  md: 'markdown', mdx: 'mdx', rst: 'rst', adoc: 'asciidoc',
}

export function sourceGrammarFor(path: string, language = ''): AmbioHighlightLanguage | null {
  const extension = path.toLowerCase().match(/\.([^.\\/]+)$/)?.[1] ?? ''
  const name = language.trim().toLowerCase()
  return (Object.hasOwn(EXTENSION_LANGUAGES, extension) ? EXTENSION_LANGUAGES[extension] : undefined)
    ?? (Object.hasOwn(LANGUAGE_ALIASES, name) ? LANGUAGE_ALIASES[name] : undefined)
    ?? (Object.hasOwn(EXTENSION_LANGUAGES, name) ? EXTENSION_LANGUAGES[name] : undefined)
    ?? null
}

/**
 * Shiki's singleton shorthand lazily imports and caches the requested TextMate
 * grammar and theme. Keeping this behind a dynamic import also leaves the
 * highlighter out of Ambio's initial renderer chunk.
 */
export async function highlightSource(content: string, language: string, path: string): Promise<HighlightedSource> {
  const lang = sourceGrammarFor(path, language)
  if (!lang) {
    return { tokens: content.split(/\r?\n/).map(line => [{ content: line }]) }
  }
  const { codeToTokens } = await import('./shikiBundle.ts')
  const result = await codeToTokens(content, {
    lang,
    theme: 'dark-modern',
    tokenizeMaxLineLength: 20_000,
  })
  return {
    tokens: result.tokens,
    foreground: result.fg,
    background: result.bg,
  }
}
