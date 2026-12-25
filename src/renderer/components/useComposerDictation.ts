import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DICTATION_MAX_HINT_LENGTH, DICTATION_SAMPLE_RATE, type DictationSelection } from '../../shared/dictation'
import { DictationRecording } from '../../shared/dictationRecording'
import captureModule from './dictationCapture.worklet.js?worker&url'

export type { DictationSelection }
type AudioCapture = { analyser: AnalyserNode; finish(): Promise<void> }
type Run = {
  id: string
  controller: AbortController
  selection: DictationSelection
  recording: DictationRecording
  capture?: AudioCapture
}
type Phase = { status: 'starting' | 'transcribing' } | { status: 'recording'; analyser: AnalyserNode }

async function captureAudio(run: Run, onDeviceEnded: () => void): Promise<AudioCapture> {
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
    const processor = new AudioWorkletNode(context, 'ambio-dictation', { channelCount: 1, channelCountMode: 'explicit' })
    node = processor
    const finished = new Promise<void>(resolve => {
      processor.port.onmessage = ({ data }) => {
        if (data instanceof Int16Array) run.recording.append(data)
        else resolve()
      }
    })
    const analyser = context.createAnalyser()
    analyser.fftSize = 1024
    context.createMediaStreamSource(stream).connect(analyser).connect(processor)
    // Pull samples through the graph. The processor's output is silent.
    processor.connect(context.destination)
    await context.resume()
    signal.throwIfAborted()
    if (!stream.active) throw new Error('The microphone disconnected.')
    return {
      analyser,
      // Everything but the last fraction of a second has already arrived, so
      // an audio graph that no longer answers does not hold up the words.
      finish: async () => {
        processor.port.postMessage('finish')
        await Promise.race([finished, new Promise(resolve => window.setTimeout(resolve, 1_000))])
        stop()
      },
    }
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
    return 'Could not capture microphone audio. Try recording again.'
  }
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : 'Dictation failed. Try recording again.'
}

/**
 * Dictation into the message draft, for as long as the person speaks. Only
 * Cancel discards words: whatever else ends a recording commits them. Hiding
 * the window or changing conversation does not end it.
 *
 * @param open the composer is on screen; closing it finishes the recording.
 * @param insert puts the words in the draft and may return a message. With
 *   `leaving` the composer is going away, so they must be saved at once.
 */
export function useComposerDictation(
  open: boolean,
  vocabulary: string,
  insert: (text: string, selection: DictationSelection, leaving?: boolean) => string | undefined,
) {
  const [phase, setPhase] = useState<Phase>()
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<{ text: string; selection: DictationSelection }>()
  const active = useRef<Run>()
  const latestInsert = useRef(insert)
  useLayoutEffect(() => { latestInsert.current = insert }, [insert])

  const release = (run: Run) => {
    active.current = undefined
    run.recording.stop()
    run.controller.abort()
    void window.ambio.dictation.cancel(run.id).catch(() => {})
  }

  // No time is left for a final decode here, so the words on screen are kept.
  useLayoutEffect(() => {
    const leave = () => {
      const run = active.current
      if (!run) return
      const { text } = run.recording
      release(run)
      if (text) latestInsert.current(text, run.selection, true)
    }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [])

  const end = (run: Run, message = '') => {
    if (active.current !== run) return
    release(run)
    setPhase(undefined)
    setError(message)
    setPreview(undefined)
  }

  const finish = async (run: Run, reason = '') => {
    const capture = run.capture
    if (active.current !== run || !capture) return
    run.capture = undefined
    setPhase({ status: 'transcribing' })
    await capture.finish()
    const { text, failure } = await run.recording.finish()
    if (active.current !== run) return
    if (!text) {
      end(run, failure ? captureError(failure.error) : reason || 'No speech was heard. Try recording again.')
      return
    }
    const problem = latestInsert.current(text, run.selection)
    end(run, problem || reason || (failure ? 'Part of the recording could not be transcribed. Kept the words recognized so far.' : ''))
  }

  useEffect(() => {
    const run = active.current
    if (open || !run) return
    if (run.capture) void finish(run)
    // Nothing was recorded yet.
    else if (phase?.status === 'starting') end(run)
  }, [open])

  const start = async (selection: DictationSelection) => {
    if (!open || active.current) return
    const id = crypto.randomUUID()
    const hint = vocabulary.slice(0, DICTATION_MAX_HINT_LENGTH)
    const run: Run = {
      id, controller: new AbortController(), selection,
      recording: new DictationRecording({
        preview: samples => window.ambio.dictation.preview(id, samples, hint),
        transcribe: samples => window.ambio.dictation.transcribe(id, samples, hint),
      }, text => { if (active.current === run) setPreview({ text, selection }) }),
    }
    active.current = run
    setError('')
    setPhase({ status: 'starting' })
    try {
      await window.ambio.dictation.begin(run.id)
      run.controller.signal.throwIfAborted()
      const capture = await captureAudio(run, () => {
        if (run.capture) void finish(run, 'The microphone disconnected.')
        else end(run, 'The microphone disconnected.')
      })
      if (active.current !== run) return
      run.capture = capture
      setPhase({ status: 'recording', analyser: capture.analyser })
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
