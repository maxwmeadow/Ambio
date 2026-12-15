import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent, type ExpoSpeechRecognitionErrorCode } from 'expo-speech-recognition'
import { dictatedDraft, type DictationSelection } from '@shared/dictation.ts'

/** The phone's language, which recognition would otherwise take to be US English. */
function phoneLanguage(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().locale || 'en-US' } catch { return 'en-US' }
}

/** Whether this phone can transcribe on its own, without sending audio anywhere. */
function onDeviceAvailable(): boolean {
  try {
    return ExpoSpeechRecognitionModule.supportsOnDeviceRecognition() && ExpoSpeechRecognitionModule.isRecognitionAvailable()
  } catch { return false }
}

const PERMISSION = 'Allow Ambio to use the microphone and speech recognition in Settings to dictate.'

function problemFor(code: ExpoSpeechRecognitionErrorCode, message: string): string | undefined {
  switch (code) {
    case 'aborted': return undefined
    // On iOS, a language the phone cannot transcribe itself also ends as not-allowed: audio would have to leave the phone.
    case 'not-allowed':
    case 'language-not-supported':
    case 'service-not-allowed':
      return 'This iPhone cannot transcribe your language on the device, and Ambio never sends your voice anywhere. Type instead.'
    case 'no-speech': case 'speech-timeout': return 'No speech was heard.'
    case 'audio-capture': return 'The microphone is not available.'
    case 'interrupted': return 'Dictation stopped because another app used audio.'
    default: return message || 'Dictation stopped.'
  }
}

/**
 * Dictation into the draft, transcribed on the phone (WORK.md
 * `mobile-on-device-dictation`): recognition is asked to stay on the device,
 * so the audio never leaves it and nothing is recorded. The words go where
 * the cursor was, live, and stay an editable draft; nothing is sent.
 */
export function useDictation(text: string, onText: (text: string) => void) {
  const available = useMemo(onDeviceAvailable, [])
  const [listening, setListening] = useState(false)
  const [problem, setProblem] = useState('')
  const selection = useRef({ start: text.length, end: text.length })
  // Several screens may hold a composer; only the one that started listens.
  const session = useRef<{ anchor: DictationSelection; heard: string } | undefined>(undefined)
  const latest = useRef({ text, onText })
  latest.current = { text, onText }

  const show = useCallback((spoken: string) => {
    const current = session.current
    if (!current || !spoken) return
    const next = dictatedDraft(current.anchor.text, spoken, current.anchor)
    if (next) latest.current.onText(next.value)
    else setProblem('The message is full.')
  }, [])

  useSpeechRecognitionEvent('result', event => {
    const current = session.current
    if (!current) return
    const transcript = event.results[0]?.transcript?.trim() ?? ''
    const spoken = [current.heard, transcript].filter(Boolean).join(' ')
    if (event.isFinal) current.heard = spoken
    show(spoken)
  })
  useSpeechRecognitionEvent('error', event => {
    if (!session.current) return
    const message = problemFor(event.error, event.message)
    if (message) setProblem(message)
  })
  useSpeechRecognitionEvent('end', () => {
    if (!session.current) return
    session.current = undefined
    setListening(false)
  })

  // Leaving the screen ends dictation, keeping nothing more.
  useEffect(() => () => { if (session.current) { session.current = undefined; ExpoSpeechRecognitionModule.abort() } }, [])

  const start = useCallback(async () => {
    setProblem('')
    try {
      const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync()
      if (!permission.granted) { setProblem(PERMISSION); return }
      const { text: draft } = latest.current
      const { start: from, end } = selection.current
      session.current = { anchor: { text: draft, start: Math.min(from, draft.length), end: Math.min(end, draft.length) }, heard: '' }
      setListening(true)
      ExpoSpeechRecognitionModule.start({
        lang: phoneLanguage(), interimResults: true, continuous: true, addsPunctuation: true,
        requiresOnDeviceRecognition: true, iosTaskHint: 'dictation', recordingOptions: { persist: false },
        volumeChangeEventOptions: { enabled: true, intervalMillis: 70 },
      })
    } catch (failure) {
      session.current = undefined
      setListening(false)
      setProblem(failure instanceof Error ? failure.message : 'Dictation could not start.')
    }
  }, [])

  /** Stops listening; the last words are kept. */
  const stop = useCallback(() => { if (session.current) ExpoSpeechRecognitionModule.stop() }, [])

  return {
    available, listening, problem,
    /** The problem has been shown. */
    dismiss: () => setProblem(''),
    toggle: () => { if (listening) stop(); else void start() },
    stop,
    /** The draft's cursor, where dictation puts its words. */
    select: (start: number, end: number) => { selection.current = { start, end } },
  }
}
