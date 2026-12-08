import claude from '../assets/connectors/claude.svg'
import claudeCode from '../assets/connectors/claudecode.svg'
import codex from '../assets/connectors/codex.svg'
import copilot from '../assets/connectors/githubcopilot.svg'
import antigravity from '../assets/connectors/antigravity.svg'
import cursor from '../assets/connectors/cursor.svg'
import devin from '../assets/connectors/devin.svg'
import windsurf from '../assets/connectors/windsurf.svg'
import jetbrains from '../assets/connectors/jetbrains.svg'
import zed from '../assets/connectors/zedindustries.svg'
import meta from '../assets/connectors/meta.svg'
import grok from '../assets/connectors/grok.svg'
import ambio from '../assets/branding/mark.svg'
import ambioReversed from '../assets/branding/mark-reversed.svg'
import { CONNECTOR_MARKS, MONOCHROME_MARKS, isAmbioClientId, type ConnectorMark } from './connectorMarks'

const marks: Record<ConnectorMark, string> = { claude, claudeCode, codex, copilot, antigravity, cursor, devin, windsurf, jetbrains, zed, meta, grok }

const preloadedImages: HTMLImageElement[] = []

/** Pre-warm and decode all bundled connector logos before setup screens mount. */
export function preloadConnectorLogos(): void {
  if (typeof Image === 'undefined' || preloadedImages.length > 0) return
  for (const src of new Set([ambio, ambioReversed, ...Object.values(marks)])) {
    const img = new Image()
    img.decoding = 'sync'
    img.src = src
    void img.decode?.().catch(() => {})
    preloadedImages.push(img)
  }
}

preloadConnectorLogos()

/**
 * A client's product mark. It follows the theme by itself: in dark mode
 * Ambio's own mark is reversed and black marks (`data-mono`) are drawn light
 * (appearance.css). `onDark` is for dark chrome inside the light theme, such
 * as the inbox's brand tile, which wants the dark treatment either way.
 */
export function ConnectorLogo({ clientId, className = 'ambio-choose__logo', onDark = false }: { clientId: string; className?: string; onDark?: boolean }) {
  const mark = (CONNECTOR_MARKS as Record<string, ConnectorMark | undefined>)[clientId]
  const ambioMark = isAmbioClientId(clientId)
  const src = ambioMark ? (onDark ? ambioReversed : ambio) : mark && marks[mark]
  if (!src) return <span className={className} aria-hidden="true">◇</span>
  const mono = !!mark && MONOCHROME_MARKS.has(mark) || undefined
  const img = <img className={className} src={src} alt="" aria-hidden="true" draggable={false} decoding="sync" loading="eager" data-mono={mono} data-on-dark={onDark || undefined} />
  if (!ambioMark || onDark) return img
  return <picture className="ambio-connector-logo"><source media="(prefers-color-scheme: dark)" srcSet={ambioReversed} />{img}</picture>
}
