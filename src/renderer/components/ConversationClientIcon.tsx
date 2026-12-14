import { APP_CLIENTS, CLI_CLIENTS, currentClientId, type DeliveryHost, type DeliveryRun } from '../../shared/agentDelivery'
import { AMBIO_CHAT_CLIENT, type TeamSession } from '../../shared/agentTeams'
import type { AgentAction } from '../../shared/types'
import { agentIdentity } from '../canvas/agentCursors'
import type { CanvasMessage } from '../store/sheetStore'
import { ConnectorLogo } from './ConnectorLogo'
import { hasConnectorLogo, isAmbioClientId } from './connectorMarks'
import { turnActions } from './outsideAgentActivity'
import { BADGE_SIZE, MAX_VISUAL_SLICES, diagonalSlices, diagonalSlashes } from '../../shared/clientBadge'
export { diagonalSlices, diagonalSlashes, type ClientSlice, type SlashLine } from '../../shared/clientBadge'

/** Resolve any client id or agent display label into a canonical icon id. */
export function normalizeClientIconId(raw: string | undefined, hosts: readonly Pick<DeliveryHost, 'id' | 'label'>[] = []): string {
  const value = (raw ?? '').trim()
  if (!value) return ''
  const current = currentClientId(value)
  if (current === '@chat' || current === AMBIO_CHAT_CLIENT) return AMBIO_CHAT_CLIENT
  if (isAmbioClientId(current) || hasConnectorLogo(current)) return current
  if (/^ambio\b/i.test(current)) return AMBIO_CHAT_CLIENT
  const matchedHost = hosts.find(host => host.id === current || host.label === current)
  if (matchedHost && (isAmbioClientId(matchedHost.id) || hasConnectorLogo(matchedHost.id))) return matchedHost.id
  const identity = agentIdentity(current).id
  if (isAmbioClientId(identity) || hasConnectorLogo(identity)) return identity
  return current
}

/** Human-readable client label for tooltips and accessible labels. */
export function clientDisplayName(clientId: string, hosts: readonly Pick<DeliveryHost, 'id' | 'label'>[] = [], tutorial = false): string {
  if (tutorial && clientId === 'tutorial') return 'Tutorial'
  if (isAmbioClientId(clientId)) return 'Ambio chat'
  return hosts.find(host => host.id === clientId)?.label
    ?? CLI_CLIENTS.find(client => client.id === clientId)?.label
    ?? APP_CLIENTS.find(client => client.id === clientId)?.label
    ?? agentIdentity(clientId).name
}

/**
 * Distinct clients used in the open conversation, in chronological order.
 * Before any turn is sent, falls back to the currently selected client.
 */
export function conversationClients({
  tutorial = false,
  hasChatTurns = false,
  turns,
  latestRun,
  launching,
  agentActions = [],
  ledSession,
  teamClients = [],
  selectedHostId,
  hosts = [],
}: {
  tutorial?: boolean
  hasChatTurns?: boolean
  turns: readonly CanvasMessage[]
  latestRun: (messageId: string) => DeliveryRun | undefined
  launching?: { message: CanvasMessage; hostId: string } | null
  agentActions?: readonly AgentAction[]
  ledSession?: TeamSession
  /** The team leading (or about to lead) the conversation: its clients join the split. */
  teamClients?: readonly string[]
  selectedHostId?: string
  hosts?: readonly Pick<DeliveryHost, 'id' | 'label'>[]
}): string[] {
  if (tutorial) return ['tutorial']
  const used: string[] = []
  const push = (raw: string | undefined) => {
    const id = normalizeClientIconId(raw, hosts)
    if (id && !used.includes(id)) used.push(id)
  }
  if (hasChatTurns) push(AMBIO_CHAT_CLIENT)
  for (const message of turns) {
    const run = latestRun(message.id)
    const opening = launching?.message.id === message.id ? launching : undefined
    const outside = !run && !opening
      ? turnActions(agentActions, (message.sessions ?? []).map(session => session.id)).at(-1)?.agent
      : undefined
    push(run?.hostId ?? opening?.hostId ?? message.reply?.agent ?? message.agent ?? message.sessions?.at(-1)?.agent ?? outside)
  }
  if (ledSession) {
    for (const task of ledSession.tasks) {
      for (const attempt of task.attempts) push(attempt.member.client)
    }
  }
  for (const client of teamClients) push(client)
  if (used.length > 0) return used
  const selected = normalizeClientIconId(selectedHostId, hosts)
  return selected ? [selected] : []
}

/**
 * Top-left client badge for the Message Agent sidebar header. Shows the single
 * client's logo, or splits diagonally with `/` slashes when multiple clients
 * have been used in the conversation.
 */
export function ConversationClientIcon({
  clients,
  hosts = [],
  tutorial = false,
}: {
  clients: readonly string[]
  hosts?: readonly Pick<DeliveryHost, 'id' | 'label'>[]
  tutorial?: boolean
}) {
  const names = clients.map(id => clientDisplayName(id, hosts, tutorial))
  const label = names.length > 1
    ? `Clients used: ${names.join(', ')}`
    : names[0] || 'Ambio agent'
  const shown = clients.length > MAX_VISUAL_SLICES ? clients.slice(-MAX_VISUAL_SLICES) : clients
  if (shown.length <= 1) {
    const clientId = shown[0] ?? AMBIO_CHAT_CLIENT
    return (
      <span className="ambio-inbox__brand" title={label} aria-label={label}>
        <ConnectorLogo clientId={clientId} className="ambio-inbox__brand-logo" onDark />
      </span>
    )
  }
  return (
    <span className="ambio-inbox__brand" data-split={shown.length} title={label} aria-label={label}>
      <SplitClientLogos clients={shown} onDark />
    </span>
  )
}

/**
 * Logos split diagonally with `/` slashes, filling a positioned square of
 * `size` px: the conversation badge, and a team's mark in the agent menus.
 */
export function SplitClientLogos({ clients, size = BADGE_SIZE, onDark = false }: {
  clients: readonly string[]
  size?: number
  onDark?: boolean
}) {
  const shown = clients.length > MAX_VISUAL_SLICES ? clients.slice(-MAX_VISUAL_SLICES) : clients
  const slices = diagonalSlices(shown.length)
  const slashes = diagonalSlashes(shown.length)
  const scale = size / BADGE_SIZE
  const tone = onDark ? '' : ' ambio-split-logo--light'
  return (
    <>
      {shown.map((clientId, index) => {
        const slice = slices[index]
        const logoSize = Math.max(6, Math.round(slice.sizePx * scale))
        return (
          <span
            key={`${clientId}:${index}`}
            className={`ambio-inbox__brand-slice${index % 2 === 1 ? ' ambio-inbox__brand-slice--alt' : ''}${tone}`}
            style={{ clipPath: slice.clipPath }}
          >
            <span
              className="ambio-inbox__brand-slice-logo"
              style={{
                left: `${slice.xPct}%`,
                top: `${slice.yPct}%`,
                width: `${logoSize}px`,
                height: `${logoSize}px`,
              }}
            >
              <ConnectorLogo clientId={clientId} className="ambio-inbox__brand-logo" onDark={onDark} />
            </span>
          </span>
        )
      })}
      <svg className="ambio-inbox__brand-slashes" viewBox={`0 0 ${BADGE_SIZE} ${BADGE_SIZE}`} aria-hidden="true">
        {slashes.map((line, index) => (
          <g key={index}>
            {onDark && <line x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} stroke="#161f1c" strokeWidth="2.4" strokeLinecap="square" />}
            <line x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} stroke={onDark ? '#6e9183' : '#7d8f86'} strokeWidth={onDark ? 1 : 1.6} strokeLinecap="square" />
          </g>
        ))}
      </svg>
    </>
  )
}
