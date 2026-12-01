import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { basename, dirname, join, resolve as resolvePath } from 'node:path'
import {
  DICTATION_MAX_HINT_LENGTH, DICTATION_MAX_SAMPLES, DICTATION_SAMPLE_RATE,
} from '../src/shared/dictation.ts'

/** whisper-cli reads signed 16-bit mono WAV from stdin, so the clip stays in memory. */
export function dictationWav(samples: Int16Array): Buffer {
  const bytes = Buffer.alloc(44 + samples.byteLength)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(DICTATION_SAMPLE_RATE, 24)
  bytes.writeUInt32LE(DICTATION_SAMPLE_RATE * 2, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(samples.byteLength, 40)
  for (let i = 0; i < samples.length; i++) bytes.writeInt16LE(samples[i], 44 + i * 2)
  return bytes
}

type DictationRun = { id: string; phase: 'microphone' | 'captured' | 'transcribing'; controller: AbortController; preview?: AbortController }

export class Dictation {
  private readonly executable: string
  private accelerated: string | undefined
  private readonly model: string
  private readonly vad: string
  private run: DictationRun | undefined

  constructor(resources: string) {
    const root = resolvePath(resources)
    const extension = process.platform === 'win32' ? '.exe' : ''
    this.executable = join(root, 'whisper-cli' + extension)
    const accelerated = join(root, 'whisper-cli-avx2' + extension)
    this.accelerated = process.arch === 'x64' && existsSync(accelerated) ? accelerated : undefined
    this.model = join(root, 'ggml-base-q5_1.bin')
    this.vad = join(root, 'ggml-silero-v5.1.2.bin')
  }

  begin(id: unknown): void {
    if (typeof id !== 'string' || !/^[\da-f-]{36}$/i.test(id)) throw new Error('Invalid dictation session.')
    if (this.run) throw new Error('A dictation session is already open.')
    if (![this.executable, this.model, this.vad].every(existsSync)) {
      throw new Error('Local dictation files are missing. Reinstall Ambio, or run npm run build:dictation in a development checkout.')
    }
    this.run = { id, phase: 'microphone', controller: new AbortController() }
  }

  get wantsMicrophone(): boolean { return this.run?.phase === 'microphone' }

  captured(id: unknown): void {
    const run = this.run
    if (run && run.id === id && run.phase === 'microphone') run.phase = 'captured'
  }

  cancel(id: unknown): void {
    if (this.run && this.run.id === id) this.reset()
  }

  reset(): void {
    this.run?.preview?.abort()
    this.run?.controller.abort()
    this.run = undefined
  }

  async transcribe(id: unknown, samples: unknown, vocabulary: unknown, mode: 'preview' | 'final' = 'final'): Promise<string> {
    const run = this.run
    if (!run || run.id !== id || run.phase !== 'captured') throw new Error('This dictation session has ended.')
    if (!(samples instanceof Int16Array) || samples.length > DICTATION_MAX_SAMPLES
      || typeof vocabulary !== 'string' || vocabulary.length > DICTATION_MAX_HINT_LENGTH) {
      throw new Error('Invalid dictation audio.')
    }
    const preview = mode === 'preview'
    if (preview && run.preview) throw new Error('A dictation preview is already running.')
    const controller = preview ? new AbortController() : run.controller
    if (preview) run.preview = controller
    else {
      run.phase = 'transcribing'
      run.preview?.abort()
    }
    try {
      if (!samples.length) return ''
      const args = [
        // A separate output basename keeps whisper-cli's stdout segment callback
        // enabled for stdin input. With no output format selected it writes no files.
        '-m', basename(this.model), '-f', '-', '-of', 'transcript', '-l', 'auto', '-t', String(Math.min(6, availableParallelism())),
        '--no-gpu', '--no-prints', '--no-timestamps', '--vad', '--vad-model', basename(this.vad),
      ]
      if (preview) {
        // Whisper encodes 50 frames per second. Give short previews room
        // around the speech without encoding a padded 30 seconds each time.
        const context = Math.min(1500, Math.max(256, Math.ceil(samples.length / 320) + 128))
        args.push('-ac', String(context), '-bs', '1', '-bo', '1', '-nf')
      }
      if (vocabulary.trim()) args.push('--prompt', vocabulary.replace(/[\u0000-\u001f\u007f]/g, ' '))
      const wav = dictationWav(samples)
      if (this.accelerated) {
        try {
          return await transcribeWith(this.accelerated, args, wav, controller.signal)
        } catch (error) {
          const failure = error as NodeJS.ErrnoException & { signal?: string }
          if (failure.signal !== 'SIGILL' && (Number(failure.code) >>> 0) !== 0xc000001d) throw error
          // The baseline works on x64 machines whose CPU or OS lacks AVX2.
          this.accelerated = undefined
        }
      }
      return await transcribeWith(this.executable, args, wav, controller.signal)
    } catch (error) {
      // Process diagnostics can include the project vocabulary.
      const failure = error as { killed?: boolean }
      throw new Error(failure.killed && !controller.signal.aborted
        ? 'Local transcription timed out. Try a shorter recording.'
        : 'Local transcription failed. Try recording again.')
    } finally {
      if (preview) run.preview = undefined
      else if (this.run === run) this.run = undefined
    }
  }
}

function transcribeWith(executable: string, args: string[], wav: Buffer, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, {
      // Pass model basenames because the Windows CLI uses narrow argv.
      cwd: dirname(executable), windowsHide: true, timeout: 120_000, maxBuffer: 1024 * 1024, signal,
    }, (error, stdout, stderr) => {
      if (error) reject(error)
      else if (/^error:/m.test(stderr)) reject(new Error('Could not decode microphone audio.'))
      else resolve(stdout.trim())
    })
    child.stdin?.on('error', () => { /* the process callback reports a closed pipe */ })
    child.stdin?.end(wav)
  })
}
