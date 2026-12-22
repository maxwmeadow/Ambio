/**
 * The CodeMirror setup behind the source viewer: Dark Modern colours, the
 * file's own line endings, and the lines someone pointed at, highlighted and
 * kept on the same code as it is edited.
 */

import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { diff, unifiedMergeView } from '@codemirror/merge'
import { EditorState, StateField, type Extension, type Range, type TransactionSpec } from '@codemirror/state'
import { Decoration, type DecorationSet, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, rectangularSelection } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { sourceChanges, targetLinesFacet } from './sourceChanges.ts'
import { outlineField } from './sourceOutline.ts'
import { ambioBlocks } from '../../shared/memory.ts'
import { liveSourceHighlighting } from './liveSourceHighlighting.ts'
import { sourceGrammarFor } from './sourceHighlighting.ts'

/**
 * The line break a file uses, so a save writes the same bytes the person did
 * not touch. Only that separator splits lines; a stray other break stays in
 * its line (shown as a special character) and is written back as it was.
 */
export function lineSeparatorOf(content: string): '\n' | '\r\n' {
  const crlf = content.match(/\r\n/g)?.length ?? 0
  const lf = (content.match(/\n/g)?.length ?? 0) - crlf
  return crlf > lf ? '\r\n' : '\n'
}

/**
 * How the file indents, so Tab and Enter add what is already there: tabs when
 * most indented lines start with one, else the smallest step of spaces most
 * lines move by (2, 4 or 8). A file with no indentation gets 4 spaces.
 */
export function detectIndent(content: string): { unit: string; label: string } {
  let tabs = 0
  let spaced = 0
  const steps = new Map<number, number>()
  let previous = 0
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) continue
    const lead = /^[ \t]*/.exec(line)![0]
    if (lead.startsWith('\t')) { tabs++; continue }
    const width = lead.length
    if (width) spaced++
    const step = Math.abs(width - previous)
    if (step >= 2 && step <= 8) steps.set(step, (steps.get(step) ?? 0) + 1)
    previous = width
  }
  if (tabs > spaced) return { unit: '\t', label: 'Tabs' }
  const best = [...steps].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0]
  const size = best === 2 || best === 4 || best === 8 ? best : 4
  return { unit: ' '.repeat(size), label: `Spaces: ${size}` }
}

/** The editor's name for a file's language, for the status line. */
export function languageName(relPath: string): string {
  return LanguageDescription.matchFilename(languages, relPath.split('/').pop() ?? relPath)?.name ?? 'Plain text'
}

/** The editor parser and syntax colors for a file, loaded on demand. */
export async function languageFor(relPath: string, indexedLanguage?: string): Promise<Extension> {
  const description = LanguageDescription.matchFilename(languages, relPath.split('/').pop() ?? relPath)
  const parser = await description?.load().catch(() => null)
  const grammar = sourceGrammarFor(relPath, indexedLanguage)
  return [parser ?? [], grammar ? liveSourceHighlighting(grammar) : []]
}

/** Native parser colors while the TextMate worker loads or cannot color a file. */
const darkModern = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.definitionKeyword, t.bool, t.null, t.atom, t.self], color: '#569CD6' },
  { tag: [t.controlKeyword, t.moduleKeyword], color: '#C586C0' },
  { tag: [t.string, t.special(t.string), t.character, t.attributeValue], color: '#CE9178' },
  { tag: [t.regexp, t.escape], color: '#D16969' },
  { tag: [t.number, t.unit], color: '#B5CEA8' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#6A9955' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.macroName], color: '#DCDCAA' },
  { tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName), t.standard(t.typeName)], color: '#4EC9B0' },
  { tag: [t.variableName, t.propertyName, t.attributeName, t.definition(t.variableName), t.definition(t.propertyName), t.labelName], color: '#9CDCFE' },
  { tag: [t.constant(t.variableName), t.standard(t.variableName)], color: '#4FC1FF' },
  { tag: [t.tagName, t.angleBracket], color: '#569CD6' },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: '#D4D4D4' },
  { tag: t.heading, color: '#569CD6', fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.link, color: '#CE9178', textDecoration: 'underline' },
  { tag: t.invalid, color: '#F44747' },
])

const theme = EditorView.theme({
  '&': { height: '100%', color: '#CCCCCC', backgroundColor: 'light-dark(#111719, #1f1f1f)', fontSize: '12px' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.55' },
  '.cm-content': { padding: '10px 0 24px', caretColor: '#AEAFAD' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#AEAFAD' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: '#264F78' },
  '.cm-gutters': { backgroundColor: 'light-dark(#141b1e, #1a1a1c)', color: 'light-dark(#66736f, #a4a4b0)', borderRight: '1px solid light-dark(#263134, #35353b)' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '44px', paddingRight: '10px' },
  '.cm-activeLine': { backgroundColor: 'rgba(255, 255, 255, 0.035)' },
  '.cm-activeLineGutter': { backgroundColor: 'light-dark(#1a2224, #242427)', color: 'light-dark(#aab6b1, #b9bac3)' },
  '.cm-line.source-preview-line-highlighted': { backgroundColor: 'light-dark(rgba(60, 125, 118, 0.27), rgb(140 180 168 / 19%))', boxShadow: 'inset 3px 0 0 light-dark(#65a69d, #9ebdb4)' },
  '.cm-matchingBracket': { backgroundColor: 'light-dark(rgba(101, 166, 157, 0.3), rgb(140 180 168 / 23%))', outline: '1px solid light-dark(#65a69d, #9ebdb4)' },
  '.cm-selectionMatch': { backgroundColor: 'rgba(173, 214, 255, 0.15)' },
  '.cm-searchMatch': { backgroundColor: 'rgba(234, 92, 0, 0.33)' },
  '.cm-searchMatch-selected': { backgroundColor: 'rgba(98, 51, 21, 0.9)' },
  '.cm-panels': { backgroundColor: 'light-dark(#1a2224, #242427)', color: '#cccccc' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid light-dark(#263134, #35353b)' },
  '.cm-panel input, .cm-panel button': { fontSize: '11px' },
  '.cm-foldPlaceholder': { backgroundColor: 'light-dark(#263134, #35353b)', border: 'none', color: 'light-dark(#aab6b1, #b9bac3)' },
  // Changes since the last commit: green added, blue changed, red removed (a
  // wedge between lines); violet when only agents changed the file since.
  '.cm-change-gutter': { width: '6px', cursor: 'pointer' },
  '.cm-change-gutter .cm-gutterElement': { padding: '0' },
  '.cm-change-mark': { height: '100%', width: '3px', marginLeft: '1px' },
  '.cm-change-added': { backgroundColor: '#2EA043' },
  '.cm-change-modified': { backgroundColor: '#1B81A8' },
  '.cm-change-added.cm-change-by-agent': { backgroundColor: '#B180D7' },
  '.cm-change-modified.cm-change-by-agent': { background: 'repeating-linear-gradient(180deg, #B180D7 0 3px, transparent 3px 5px)' },
  '.cm-change-deleted': { height: '0', width: '0', marginTop: '-4px', borderTop: '4px solid transparent', borderBottom: '4px solid transparent', borderLeft: '6px solid #F14C4C' },
  '.cm-change-peek': { margin: '2px 0 4px', borderTop: '1px solid light-dark(#3d4b47, #3d3e44)', borderBottom: '1px solid light-dark(#3d4b47, #3d3e44)', backgroundColor: 'light-dark(#161e20, #222225)', fontFamily: 'var(--font-mono)' },
  '.cm-change-peek-head': { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 10px', color: 'light-dark(#aab6b1, #b9bac3)', fontSize: '11px' },
  '.cm-change-peek-head span': { flex: '1' },
  '.cm-change-peek-head button': { padding: '2px 8px', border: '1px solid light-dark(#4d5955, #636571)', borderRadius: '1px', backgroundColor: 'light-dark(#263134, #35353b)', color: '#e6e1d6', fontSize: '11px', cursor: 'pointer' },
  '.cm-change-peek-head button:hover': { borderColor: 'light-dark(#6fa9a0, #aecdc3)' },
  '.cm-change-peek-old': { margin: '0', padding: '4px 10px 6px', backgroundColor: 'rgba(241, 76, 76, 0.12)', color: '#d7b3ae', whiteSpace: 'pre', overflowX: 'auto' },
  // Lanes over the scrollbar: a thin, quiet strip on the left for the lines
  // you were pointed at (often a whole function), and the rest for changes,
  // drawn on top and bright so a one-line edit is never lost beside it.
  '.cm-overview-ruler': { position: 'absolute', top: '0', right: '0', bottom: '0', width: '14px', pointerEvents: 'none', zIndex: '3' },
  '.cm-overview-mark': { position: 'absolute' },
  '.cm-overview-target': { left: '0', width: '2px', backgroundColor: 'light-dark(rgba(101, 166, 157, 0.45), rgb(140 180 168 / 55%))', zIndex: '1' },
  '.cm-overview-added, .cm-overview-modified, .cm-overview-deleted': { left: '3px', right: '1px', minHeight: '4px', zIndex: '2', boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.55)' },
  '.cm-overview-added': { backgroundColor: '#3FB950' },
  '.cm-overview-modified': { backgroundColor: '#2F9BD1' },
  '.cm-overview-deleted': { backgroundColor: '#F85149', height: '4px !important' },
  '.cm-overview-by-agent.cm-overview-added, .cm-overview-by-agent.cm-overview-modified': { backgroundColor: '#C792EA' },
  '.cm-overview-search': { left: '3px', right: '1px', height: '2px !important', backgroundColor: '#E2A63A', zIndex: '3' },
}, { dark: true })

const targetLine = Decoration.line({ class: 'source-preview-line-highlighted' })

/** The pointed-at lines, which move with the code when lines above them change. */
function targetLines(start: number, end: number): Extension {
  const build = (state: EditorState): DecorationSet => {
    const ranges: Range<Decoration>[] = []
    const last = Math.min(end, state.doc.lines)
    for (let number = Math.max(1, start); number <= last; number++) ranges.push(targetLine.range(state.doc.line(number).from))
    return Decoration.set(ranges)
  }
  return StateField.define<DecorationSet>({
    create: build,
    update: (decorations, transaction) => decorations.map(transaction.changes),
    provide: field => EditorView.decorations.from(field),
  })
}

/** The highlight, and the scrollbar mark, for the lines someone pointed at; nothing for none. */
export function pointedAt(range: { start: number; end: number } | null): Extension {
  return range ? [targetLinesFacet.of(range), targetLines(range.start, range.end)] : []
}

export interface SourceEditorOptions {
  content: string
  /** The lines someone pointed at; null when the whole file was opened. */
  range: { start: number; end: number } | null
  /** Compartment-wrapped extensions the dialog reconfigures: language, read-only, diff. */
  dynamic: Extension
  onSave: () => boolean
  onChange: (state: EditorState) => void
  /** Ctrl+I, VS Code's inline-chat key: ask the agent about the selection. */
  onAsk?: () => boolean
  /** The cursor or selection moved, or the text changed: for the status line and breadcrumb. */
  onCursor?: (state: EditorState) => void
  /** Ctrl+click or F12 on a name: open its definition. */
  onDefinition?: (name: string, position: number) => void
}

const ambioLine = Decoration.line({ class: 'cm-ambio-written', attributes: { title: 'Ambio keeps this part up to date' } })
const ambioWritten = StateField.define<{ ranges: number[]; marks: DecorationSet }>({
  create: state => ambioRanges(state),
  update: (value, transaction) => transaction.docChanged ? ambioRanges(transaction.state) : value,
  provide: field => EditorView.decorations.from(field, value => value.marks),
})
function ambioRanges(state: EditorState) {
  const blocks = ambioBlocks(state.doc.toString())
  const starts = blocks.flatMap(({ from, to }) => {
    const lines: number[] = []
    for (let at = from; at <= to;) { const line = state.doc.lineAt(at); lines.push(line.from); at = line.to + 1 }
    return lines
  })
  return { ranges: blocks.flatMap(({ from, to }) => [from, to]), marks: Decoration.set(starts.map(at => ambioLine.range(at))) }
}
/**
 * The text Ambio's setup wrote in an instruction file: tinted, and left out of
 * any edit, since a changed block is one Ambio can no longer update. The file
 * as it is on disk still replaces it.
 */
export const lockAmbioText: Extension = [
  ambioWritten,
  EditorState.changeFilter.of(transaction => transaction.isUserEvent('disk') || transaction.startState.field(ambioWritten).ranges),
]

/** The identifier at a position, if any. */
export function nameAt(state: EditorState, position: number): string | null {
  const word = state.wordAt(position)
  const text = word ? state.sliceDoc(word.from, word.to) : ''
  return /^[A-Za-z_$][\w$]*$/.test(text) ? text : null
}

export function sourceEditorState({ content, range, dynamic, onSave, onChange, onAsk, onCursor, onDefinition }: SourceEditorOptions): EditorState {
  const indent = detectIndent(content)
  const definitionKeys = onDefinition ? [{
    key: 'F12',
    run: (view: EditorView) => {
      const at = view.state.selection.main.head
      const name = nameAt(view.state, at)
      if (name) onDefinition(name, at)
      return !!name
    },
  }] : []
  return EditorState.create({
    doc: content,
    extensions: [
      EditorState.lineSeparator.of(lineSeparatorOf(content)),
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      sourceChanges(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      syntaxHighlighting(darkModern, { fallback: true }),
      bracketMatching(),
      rectangularSelection(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      keymap.of([{ key: 'Mod-s', run: onSave, preventDefault: true }, ...(onAsk ? [{ key: 'Mod-i', run: onAsk, preventDefault: true }] : []), ...definitionKeys, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
      indentUnit.of(indent.unit),
      EditorState.tabSize.of(indent.unit === '\t' ? 4 : indent.unit.length),
      outlineField,
      pointedAt(range),
      EditorView.updateListener.of(update => {
        if (update.docChanged) onChange(update.state)
        if (update.docChanged || update.selectionSet) onCursor?.(update.state)
      }),
      EditorView.domEventHandlers({
        mousedown(event, view) {
          if (!onDefinition || event.button !== 0 || !(event.ctrlKey || event.metaKey)) return false
          const at = view.posAtCoords({ x: event.clientX, y: event.clientY })
          const name = at === null ? null : nameAt(view.state, at)
          if (!name || at === null) return false
          event.preventDefault()
          onDefinition(name, at)
          return true
        },
      }),
      theme,
      dynamic,
    ],
  })
}

/**
 * One file's change from Review Changes, read only: the file after, with what
 * it was before shown inline. Long unchanged stretches fold away.
 */
export function diffEditorState({ before, after, language }: { before: string; after: string; language: Extension }): EditorState {
  return EditorState.create({
    doc: after,
    extensions: [
      EditorState.lineSeparator.of(lineSeparatorOf(after || before)),
      EditorState.readOnly.of(true),
      lineNumbers(),
      highlightSpecialChars(),
      drawSelection(),
      syntaxHighlighting(darkModern, { fallback: true }),
      highlightSelectionMatches(),
      keymap.of([...defaultKeymap, ...searchKeymap]),
      // Changed lines are tinted; marking every changed word as well underlined whole files.
      unifiedMergeView({ original: before, mergeControls: false, gutter: true, highlightChanges: false, collapseUnchanged: { margin: 3, minSize: 8 } }),
      theme,
      language,
    ],
  })
}

/**
 * The edit that turns the editor's text into new content (the file as it is
 * on disk now) by changing only what differs, so the cursor, folds and marks
 * on untouched lines stay where they are. Compared as the editor's own lines,
 * so the file's line breaks are never rewritten.
 */
export function replaceWithin(state: EditorState, content: string): TransactionSpec {
  const next = state.toText(content)
  const changes = diff(state.doc.toString(), next.toString())
    .map(change => ({ from: change.fromA, to: change.toA, insert: next.slice(change.fromB, change.toB) }))
  return { changes, userEvent: 'disk' }
}

/** Put the first pointed-at line in the middle of the view, with the cursor on it. */
export function revealLine(view: EditorView, line: number): void {
  if (line < 1 || line > view.state.doc.lines) return
  const at = view.state.doc.line(line).from
  view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) })
}
