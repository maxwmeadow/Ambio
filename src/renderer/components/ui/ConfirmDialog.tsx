import { useId, useLayoutEffect, useRef, useState, type PropsWithChildren } from 'react'
import { DialogActions, DialogButton, DialogError, DialogForm } from './DialogPrimitives'

type ConfirmDialogProps = PropsWithChildren<{
  title: string
  confirmLabel: string
  onConfirm: () => Promise<void>
  onClose: () => void
}>

export function ConfirmDialog({ children, title, confirmLabel, onConfirm, onClose }: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  const confirm = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onConfirm()
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="ambio-dialog-surface ambio-confirm-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={event => { event.preventDefault(); if (!busy) onClose() }}
      onKeyDown={event => event.stopPropagation()}
    >
      <header className="ambio-dialog-header">
        <h2 className="ambio-dialog-title" id={titleId}>{title}</h2>
      </header>
      <div className="ambio-dialog-content">
        <DialogForm onSubmit={event => { event.preventDefault(); void confirm() }}>
          <p className="ambio-confirm-dialog__description" id={descriptionId}>{children}</p>
          {error && <DialogError>{error}</DialogError>}
          <DialogActions>
            <DialogButton type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</DialogButton>
            <DialogButton type="submit" variant="danger" disabled={busy}>{confirmLabel}</DialogButton>
          </DialogActions>
        </DialogForm>
      </div>
    </dialog>
  )
}
