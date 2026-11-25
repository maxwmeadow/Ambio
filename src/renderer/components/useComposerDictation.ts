import { useLayoutEffect, useRef, useState } from 'react'
import {
  DICTATION_MAX_HINT_LENGTH, DICTATION_MAX_SAMPLES, DICTATION_SAMPLE_RATE,
} from '../../shared/dictation'
import captureModule from './dictationCapture.worklet.js?worker&url'

export type DictationSelection = { text: string; start: number; end: number }
type CaptureRequest = 'preview' | 'finish'
type AudioCapture = { analyser: AnalyserNode; request(kind: CaptureRequest): Promise<Int16Array> }
type Run = {
  id: string
  controller: AbortController
  selection: DictationSelection
  vocabulary: string
  preview: string
  timer?: number
  capture?: AudioCapture
}
type Phase = { status: 'starting' | 'transcribing' } | { status: 'recording'; analyser: AnalyserNode }
const PREVIEW_INTERVAL_MS = 1250

async function captureAudio(run: Run, onLimit: () => void, onDeviceEnded: () => void): Promise<AudioCapture> {
  const { signal } = run.controller
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone capture is unavailable.')
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  })
  let context: AudioContext | undefined
  let node: AudioWorkletNode | undefined
  const stop = () => {
    for (const track of stream.getTracks()) track.stop()
    node?.port.close()
    void context?.close().catch(() => {})
    signal.removeEventListener('abort', stop)
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    await window.ambio.dictation.captured(run.id)
    signal.throwIfAborted()
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', onDeviceEnded, { once: true })
    context = new AudioContext({ sampleRate: DICTATION_SAMPLE_RATE })
    if (context.sampleRate !== DICTATION_SAMPLE_RATE) throw new Error('The microphone could not use the dictation sample rate.')
    await context.audioWorklet.addModule(captureModule)
    signal.throwIfAborted()
    const processor = new AudioWorkletNode(context, 'ambio-dictation', {
      channelCount: 1, channelCountMode: 'explicit', processorOptions: { maxSamples: DICTATION_MAX_SAMPLES },
    })
    node = processor
    const pending = new Map<number, (samples: Int16Array) => void>()
    let request = 0
    processor.port.onmessage = event => {
      if (event.data === 'limit') { onLimit(); return }
      const { id, samples } = event.data
      if (samples instanceof Int16Array) pending.get(id)?.(samples)
    }
    const analyser = context.createAnalyser()
    analyser.fftSize = 1024
    context.createMediaStreamSource(stream).connect(analyser).connect(processor)
    // Pull samples through the graph. The processor's output is silent.
    processor.connect(context.destination)
    await context.resume()
    signal.throwIfAborted()
    if (!stream.active) throw new Error('The microphone disconnected.')
    const requestSamples = async (kind: CaptureRequest) => {
      try {
        const waiting = AbortSignal.any([signal, AbortSignal.timeout(2_000)])
        waiting.throwIfAborted()
        const id = ++request
        return await new Promise<Int16Array>((resolve, reject) => {
          const abort = () => {
            pending.delete(id)
            reject(waiting.reason)
          }
          waiting.addEventListener('abort', abort, { once: true })
          pending.set(id, samples => {
            pending.delete(id)
            waiting.removeEventListener('abort', abort)
            resolve(samples)
          })
          processor.port.postMessage({ id, kind })
        })
      } finally {
        if (kind === 'finish') stop()
      }
    }
    return { analyser, request: requestSamples }
  } catch (error) {
    stop()
    throw error
  }
}

function captureError(error: unknown): string {
  if (error instanceof DOMException) {
    if (['NotAllowedError', 'SecurityError'].includes(error.name)) return 'Microphone access is off. Allow Ambio to use your microphone in system settings.'
    if (error.name === 'NotFoundError') return 'Connect a microphone to dictate.'
    if (error.name === 'NotReadableError') return 'The microphone could not start. Check that it is connected and available.'
    if (error.name === 'TimeoutError') return 'The microphone did not return audio. Try recording again.'
    return 'Could not capture microphone audio. Try recording again.'
  }
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : 'Dictation failed. Try recording again.'
}

export function useComposerDictation(
  scope: string,
  vocabulary: string,
  insert: (text: string, selection: DictationSelection) => string | undefined,
) {
  const [phase, setPhase] = useState<Phase>()
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<{ text: string; selection: DictationSelection }>()
  const active = useRef<Run>()
  const latestInsert = useRef(insert)
  useLayoutEffect(() => { latestInsert.current = insert }, [insert])

  const release = (run: Run) => {
    active.current = undefined
    window.clearTimeout(run.timer)
    run.controller.abort()
    void window.ambio.dictation.cancel(run.id).catch(() => {})
  }

  useLayoutEffect(() => {
    setPhase(undefined)
    setError('')
    setPreview(undefined)
    const onVisibilityChanged = () => {
      if (!document.hidden || !active.current) return
      release(active.current)
      setPhase(undefined)
      setPreview(undefined)
    }
    document.addEventListener('visibilitychange', onVisibilityChanged)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChanged)
      if (active.current) release(active.current)
    }
  }, [scope])

  const end = (run: Run, message = '') => {
    if (active.current !== run) return
    release(run)
    setPhase(undefined)
    setError(message)
    setPreview(undefined)
  }

  const schedulePreview = (run: Run) => {
    run.timer = window.setTimeout(async () => {
      const capture = run.capture
      if (active.current !== run || !capture) return
      const stillRecording = () => active.current === run && run.capture === capture
      try {
        const samples = await capture.request('preview')
        if (!stillRecording()) return
        const text = await window.ambio.dictation.preview(run.id, samples, run.vocabulary)
        if (stillRecording() && text && text !== run.preview) {
          run.preview = text
          setPreview({ text, selection: run.selection })
        }
      } catch {
        // A failed preview can be retried from the next snapshot. Finish
        // still gets the complete recording and reports any decoding error.
      }
      if (stillRecording()) schedulePreview(run)
    }, PREVIEW_INTERVAL_MS)
  }

  const finish = async (run: Run) => {
    const capture = run.capture
    if (active.current !== run || !capture) return
    run.capture = undefined
    window.clearTimeout(run.timer)
    setPhase({ status: 'transcribing' })
    try {
      const samples = await capture.request('finish')
      if (active.current !== run) return
      const text = await window.ambio.dictation.transcribe(run.id, samples, run.vocabulary)
      if (active.current !== run) return
      end(run, text ? latestInsert.current(text, run.selection) : 'No speech was heard. Try recording again.')
    } catch (error) {
      if (active.current !== run) return
      const message = run.preview
        ? latestInsert.current(run.preview, run.selection) ?? 'Final transcription failed. Kept the words recognized so far.'
        : captureError(error)
      end(run, message)
    }
  }

  const start = async (selection: DictationSelection) => {
    if (!scope || active.current) return
    const run: Run = {
      id: crypto.randomUUID(), controller: new AbortController(), selection,
      vocabulary: vocabulary.slice(0, DICTATION_MAX_HINT_LENGTH), preview: '',
    }
    active.current = run
    setError('')
    setPhase({ status: 'starting' })
    try {
      await window.ambio.dictation.begin(run.id)
      run.controller.signal.throwIfAborted()
      run.capture = await captureAudio(run, () => { void finish(run) }, () => end(run, 'The microphone disconnected.'))
      if (active.current === run) {
        setPhase({ status: 'recording', analyser: run.capture.analyser })
        schedulePreview(run)
      }
    } catch (error) {
      end(run, captureError(error))
    }
  }

  return {
    phase, error, preview, start,
    finish: () => { if (active.current) void finish(active.current) },
    cancel: () => { if (active.current) end(active.current) },
    dismissError: () => setError(''),
  }
}
