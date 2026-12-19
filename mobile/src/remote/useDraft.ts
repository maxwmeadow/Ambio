import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { AppState } from 'react-native'
import { readDraft, writeDraft } from './cache'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { Reply } from '@shared/remote/messages.ts'
import type { SourceRef } from '@shared/remote/explorer.ts'

interface Draft { text: string; reply?: Reply; file?: SourceRef }

function load(host: string, key: string, initial: string): Draft {
  try {
    const saved = readDraft(host, key)
    const draft = saved && JSON.parse(saved)
    if (typeof draft?.text === 'string' && (!draft.file || typeof draft.file.relPath === 'string') && (!draft.reply || (typeof draft.reply.author === 'string' && typeof draft.reply.text === 'string'))) return draft
  } catch { /* ignore incomplete writes */ }
  return { text: initial }
}

export function useDraft(host: string, workspace: string, conversation?: string, fork?: { id: string; initial: string }) {
  const key = useMemo(() => 'draft-' + bytesToHex(sha256(utf8ToBytes(JSON.stringify([workspace, conversation, fork?.id])))),
    [workspace, conversation, fork?.id])
  const [entry, setEntry] = useState(() => ({ host, key, draft: load(host, key, fork?.initial ?? '') }))
  if (entry.key !== key || entry.host !== host) setEntry({ host, key, draft: load(host, key, fork?.initial ?? '') })

  // A request can finish after switching projects. Keep its pending write
  // and timer with the original key so it cannot discard the next draft.
  const storage = useMemo(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: Draft | undefined
    const flush = () => {
      clearTimeout(timer)
      if (!pending) return
      writeDraft(host, key, pending.text || pending.file || pending.reply || fork?.initial ? JSON.stringify(pending) : undefined)
      pending = undefined
    }
    return {
      flush,
      save(value: Draft) {
        pending = value
        clearTimeout(timer)
        timer = setTimeout(flush, 250)
      },
      clear() {
        clearTimeout(timer)
        pending = undefined
        writeDraft(host, key, undefined)
      },
    }
  }, [host, key, fork?.initial])
  useLayoutEffect(() => {
    const subscription = AppState.addEventListener('change', state => { if (state !== 'active') storage.flush() })
    return () => { subscription.remove(); storage.flush() }
  }, [storage])

  const update = useCallback((draft: Draft) => {
    setEntry({ host, key, draft })
    storage.save(draft)
  }, [host, key, storage])
  const sent = () => {
    storage.clear()
    setEntry(previous => previous.host === host && previous.key === key ? { host, key, draft: { text: '' } } : previous)
  }
  return { ...entry.draft, update, sent, setText: (text: string) => update({ ...entry.draft, text }) }
}
