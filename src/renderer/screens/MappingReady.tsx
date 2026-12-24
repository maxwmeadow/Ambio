import type { CSSProperties } from 'react'
import type { MappingAttempt } from '../../shared/agentDelivery'

function duration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`
  return minutes % 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${Math.floor(minutes / 60)}h`
}

const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text

/** A system frame on the drawing: an outline with the canvas's header bar. */
function Frame({ x, y, w, h, order, kind }: { x: number; y: number; w: number; h: number; order: number; kind?: 'child' | 'live' }) {
  return (
    <g className="ambio-ready__frame" data-kind={kind} style={{ '--ready-order': order } as CSSProperties}>
      <rect x={x} y={y} width={w} height={h} />
      <rect className="ambio-ready__frame-bar" x={x} y={y} width={w} height={kind === 'child' ? 5 : 8} />
    </g>
  )
}

/**
 * The moment mapping hands over to review: the map unrolls as a blueprint, is
 * struck with a brass check, and the way into Review sits right under it. The
 * drawing is a motif, not the proposal; the systems themselves are Review's to
 * show.
 */
export function MappingReady({ projectName, attempt = null, systemCount = attempt?.systemCount ?? 0, agentLabel, onReview }: {
  projectName: string
  /** The mapping Ambio ran; an agent outside Ambio leaves only its proposal. */
  attempt?: MappingAttempt | null
  systemCount?: number
  agentLabel: string
  onReview: () => void
}) {
  const took = attempt?.submittedAt && attempt.submittedAt > attempt.startedAt
    ? duration(attempt.submittedAt - attempt.startedAt)
    : ''
  const found = systemCount > 0 ? `${systemCount} ${systemCount === 1 ? 'system' : 'systems'} proposed` : 'Map submitted'
  const mappedBy = [agentLabel, took].filter(Boolean).join(', ')

  return (
    <div className="ambio-ready">
      <div className="ambio-ready__sheet">
        <svg viewBox="0 0 520 280" role="img" aria-label={`Architecture map of ${projectName}, checked and ready for review. ${found}.`}>
          <defs>
            <pattern id="ambio-ready-grid" width="13" height="13" patternUnits="userSpaceOnUse">
              <path d="M13 0 V13 M0 13 H13" className="ambio-ready__grid" />
            </pattern>
          </defs>
          <rect className="ambio-ready__paper" x="1" y="1" width="518" height="278" />
          <rect x="1" y="1" width="518" height="278" fill="url(#ambio-ready-grid)" />
          <path className="ambio-ready__fold" d="M174 1 V279 M347 1 V279" />

          <text className="ambio-ready__title" x="20" y="27">ARCHITECTURE MAP</text>
          <text className="ambio-ready__title ambio-ready__title--end" x="500" y="27">{clip(projectName, 30).toUpperCase()}</text>
          <path className="ambio-ready__rule" d="M20 40 H500" />

          <g className="ambio-ready__edges">
            <path pathLength={1} d="M218 84 H262" />
            <path pathLength={1} d="M218 164 H262" />
            <path pathLength={1} d="M317 110 V138" />
            <path pathLength={1} d="M372 84 H412" />
            <path pathLength={1} d="M372 164 H412" />
          </g>

          <Frame x={28} y={58} w={190} h={132} order={0} />
          <Frame x={42} y={84} w={74} h={40} order={1} kind="child" />
          <Frame x={130} y={84} w={74} h={40} order={2} kind="child" />
          <Frame x={42} y={138} w={162} h={38} order={3} kind="child" />
          <Frame x={262} y={58} w={110} h={52} order={4} kind="live" />
          <Frame x={262} y={138} w={110} h={52} order={5} />
          <Frame x={412} y={58} w={80} h={132} order={6} />
          <Frame x={424} y={84} w={56} h={34} order={7} kind="child" />

          <path className="ambio-ready__rule" d="M20 212 H300" />
          <text className="ambio-ready__found" x="20" y="236">{found}</text>
          {mappedBy && <text className="ambio-ready__by" x="20" y="256">{clip(mappedBy, 44)}</text>}

          <g className="ambio-ready__burst">
            <path transform="translate(432 216)" d="M0 -52 V-64 M37 -37 l9 -9 M52 0 h12 M37 37 l9 9 M0 52 v10 M-37 37 l-9 9 M-52 0 h-12 M-37 -37 l-9 -9" />
          </g>
          <g className="ambio-ready__stamp">
            <g transform="translate(432 216) rotate(-12)">
              <circle className="ambio-ready__stamp-wash" r="40" />
              <circle className="ambio-ready__stamp-ring" r="40" />
              <circle className="ambio-ready__stamp-inner" r="30" />
              <path className="ambio-ready__stamp-check" d="M-14 1 l10 12 l19 -26" />
            </g>
          </g>
        </svg>
      </div>

      <h2>Your architecture is ready</h2>
      <p className="ambio-connect__step-copy">
        Review the systems, nesting and file placement before anything becomes part of your map.
      </p>
      <button type="button" className="ambio-connect__review ambio-ready__go" onClick={onReview}>
        Review architecture <span aria-hidden="true">→</span>
      </button>
    </div>
  )
}
