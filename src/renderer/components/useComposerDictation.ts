import { useLayoutEffect, useRef, useState } from 'react'
import {
  DICTATION_MAX_HINT_LENGTH, DICTATION_MAX_SAMPLES, DICTATION_SAMPLE_RATE,
} from '../../shared/dictation'
import captureModule from './dictationCapture.worklet.js?worker&url'

type Selection = { text: string; start: number; end: number }
type Run = {
  id: string
  controller: AbortController
  selection: Selection
  capture?: { finish(): Promise<Int16Array> }
}
type Status = 'starting' | 'recording' | 'transcribing'

async function captureAudio(run: Run, onLimit: () => void, onDeviceEnded: () => void) {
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
    processor.port.onmessage = event => { if (event.data === 'limit') onLimit() }
    context.createMediaStreamSource(stream).connect(processor)
    // Pull samples through the graph. The processor's output is silent.
    processor.connect(context.destination)
    await context.resume()
    signal.throwIfAborted()
    if (!stream.active) throw new Error('The microphone disconnected.')
    return {
      async finish() {
        try {
          return await new Promise<Int16Array>((resolve, reject) => {
            const stopWaiting = AbortSignal.any([signal, AbortSignal.timeout(2_000)])
            if (stopWaiting.aborted) { reject(stopWaiting.reason); return }
            stopWaiting.addEventListener('abort', () => reject(stopWaiting.reason), { once: true })
            processor.port.onmessage = event => {
              if (event.data instanceof Int16Array) resolve(event.data)
            }
            processor.port.postMessage('finish')
          })
        } finally {
          stop()
        }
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
  insert: (text: string, selection: Selection) => string | undefined,
) {
  const [status, setStatus] = useState<Status>()
  const [error, setError] = useState('')
  const active = useRef<Run>()
  const latest = useRef({ vocabulary, insert })
  useLayoutEffect(() => { latest.current = { vocabulary, insert } }, [vocabulary, insert])

  const release = (run: Run) => {
    active.current = undefined
    run.controller.abort()
    void window.ambio.dictation.cancel(run.id).catch(() => {})
  }

  useLayoutEffect(() => {
    setStatus(undefined)
    setError('')
    const onVisibilityChanged = () => {
      if (!document.hidden || !active.current) return
      release(active.current)
      setStatus(undefined)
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
    setStatus(undefined)
    setError(message)
  }

  const finish = async (run: Run) => {
    const capture = run.capture
    if (active.current !== run || !capture) return
    run.capture = undefined
    setStatus('transcribing')
    try {
      const samples = await capture.finish()
      if (active.current !== run) return
      const text = await window.ambio.dictation.transcribe(run.id, samples, latest.current.vocabulary.slice(0, DICTATION_MAX_HINT_LENGTH))
      if (active.current !== run) return
      end(run, text ? latest.current.insert(text, run.selection) : 'No speech was heard. Try recording again.')
    } catch (error) {
      end(run, captureError(error))
    }
  }

  const start = async (selection: Selection) => {
    if (!scope || active.current) return
    const run: Run = { id: crypto.randomUUID(), controller: new AbortController(), selection }
    active.current = run
    setError('')
    setStatus('starting')
    try {
      await window.ambio.dictation.begin(run.id)
      run.controller.signal.throwIfAborted()
      run.capture = await captureAudio(run, () => { void finish(run) }, () => end(run, 'The microphone disconnected.'))
      if (active.current === run) setStatus('recording')
    } catch (error) {
      end(run, captureError(error))
    }
  }

  return {
    status, error, start,
    finish: () => { if (active.current) void finish(active.current) },
    cancel: () => { if (active.current) end(active.current) },
    dismissError: () => setError(''),
  }
}
