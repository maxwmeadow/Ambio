import { DICTATION_MAX_SAMPLES, DICTATION_SAMPLE_RATE } from './dictation.ts'

/** New audio wanted before the words still being spoken are decoded again. */
const PREVIEW_SAMPLES = DICTATION_SAMPLE_RATE * 1.25
/** A full segment is cut at its quietest moment of this length... */
const GAP_SAMPLES = DICTATION_SAMPLE_RATE * 0.3
/** ...somewhere after this point, so segments keep enough speech for context. */
const CUT_FROM = DICTATION_MAX_SAMPLES / 2
const CUT_STEP = DICTATION_SAMPLE_RATE / 50
const ATTEMPTS = 2

export interface DictationDecoder {
  /** Quick words for audio that is still growing. A final decode may abort it. */
  preview(samples: Int16Array): Promise<string>
  transcribe(samples: Int16Array): Promise<string>
}

/** `samples` is present until the segment has its final words. */
type Segment = { text: string; samples?: Int16Array }

/** Where to split a full segment: the middle of its quietest moment, the latest of equals. */
export function quietestCut(samples: Int16Array): number {
  let best = samples.length
  let quietest = Infinity
  for (let start = Math.min(CUT_FROM, samples.length); start + GAP_SAMPLES <= samples.length; start += CUT_STEP) {
    let energy = 0
    for (let i = start; i < start + GAP_SAMPLES; i++) energy += samples[i] * samples[i]
    if (energy <= quietest) { quietest = energy; best = start + GAP_SAMPLES / 2 }
  }
  return best
}

const UNSPACED = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\u3001\u3002\uff01\uff0c\uff1f]'
const UNSPACED_END = new RegExp(`${UNSPACED}$`, 'u')
const UNSPACED_START = new RegExp(`^${UNSPACED}`, 'u')

function joined(texts: string[]): string {
  return texts.map(text => text.trim()).filter(Boolean).reduce((all, text) =>
    all + (!all || UNSPACED_END.test(all) && UNSPACED_START.test(text) ? '' : ' ') + text, '')
}

/**
 * A recording of any length. Audio is cut into segments the speech model
 * decodes whole; a decoded segment keeps its words and drops its audio, so
 * neither memory nor the cost of a preview grows with the recording.
 */
export class DictationRecording {
  private readonly segments: Segment[] = []
  private live: Segment = { text: '' }
  private readonly buffer = new Int16Array(DICTATION_MAX_SAMPLES)
  private length = 0
  private sincePreview = 0
  private previewing = false
  private draining: Promise<void> | undefined
  private closed = false
  private stopped = false
  private failure: { error: unknown } | undefined
  private readonly decoder: DictationDecoder
  private readonly onText: (text: string) => void

  constructor(decoder: DictationDecoder, onText: (text: string) => void) {
    this.decoder = decoder
    this.onText = onText
  }

  /** The best words so far. */
  get text(): string { return joined([...this.segments, this.live].map(segment => segment.text)) }

  append(samples: Int16Array): void {
    if (this.closed) return
    for (let offset = 0; offset < samples.length;) {
      const part = samples.subarray(offset, offset + this.buffer.length - this.length)
      this.buffer.set(part, this.length)
      this.length += part.length
      offset += part.length
      if (this.length === this.buffer.length) this.seal(quietestCut(this.buffer))
    }
    this.sincePreview += samples.length
    void this.preview()
  }

  /** Decode what is left. `failure` says some of `text` never got its final decode. */
  async finish(): Promise<{ text: string; failure?: { error: unknown } }> {
    this.closed = true
    if (this.length) this.seal(this.length)
    await this.draining
    return { text: this.text, failure: this.failure }
  }

  /** Drop the audio and ignore decodes still running. */
  stop(): void {
    this.closed = this.stopped = true
    this.length = 0
    for (const segment of this.segments) segment.samples = undefined
  }

  private seal(cut: number): void {
    this.live.samples = this.buffer.slice(0, cut)
    this.segments.push(this.live)
    this.live = { text: '' }
    this.buffer.copyWithin(0, cut, this.length)
    this.length -= cut
    this.draining ??= this.drain().finally(() => { this.draining = undefined })
  }

  /** Final decodes, one at a time and in order. */
  private async drain(): Promise<void> {
    for (let segment; (segment = this.segments.find(item => item.samples));) {
      for (let attempt = 1; segment.samples; attempt++) {
        try {
          const text = await this.decoder.transcribe(segment.samples)
          if (this.stopped) return
          segment.text = text
          segment.samples = undefined
        } catch (error) {
          if (this.stopped) return
          if (attempt < ATTEMPTS) continue
          // Its previewed words are the best there will be.
          this.failure = { error }
          segment.samples = undefined
        }
      }
      this.onText(this.text)
    }
  }

  private async preview(): Promise<void> {
    if (this.previewing || this.draining || this.closed || this.sincePreview < PREVIEW_SAMPLES) return
    this.previewing = true
    const segment = this.live
    try {
      const text = await this.decoder.preview(this.buffer.slice(0, this.length))
      // The segment may have been sealed meanwhile, but not finally decoded.
      if (!this.stopped && text && text !== segment.text && (segment === this.live || segment.samples)) {
        segment.text = text
        this.onText(this.text)
      }
    } catch {
      // The next preview, or the final decode, covers the same audio.
    } finally {
      this.previewing = false
      this.sincePreview = 0
    }
  }
}
