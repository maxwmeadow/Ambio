import { createBundledHighlighter, createSingletonShorthands } from 'shiki/core'
import { createOnigurumaEngine } from 'shiki/engine/oniguruma'
import { darkModernTheme } from './darkModernTheme.ts'

const langs = {
  typescript: () => import('@shikijs/langs/typescript'),
  tsx: () => import('@shikijs/langs/tsx'),
  javascript: () => import('@shikijs/langs/javascript'),
  jsx: () => import('@shikijs/langs/jsx'),
  python: () => import('@shikijs/langs/python'),
  go: () => import('@shikijs/langs/go'),
  rust: () => import('@shikijs/langs/rust'),
  csharp: () => import('@shikijs/langs/csharp'),
  c: () => import('@shikijs/langs/c'),
  cpp: () => import('@shikijs/langs/cpp'),
  ruby: () => import('@shikijs/langs/ruby'),
  java: () => import('@shikijs/langs/java'),
  css: () => import('@shikijs/langs/css'),
  scss: () => import('@shikijs/langs/scss'),
  sass: () => import('@shikijs/langs/sass'),
  less: () => import('@shikijs/langs/less'),
  kotlin: () => import('@shikijs/langs/kotlin'),
  swift: () => import('@shikijs/langs/swift'),
  php: () => import('@shikijs/langs/php'),
  scala: () => import('@shikijs/langs/scala'),
  groovy: () => import('@shikijs/langs/groovy'),
  lua: () => import('@shikijs/langs/lua'),
  shellscript: () => import('@shikijs/langs/shellscript'),
  elixir: () => import('@shikijs/langs/elixir'),
  markdown: () => import('@shikijs/langs/markdown'),
  mdx: () => import('@shikijs/langs/mdx'),
  rst: () => import('@shikijs/langs/rst'),
  asciidoc: () => import('@shikijs/langs/asciidoc'),
}

export type AmbioHighlightLanguage = keyof typeof langs

const createAmbioHighlighter = createBundledHighlighter({
  langs,
  themes: {
    'dark-modern': darkModernTheme,
  },
  engine: () => createOnigurumaEngine(import('shiki/wasm')),
})

export const { codeToTokens, codeToTokensBase } = createSingletonShorthands(createAmbioHighlighter)
