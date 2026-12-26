import { raiseFailure } from '../store/interruptionStore'

export function revealLabel(): string {
  const platform = window.ambio?.platform
  return platform === 'darwin' ? 'Reveal in Finder' : platform === 'win32' ? 'Show in Explorer' : 'Open Containing Folder'
}

export function openInExternalEditor(path: string): void {
  void window.ambio?.openFile(path).then(result => {
    if (!result.ok) raiseFailure('open-in-editor', 'Could not open in an editor', result.detail)
  })
}

export function copyText(text: string): void {
  if (window.ambio?.copyText) void window.ambio.copyText(text)
  else void navigator.clipboard?.writeText(text)
}
