import { contextBridge, ipcRenderer, webFrame } from 'electron'

// Pages in the Browser panel. Electron answers alert, confirm and prompt in
// these views with "cancel" and shows nothing, so the page asks Ambio instead:
// the panel shows the dialog to the person, or answers it for an agent.
contextBridge.exposeInMainWorld('__ambioPageDialog', (kind: string, message: unknown, value: unknown) =>
  ipcRenderer.sendSync('browser:page-dialog', kind, String(message ?? '').slice(0, 4000), value == null ? '' : String(value).slice(0, 4000)))

void webFrame.executeJavaScript(`(() => {
  const ask = window.__ambioPageDialog
  window.alert = function alert(message) { ask('alert', message) }
  window.confirm = function confirm(message) { return ask('confirm', message) === true }
  window.prompt = function prompt(message, value) { const answer = ask('prompt', message, value); return typeof answer === 'string' ? answer : null }
})()`)
