import { syntaxHighlighting } from '@codemirror/language'
import { Compartment, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import type { AmbioHighlightLanguage } from './shikiBundle.ts'
import { MAX_HIGHLIGHT_LENGTH } from './sourceHighlighting.ts'
import type { SourceTokenColors } from './sourceTokenColors.ts'
import type { ColorRequest, ColorResponse } from './sourceTokenColors.worker.ts'

let worker: Worker | undefined
let workerUnavailable = false
let requestId = 0
const pending = new Map<number, (colors: SourceTokenColors | null) => void>()

function stopWorker() {
  workerUnavailable = true
  worker?.terminate()
  worker = undefined
  for (const resolve of pending.values()) resolve(null)
  pending.clear()
}

function colorsFor(text: string, language: AmbioHighlightLanguage): Promise<SourceTokenColors | null> {
  if (workerUnavailable) return Promise.resolve(null)
  try {
    if (!worker) {
      worker = new Worker(new URL('./sourceTokenColors.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = ({ data }: MessageEvent<ColorResponse>) => {
        const resolve = pending.get(data.id)
        pending.delete(data.id)
        resolve?.(data.colors)
      }
      worker.onerror = worker.onmessageerror = stopWorker
    }
    const id = ++requestId
    return new Promise(resolve => {
      pending.set(id, resolve)
      try { worker!.postMessage({ id, text, language } satisfies ColorRequest) }
      catch { stopWorker() }
    })
  } catch {
    stopWorker()
    return Promise.resolve(null)
  }
}

const setColors = StateEffect.define<DecorationSet>()

function decorationsFor({ ranges, styles }: SourceTokenColors): DecorationSet {
  const marks = styles.map(style => Decoration.mark({ attributes: { style } }))
  const builder = new RangeSetBuilder<Decoration>()
  for (let index = 0; index < ranges.length; index += 3) {
    builder.add(ranges[index], ranges[index + 1], marks[ranges[index + 2]])
  }
  return builder.finish()
}

// A regular highlighter suppresses CodeMirror's fallback while the worker's
// marks are available. The language parser still powers editing and folding.
const useTokenMarks = syntaxHighlighting({ style: () => null })

export function liveSourceHighlighting(language: AmbioHighlightLanguage) {
  const highlighter = new Compartment()
  const tokenMarks = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(marks, transaction) {
      const replacement = transaction.effects.find(effect => effect.is(setColors))
      return replacement ? replacement.value : marks.map(transaction.changes)
    },
    provide: field => EditorView.decorations.from(field),
  })
  return [
    highlighter.of([]),
    tokenMarks,
    ViewPlugin.fromClass(class {
      private readonly view: EditorView
      private timer?: number
      private running = false
      private destroyed = false
      private hasColors = false

      constructor(view: EditorView) {
        this.view = view
        this.schedule(0)
      }

      update(update: ViewUpdate) {
        if (update.docChanged) this.schedule(100)
      }

      destroy() {
        this.destroyed = true
        window.clearTimeout(this.timer)
      }

      private schedule(delay: number) {
        window.clearTimeout(this.timer)
        this.timer = window.setTimeout(() => {
          this.timer = undefined
          void this.refresh()
        }, delay)
      }

      private async refresh() {
        if (this.running) return
        const doc = this.view.state.doc
        this.running = true
        // CodeMirror positions count each logical line break once, even in CRLF files.
        const colors = doc.length > MAX_HIGHLIGHT_LENGTH ? null : await colorsFor(doc.toString(), language)
        this.running = false
        if (this.destroyed) return
        if (this.view.state.doc !== doc) {
          if (this.timer === undefined) this.schedule(0)
          return
        }
        if (!colors && !this.hasColors) return
        const effects: StateEffect<unknown>[] = [setColors.of(colors ? decorationsFor(colors) : Decoration.none)]
        if (this.hasColors !== !!colors) {
          this.hasColors = !!colors
          effects.push(highlighter.reconfigure(colors ? useTokenMarks : []))
        }
        this.view.dispatch({ effects })
      }
    }),
  ]
}
