import { useId, useLayoutEffect, useRef, useState } from 'react'
import { parseCloneRemote, type CloneProgress } from '../../shared/projectClone'
import type { ProjectConfig } from '../../shared/types'
import { DialogActions, DialogButton, DialogError, DialogField, DialogForm, DialogNote } from '../components/ui/DialogPrimitives'

const cloneStatus: Record<CloneProgress['phase'], string> = {
  preparing: 'Preparing download…',
  receiving: 'Downloading repository…',
  resolving: 'Resolving deltas…',
  checkout: 'Checking out files…',
}

export function OpenCodebaseDialog({ onClose, onOpen }: {
  onClose: () => void
  onOpen: (config: ProjectConfig) => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [cloning, setCloning] = useState(false)
  const [remoteUrl, setRemoteUrl] = useState('')
  const [parentDir, setParentDir] = useState<string | null>(null)
  const [busy, setBusy] = useState<'folder' | 'location' | 'clone' | null>(null)
  const [progress, setProgress] = useState<CloneProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const remote = parseCloneRemote(remoteUrl)
  const separator = window.ambio.platform === 'win32' ? '\\' : '/'

  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  const run = async (action: NonNullable<typeof busy>, task: () => Promise<void>, fallback: string) => {
    if (busy) return
    setError(null)
    setBusy(action)
    try {
      await task()
    } catch (cause) {
      setError(cause instanceof Error
        ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
        : fallback)
    } finally {
      setBusy(null)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="ambio-dialog-surface ambio-open-codebase"
      onCancel={event => { event.preventDefault(); if (!busy) onClose() }}
      onKeyDown={event => event.stopPropagation()}
    >
      <header className="ambio-dialog-header">
        <h2 className="ambio-dialog-title" id={titleId}>{cloning ? 'Clone from Git' : 'Open Codebase'}</h2>
      </header>
      <div className="ambio-dialog-content">
        {cloning ? (
          <DialogForm onSubmit={event => {
            event.preventDefault()
            if (!remoteUrl.trim() || !parentDir) return
            void run('clone', async () => {
              setProgress(null)
              onOpen(await window.ambio.cloneProject(remoteUrl, parentDir, setProgress))
            }, 'Could not clone the repository.')
          }}>
            <DialogField label="Git clone URL">
              <input
                className="ambio-dialog-input"
                value={remoteUrl}
                onChange={event => { setRemoteUrl(event.target.value); setError(null) }}
                placeholder="https://example.com/team/repository.git"
                spellCheck={false}
                autoFocus
                disabled={!!busy}
              />
            </DialogField>
            <div className="ambio-dialog-field">
              <span className="ambio-dialog-field__label">Destination</span>
              <DialogButton type="button" variant="secondary" disabled={!!busy} onClick={() => {
                void run('location', async () => {
                  const selected = await window.ambio.chooseDirectory('clone')
                  if (selected) setParentDir(selected)
                }, 'Could not choose a destination.')
              }}>
                {parentDir ? 'Change Parent Folder…' : 'Choose Parent Folder…'}
              </DialogButton>
              {parentDir && (
                <DialogNote>
                  {remote && 'Clones into '}
                  <code>{parentDir}{remote && `${parentDir.endsWith(separator) ? '' : separator}${remote.folderName}`}</code>
                </DialogNote>
              )}
            </div>
            {error && <DialogError>{error}</DialogError>}
            {busy === 'clone' && (
              <div className="ambio-open-codebase__progress">
                <div className="ambio-open-codebase__status">
                  <span role="status">{progress ? cloneStatus[progress.phase] : 'Contacting repository…'}</span>
                  {progress?.percent !== undefined && <span aria-hidden="true">{progress.percent}%</span>}
                </div>
                {progress?.percent === undefined
                  ? <div className="ambio-open-codebase__activity" role="progressbar" aria-label="Git clone progress" />
                  : <progress aria-label="Git clone progress" max={100} value={progress.percent} />}
              </div>
            )}
            <DialogActions>
              <DialogButton type="button" variant="secondary" disabled={!!busy} onClick={() => { setError(null); setCloning(false) }}>Back</DialogButton>
              <DialogButton type="submit" variant="primary" disabled={!!busy || !remoteUrl.trim() || !parentDir}>Clone &amp; Open</DialogButton>
            </DialogActions>
          </DialogForm>
        ) : (
          <div className="ambio-dialog-form ambio-dialog-form--gap-14">
            <button type="button" className="ambio-open-codebase__choice" autoFocus disabled={!!busy} onClick={() => {
              void run('folder', async () => {
                const config = await window.ambio.openProjectDialog()
                if (config) onOpen(config)
              }, 'Could not open that folder.')
            }}>
              <strong>Open Folder…</strong>
              <span>Browse for code on this computer.</span>
            </button>
            <button type="button" className="ambio-open-codebase__choice" disabled={!!busy} onClick={() => { setError(null); setCloning(true) }}>
              <strong>Clone from Git</strong>
              <span>Download a repository and open the checkout.</span>
            </button>
            {error && <DialogError>{error}</DialogError>}
            <DialogActions>
              <DialogButton type="button" variant="secondary" onClick={onClose} disabled={!!busy}>Cancel</DialogButton>
            </DialogActions>
          </div>
        )}
      </div>
    </dialog>
  )
}
