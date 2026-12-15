import { useEffect, useState } from 'react'
import { InboxIcon } from './InboxIcon'

/**
 * Under each message in a conversation, shown on hover: copy it, and for an
 * agent's reply, fork a new conversation from it.
 */
export function MessageTools({ text, what, onFork }: { text: string; what: 'message' | 'reply'; onFork?: () => void }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = () => void Promise.resolve(window.ambio?.copyText ? window.ambio.copyText(text) : navigator.clipboard.writeText(text)).then(() => setCopied(true), () => {})
  return <div className="ambio-message-tools" data-copied={copied || undefined}>
    <button type="button" aria-label={copied ? `${what === 'reply' ? 'Reply' : 'Message'} copied` : `Copy ${what}`} title={copied ? 'Copied' : 'Copy'} onClick={copy}>
      <InboxIcon name={copied ? 'check' : 'copy'} size={13} />
    </button>
    {onFork && <button type="button" aria-label="Fork from here" title="Fork from here" onClick={onFork}><InboxIcon name="fork" size={13} /></button>}
  </div>
}
