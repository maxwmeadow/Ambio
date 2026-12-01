export const CODEX_CLIENT_INFO = { name: 'ambio', title: 'Ambio', version: '0.1.0' }

/** The native App Server reports typed errors. Exec only supplies a message. */
export function codexAuthError(error: any): boolean {
  const info = error?.codexErrorInfo ?? error?.data?.codexErrorInfo
  return info === 'unauthorized' || error?.code === 401 ||
    info?.httpConnectionFailed?.httpStatusCode === 401 ||
    info?.responseStreamConnectionFailed?.httpStatusCode === 401 ||
    info?.responseTooManyFailedAttempts?.httpStatusCode === 401 ||
    info?.responseStreamDisconnected?.httpStatusCode === 401
}

export const CODEX_SIGN_IN_MESSAGE = 'Sign in to Codex and try again.'

/**
 * Codex's own word that the plan is spent (codexErrorInfo usageLimitExceeded,
 * or an HTTP 429 inside it), as Ambio's shared failure (AGENT_TEAMS_PLAN §6.1).
 */
export function codexUsageFailure(error: any): import('../src/shared/agentFailure.ts').AgentFailure | undefined {
  const info = error?.codexErrorInfo ?? error?.data?.codexErrorInfo
  const code = typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info)[0] : undefined
  const status = info && typeof info === 'object' ? Object.values(info as Record<string, any>)[0]?.httpStatusCode : undefined
  if (code !== 'usageLimitExceeded' && status !== 429) return undefined
  return { class: 'usage_limit', message: 'Codex is out of usage.', retryable: true }
}
