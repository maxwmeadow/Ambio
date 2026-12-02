export const DICTATION_SAMPLE_RATE = 16_000
export const DICTATION_MAX_SECONDS = 60
export const DICTATION_MAX_SAMPLES = DICTATION_SAMPLE_RATE * DICTATION_MAX_SECONDS
export const DICTATION_MAX_HINT_LENGTH = 240

export interface DictationBridge {
  begin(id: string): Promise<void>
  captured(id: string): Promise<void>
  preview(id: string, samples: Int16Array, vocabulary: string): Promise<string>
  transcribe(id: string, samples: Int16Array, vocabulary: string): Promise<string>
  cancel(id: string): Promise<void>
}
