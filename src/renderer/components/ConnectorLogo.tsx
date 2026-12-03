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
 * A client's product mark. `onDark` is for dark chrome: Ambio's own mark is
 * reversed and black marks are drawn light (`data-mono`).
 */
export function ConnectorLogo({ clientId, className = 'ambio-choose__logo', onDark = false }: { clientId: string; className?: string; onDark?: boolean }) {
  const mark = (CONNECTOR_MARKS as Record<string, ConnectorMark | undefined>)[clientId]
  const src = isAmbioClientId(clientId) ? (onDark ? ambioReversed : ambio) : mark && marks[mark]
  const mono = onDark && !!mark && MONOCHROME_MARKS.has(mark) || undefined
  return src
    ? <img className={className} src={src} alt="" aria-hidden="true" draggable={false} decoding="sync" loading="eager" data-mono={mono} />
    : <span className={className} aria-hidden="true">◇</span>
}
