export const DICTATION_SAMPLE_RATE = 16_000
/** The most audio decoded at once, inside Whisper's 30 second window. Recordings have no limit. */
export const DICTATION_MAX_SAMPLES = DICTATION_SAMPLE_RATE * 28
export const DICTATION_MAX_HINT_LENGTH = 240

export interface DictationBridge {
  /** Opens a session, which lasts until `cancel`. */
  begin(id: string): Promise<void>
  captured(id: string): Promise<void>
  preview(id: string, samples: Int16Array, vocabulary: string): Promise<string>
  transcribe(id: string, samples: Int16Array, vocabulary: string): Promise<string>
  cancel(id: string): Promise<void>
}

/** Where dictation goes in a draft: the selection when it started, against the draft it was taken from. */
export type DictationSelection = { text: string; start: number; end: number }

/** Longest message a draft may hold: archd's limit on a work order's note. */
export const DRAFT_LIMIT = 16_000

/**
 * A draft with a transcript put where the cursor was, spaced from its
 * neighbours. A draft that changed since dictation began gets the transcript
 * at its end. Undefined when the draft has no room left.
 */
export function dictatedDraft(draft: string, transcript: string, selection: DictationSelection, limit = DRAFT_LIMIT) {
  const sameDraft = draft === selection.text
  const before = draft.slice(0, sameDraft ? selection.start : draft.length)
  const after = sameDraft ? draft.slice(selection.end) : ''
  const prefix = before && !/\s$/.test(before) ? ' ' : ''
  const suffix = after && !/^[\s.,!?;:)]/.test(after) ? ' ' : ''
  const available = limit - before.length - after.length - prefix.length - suffix.length
  if (available <= 0) return
  const inserted = prefix + transcript.slice(0, available).trimEnd() + suffix
  return { value: before + inserted + after, caret: before.length + inserted.length, truncated: transcript.length > available }
}
