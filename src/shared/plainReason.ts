/**
 * Why something failed, in words a person can use.
 *
 * Errors reach the window wrapped: a request that never connected is
 * "TypeError: Failed to fetch", one through the main process starts with
 * "Error invoking remote method", and the daemon answers with JSON. None of
 * that helps the person reading it, so it is taken off once, here, before
 * any of it is shown. Nothing left to say is nothing said.
 */
const NOT_CONNECTED = /^(failed to fetch|fetch failed|load failed|networkerror\b.*|network request failed)\.?$/i

export const NOT_CONNECTED_REASON = 'Ambio wasn’t connected to your map. Try again in a moment.'

export function plainReason(cause: unknown): string | undefined {
  let text = (cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : cause == null ? '' : String(cause)).trim()
  text = text.replace(/^Error invoking remote method '[^']+':\s*/, '')
  while (/^(?:[A-Z]\w*)?Error:\s*/.test(text)) text = text.replace(/^(?:[A-Z]\w*)?Error:\s*/, '')
  if (text.startsWith('{')) {
    try {
      const { error } = JSON.parse(text) as { error?: unknown }
      if (typeof error === 'string') text = error.trim()
    } catch { /* it only looked like JSON */ }
  }
  if (!text || text === '[object Object]') return undefined
  if (NOT_CONNECTED.test(text)) return NOT_CONNECTED_REASON
  return text[0].toUpperCase() + text.slice(1)
}
