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
import { CONNECTOR_MARKS, MONOCHROME_MARKS, type ConnectorMark } from './connectorMarks'

const marks: Record<ConnectorMark, string> = { claude, claudeCode, codex, copilot, antigravity, cursor, devin, windsurf, jetbrains, zed, meta, grok }

/**
 * A client's product mark. `onDark` is for dark chrome: Ambio's own mark is
 * reversed and black marks are drawn light (`data-mono`).
 */
/** Whether Ambio has a logo for this client. */
export function hasConnectorLogo(clientId: string): boolean {
  return clientId === 'chat-setup' || clientId === 'ambio-chat' || clientId.startsWith('chat:') || !!(CONNECTOR_MARKS as Record<string, ConnectorMark | undefined>)[clientId]
}

export function ConnectorLogo({ clientId, className = 'ambio-choose__logo', onDark = false }: { clientId: string; className?: string; onDark?: boolean }) {
  const mark = (CONNECTOR_MARKS as Record<string, ConnectorMark | undefined>)[clientId]
  const isAmbio = clientId === 'chat-setup' || clientId === 'ambio-chat' || clientId.startsWith('chat:')
  const src = isAmbio ? (onDark ? ambioReversed : ambio) : mark && marks[mark]
  const mono = onDark && !!mark && MONOCHROME_MARKS.has(mark) || undefined
  return src
    ? <img className={className} src={src} alt="" aria-hidden="true" draggable={false} data-mono={mono} />
    : <span className={className} aria-hidden="true">◇</span>
}
