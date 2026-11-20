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
