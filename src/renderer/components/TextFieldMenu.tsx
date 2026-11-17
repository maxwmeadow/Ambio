import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatAccelerator, TEXT_EDIT_ACTIONS, type NativeTextFieldMenu, type TextEditAction } from '../../shared/appMenu'
import { currentPlatform } from '../app/commands'
import { ContextMenu, type ContextMenuEntry } from './ContextMenu'

type TextField = HTMLInputElement | HTMLTextAreaElement
type Target = { field: TextField; x: number; y: number }
type OpenMenu = { field: TextField } & NativeTextFieldMenu

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'number', 'password'])

function textField(target: EventTarget | null): TextField | undefined {
  if (target instanceof HTMLInputElement && !target.disabled && TEXT_INPUT_TYPES.has(target.type)) return target
  if (target instanceof HTMLTextAreaElement && !target.disabled && !target.closest('.xterm')) return target
}

export function TextFieldMenu() {
  const [menu, setMenu] = useState<OpenMenu | null>(null)
  const close = useCallback(() => setMenu(null), [])

  useEffect(() => {
    if (!window.ambio?.onTextFieldMenu) return
    let pending: Target | undefined
    let keyboardFallback: ReturnType<typeof setTimeout> | undefined
    const reset = () => { clearTimeout(keyboardFallback); pending = undefined; close() }
    const request = (event: MouseEvent) => {
      pending = undefined
      const field = textField(event.target)
      if (!field || !event.isTrusted) return
      pending = { field, x: event.clientX, y: event.clientY }
      // Keep ancestor menus out of the event path and allow Chromium to look up the word.
      event.stopPropagation()
    }
    const unsubscribe = window.ambio.onTextFieldMenu(details => {
      const target = pending
      if (!target?.field.isConnected) return
      // Chromium reports device-independent pixels and rounds the hit point.
      if (Math.abs(details.x - target.x) > 2 || Math.abs(details.y - target.y) > 2) return
      pending = undefined
      clearTimeout(keyboardFallback)
      if (document.activeElement !== target.field) target.field.focus({ preventScroll: true })
      if (document.activeElement === target.field) setMenu({ ...details, ...target })
    })
    const keyboard = (event: KeyboardEvent) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
      const field = textField(event.target)
      if (!field || event.isComposing) return
      event.stopPropagation()
      clearTimeout(keyboardFallback)
      // Give the native keyboard event the first chance to supply spelling and edit flags.
      keyboardFallback = setTimeout(() => {
        if (document.activeElement !== field) return
        const bounds = field.getBoundingClientRect()
        const selection = field.type !== 'password' && field.selectionStart !== field.selectionEnd
        pending = undefined
        setMenu({
          field, x: bounds.left, y: bounds.bottom,
          enabled: {
            undo: document.queryCommandEnabled('undo'), redo: document.queryCommandEnabled('redo'),
            cut: selection, copy: selection, paste: true, selectAll: !!field.value,
          },
        })
      }, 150)
    }
    window.addEventListener('contextmenu', request, true)
    window.addEventListener('keydown', keyboard, true)
    window.addEventListener('focusout', reset, true)
    window.addEventListener('input', reset, true)
    return () => {
      clearTimeout(keyboardFallback)
      unsubscribe()
      window.removeEventListener('contextmenu', request, true)
      window.removeEventListener('keydown', keyboard, true)
      window.removeEventListener('focusout', reset, true)
      window.removeEventListener('input', reset, true)
    }
  }, [close])

  if (!menu) return null
  const { field, x, y, enabled, spelling } = menu
  const forField = (run: () => void) => () => {
    if (document.activeElement === field && !field.disabled) run()
  }
  const entries: ContextMenuEntry[] = []
  if (spelling && field.spellcheck && !field.readOnly) {
    for (const suggestion of spelling.suggestions) entries.push({
      label: suggestion, run: forField(() => { void window.ambio.applySpelling(spelling.id, suggestion) }),
    })
    entries.push({ label: 'Add to Dictionary', run: forField(() => { void window.ambio.applySpelling(spelling.id) }) }, 'separator')
  }
  for (const action of Object.keys(TEXT_EDIT_ACTIONS) as TextEditAction[]) {
    if (action === 'cut') entries.push('separator')
    const { label, accelerator } = TEXT_EDIT_ACTIONS[action]
    entries.push({
      label, shortcut: accelerator && formatAccelerator(accelerator, currentPlatform()),
      disabled: !enabled[action] || (field.readOnly && action !== 'copy' && action !== 'selectAll'),
      run: forField(() => { void window.ambio.runMenuRole(action) }),
    })
  }
  return createPortal(<ContextMenu x={x} y={y} label="Text editing" entries={entries} onClose={close} preserveFocus />,
    field.closest('dialog[open]') ?? document.body)
}
