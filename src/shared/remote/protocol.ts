/**
 * The remote protocol shared by the host, the desktop renderer and the phone
 * (docs/REMOTE_AND_MOBILE_PLAN.md §14.1). Code under src/shared/remote runs in
 * Node, Electron and React Native alike, so it imports nothing from Node, the
 * DOM or Electron; portable.test.mjs enforces that.
 *
 * Only the parts the plan has settled are here. The client and host frames
 * arrive with `remote-slice-service`.
 */

export const PROTOCOL_VERSION = 1

/** What a client follows: the attention feed or one conversation. */
export type StreamRef =
  | { kind: 'feed' }
  | { kind: 'conversation'; workspaceId: string; conversationId: string }

/** A Secure Enclave signature over the canonical request, for consequential commands. */
export interface PresenceProof {
  keyId: string
  signedAt: number
  signature: string
}

export type ErrorCode =
  | 'forbidden'
  | 'ceiling'
  | 'not-found'
  | 'conflict'
  | 'unavailable'
  | 'invalid'
  | 'version'
  | 'rate-limited'
  | 'presence-required'
