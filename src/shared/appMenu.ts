// The application's commands and menus, described once.
//
// Every surface reads this: the native macOS menu bar, the menu bar drawn in
// the custom title bar on Windows and Linux, the command palette, keyboard
// shortcuts and the shortcut reference. A command added here appears in all
// of them, with the same name and the same key.

/** Contextual sheet actions share their wording across the rail's menus. */
/** The sheet rail's + menu: what a new overlay sheet starts with. */
export const NEW_SHEET_KINDS = {
  blank: { label: 'Blank sheet', hint: 'Start empty and draw' },
  floor: { label: 'Copy of the Floor', hint: 'Everything on the map, kept live' },
} as const

export const SHEET_ACTIONS = {
  rename: 'Rename…',
  discuss: 'Discuss or implement…',
  delete: 'Delete sheet…',
} as const

export const PROJECT_SEARCH_LABEL = 'Search the project'

/** What a conversation's row in the Sessions list can do. */
export const SESSION_ACTIONS = {
  rename: 'Rename…',
  pin: 'Pin',
  unpin: 'Unpin',
  delete: 'Delete conversation…',
} as const

/** Continuous pan keys for the map canvas. */
export const CANVAS_PAN_KEYS = {
  left: ['a', 'ArrowLeft'],
  right: ['d', 'ArrowRight'],
  up: ['w', 'ArrowUp'],
  down: ['s', 'ArrowDown'],
} as const

export type CommandId =
  | 'app.about'
  | 'app.settings'
  | 'app.checkUpdates'
  | 'project.new'
  | 'edit.undo'
  | 'edit.redo'
  | 'project.open'
  | 'project.openFile'
  | 'project.reveal'
  | 'project.exportMap'
  | 'project.importMap'
  | 'project.clearRecent'
  | 'go.floor'
  | 'go.nextSheet'
  | 'go.previousSheet'
  | 'map.newSheet'
  | 'map.copySheetMarkdown'
  | 'map.copyMermaid'
  | 'map.importSheetMarkdown'
  | 'map.addInfra'
  | 'map.addNote'
  | 'map.lasso'
  | 'map.tidy'
  | 'view.zoomMapIn'
  | 'view.zoomMapOut'
  | 'view.sheetRelationships'
  | 'view.infrastructure'
  | 'project.settings'
  | 'project.reindex'
  | 'project.close'
  | 'view.commandPalette'
  | 'view.search'
  | 'view.fitView'
  | 'view.terminal'
  | 'view.browser'
  | 'view.code'
  | 'view.map'
  | 'view.documents'
  | 'view.explorer'
  | 'view.zoomSelection'
  | 'view.panelSheetRail'
  | 'view.sessions'
  | 'view.panelDetail'
  | 'project.stopIndexing'
  | 'investigation.record'
  | 'investigation.browse'
  | 'agent.architectureDraft'
  | 'view.reviewChanges'
  | 'view.memory'
  | 'view.checkouts'
  | 'view.zoomIn'
  | 'view.zoomOut'
  | 'view.resetZoom'
  | 'view.fullScreen'
  | 'agent.message'
  | 'agent.newConversation'
  | 'agent.connect'
  | 'agent.mcpServers'
  | 'agent.guidedSetup'
  | 'project.map'
  | 'help.shortcuts'
  | 'help.whatsNew'
  | 'help.tour'
  | 'help.tourReset'
  | 'help.docs'
  | 'help.reportBug'
  | 'help.feedback'
  | 'help.copyDiagnostics'
  | 'help.openLogs'
  | 'help.privacy'
  | 'help.license'
  | 'help.acknowledgements'

/** Standard edit and window actions the platform performs itself. */
export type SystemRole =
  | 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'
  | 'quit' | 'hide' | 'hideOthers' | 'unhide' | 'services'
  | 'minimize' | 'zoom' | 'front' | 'close'
  | 'reload' | 'toggleDevTools'

export interface CommandSpec {
  id: CommandId
  label: string
  /** Electron accelerator syntax, e.g. "CmdOrCtrl+Shift+P". */
  accelerator?: string
  /** Only meaningful with a project open. */
  needsProject?: boolean
  /** Hidden from the command palette (it would only open itself). */
  paletteHidden?: boolean
}

export const COMMANDS: Record<CommandId, CommandSpec> = {
  'app.about': { id: 'app.about', label: 'About Ambio' },
  'app.settings': { id: 'app.settings', label: 'Settings…', accelerator: 'CmdOrCtrl+,' },
  'app.checkUpdates': { id: 'app.checkUpdates', label: 'Check for Updates…' },
  // Text fields keep their own undo; on the canvas these step through map changes.
  'edit.undo': { id: 'edit.undo', label: 'Undo', accelerator: 'CmdOrCtrl+Z' },
  'edit.redo': { id: 'edit.redo', label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z' },
  'project.new': { id: 'project.new', label: 'New Project…', accelerator: 'CmdOrCtrl+N' },
  'project.open': { id: 'project.open', label: 'Open Folder…', accelerator: 'CmdOrCtrl+O' },
  'project.openFile': { id: 'project.openFile', label: 'Open File…', accelerator: 'CmdOrCtrl+Alt+O' },
  'project.map': { id: 'project.map', label: 'Map Project…', needsProject: true },
  'project.reveal': { id: 'project.reveal', label: 'Reveal Project Folder', needsProject: true },
  'project.exportMap': { id: 'project.exportMap', label: 'Export Map…', needsProject: true },
  'project.importMap': { id: 'project.importMap', label: 'Import Map…' },
  'project.settings': { id: 'project.settings', label: 'Project Settings…', needsProject: true },
  'project.reindex': { id: 'project.reindex', label: 'Re-index Project', needsProject: true },
  'project.clearRecent': { id: 'project.clearRecent', label: 'Clear Recently Opened' },
  'go.floor': { id: 'go.floor', label: 'The Floor', accelerator: 'CmdOrCtrl+1', needsProject: true },
  'go.nextSheet': { id: 'go.nextSheet', label: 'Next Sheet', accelerator: 'CmdOrCtrl+]', needsProject: true },
  'go.previousSheet': { id: 'go.previousSheet', label: 'Previous Sheet', accelerator: 'CmdOrCtrl+[', needsProject: true },
  'map.newSheet': { id: 'map.newSheet', label: 'New Sheet…', accelerator: 'CmdOrCtrl+T', needsProject: true },
  'map.importSheetMarkdown': { id: 'map.importSheetMarkdown', label: 'New Sheet from Markdown…', needsProject: true },
  'map.copySheetMarkdown': { id: 'map.copySheetMarkdown', label: 'Copy Sheet as Markdown', needsProject: true },
  'map.copyMermaid': { id: 'map.copyMermaid', label: 'Copy Map as Mermaid', needsProject: true },
  'map.addNote': { id: 'map.addNote', label: 'Add Note', needsProject: true },
  'map.addInfra': { id: 'map.addInfra', label: 'Add Infrastructure…', needsProject: true },
  'map.lasso': { id: 'map.lasso', label: 'Lasso Select', needsProject: true },
  'map.tidy': { id: 'map.tidy', label: 'Tidy Layout', accelerator: 'CmdOrCtrl+Shift+L', needsProject: true },
  'project.close': { id: 'project.close', label: 'Close Project', accelerator: 'CmdOrCtrl+Shift+W', needsProject: true },
  'view.commandPalette': { id: 'view.commandPalette', label: 'Command Palette…', accelerator: 'CmdOrCtrl+Shift+P', paletteHidden: true },
  'view.search': { id: 'view.search', label: `${PROJECT_SEARCH_LABEL}…`, accelerator: 'CmdOrCtrl+K', needsProject: true },
  // The map owns the plain zoom keys; the whole interface zooms with Alt added.
  'view.fitView': { id: 'view.fitView', label: 'Fit Map to Window', accelerator: 'CmdOrCtrl+0', needsProject: true },
  'view.zoomSelection': { id: 'view.zoomSelection', label: 'Zoom to Selection', accelerator: 'CmdOrCtrl+Shift+0', needsProject: true },
  // Show or hide; the choice is remembered (renderer store/panelStore.ts).
  'view.panelSheetRail': { id: 'view.panelSheetRail', label: 'Drawings', needsProject: true },
  'view.sessions': { id: 'view.sessions', label: 'Sessions', needsProject: true },
  'view.panelDetail': { id: 'view.panelDetail', label: 'Detail Panel', needsProject: true },
  'project.stopIndexing': { id: 'project.stopIndexing', label: 'Stop Reading Project', needsProject: true },
  'investigation.record': { id: 'investigation.record', label: 'Start / Stop Recording', needsProject: true },
  'investigation.browse': { id: 'investigation.browse', label: 'Saved Investigations…', needsProject: true },
  'agent.architectureDraft': { id: 'agent.architectureDraft', label: 'Architecture Draft…', needsProject: true },
  'view.zoomMapIn': { id: 'view.zoomMapIn', label: 'Zoom In Map', accelerator: 'CmdOrCtrl+=', needsProject: true },
  'view.zoomMapOut': { id: 'view.zoomMapOut', label: 'Zoom Out Map', accelerator: 'CmdOrCtrl+-', needsProject: true },
  'view.sheetRelationships': { id: 'view.sheetRelationships', label: 'Show All Sheet Relationships', needsProject: true },
  'view.infrastructure': { id: 'view.infrastructure', label: 'Infrastructure', accelerator: 'CmdOrCtrl+Shift+E', needsProject: true },
  'view.terminal': { id: 'view.terminal', label: 'Toggle Terminal', accelerator: 'Ctrl+`', needsProject: true },
  'view.browser': { id: 'view.browser', label: 'Toggle Browser', needsProject: true },
  'view.code': { id: 'view.code', label: 'Code', needsProject: true },
  'view.map': { id: 'view.map', label: 'Map', needsProject: true },
  'view.documents': { id: 'view.documents', label: 'Documents', accelerator: 'CmdOrCtrl+Shift+D', needsProject: true },
  'view.explorer': { id: 'view.explorer', label: 'Model Explorer', accelerator: 'CmdOrCtrl+Shift+O', needsProject: true },
  'view.reviewChanges': { id: 'view.reviewChanges', label: 'Review Changes', needsProject: true },
  'view.memory': { id: 'view.memory', label: 'Memory', needsProject: true },
  // The branch chip's popover: every checkout of the project (GIT_AND_PROJECT_SHAPES).
  'view.checkouts': { id: 'view.checkouts', label: 'Branches and Worktrees…', accelerator: 'CmdOrCtrl+Shift+B', needsProject: true },
  'view.zoomIn': { id: 'view.zoomIn', label: 'Zoom In Interface', accelerator: 'CmdOrCtrl+Alt+=' },
  'view.zoomOut': { id: 'view.zoomOut', label: 'Zoom Out Interface', accelerator: 'CmdOrCtrl+Alt+-' },
  'view.resetZoom': { id: 'view.resetZoom', label: 'Actual Size Interface', accelerator: 'CmdOrCtrl+Alt+0' },
  'view.fullScreen': { id: 'view.fullScreen', label: 'Toggle Full Screen', accelerator: 'F11' },
  'agent.message': { id: 'agent.message', label: 'Message Agent…', accelerator: 'CmdOrCtrl+Enter', needsProject: true },
  'agent.newConversation': { id: 'agent.newConversation', label: 'New Conversation', accelerator: 'CmdOrCtrl+Shift+N', needsProject: true },
  'agent.connect': { id: 'agent.connect', label: 'Agents…' },
  'agent.mcpServers': { id: 'agent.mcpServers', label: 'MCP Servers…' },
  'agent.guidedSetup': { id: 'agent.guidedSetup', label: 'Set Up Agent…', needsProject: true },
  'help.shortcuts': { id: 'help.shortcuts', label: 'Keyboard Shortcuts', accelerator: 'CmdOrCtrl+/' },
  'help.whatsNew': { id: 'help.whatsNew', label: "What's New" },
  // The tour runs in the tutorial project, so both work from the launcher too.
  'help.tour': { id: 'help.tour', label: 'Getting Started' },
  'help.tourReset': { id: 'help.tourReset', label: 'Start Tutorial Over' },
  'help.docs': { id: 'help.docs', label: 'Documentation' },
  'help.reportBug': { id: 'help.reportBug', label: 'Report a Bug…' },
  'help.feedback': { id: 'help.feedback', label: 'Send Feedback…' },
  'help.copyDiagnostics': { id: 'help.copyDiagnostics', label: 'Copy Diagnostics' },
  'help.openLogs': { id: 'help.openLogs', label: 'Open Logs Folder' },
  'help.privacy': { id: 'help.privacy', label: 'Privacy' },
  'help.license': { id: 'help.license', label: 'License' },
  'help.acknowledgements': { id: 'help.acknowledgements', label: 'Acknowledgements' },
}

export type MenuEntry =
  | { kind: 'command'; id: CommandId }
  /** The recently opened projects, filled in by whoever draws the menu. */
  | { kind: 'recent' }
  | { kind: 'role'; role: SystemRole; label: string; accelerator?: string }
  | { kind: 'separator' }
  /** A submenu of commands (View → Panels ▸). */
  | { kind: 'group'; label: string; entries: CommandId[] }

/** Every command in a list of entries, including those inside groups. */
export function commandIds(entries: MenuEntry[]): CommandId[] {
  return entries.flatMap(entry =>
    entry.kind === 'command' ? [entry.id] : entry.kind === 'group' ? entry.entries : [])
}

export interface MenuSection {
  id: 'app' | 'file' | 'edit' | 'view' | 'go' | 'map' | 'tools' | 'agent' | 'window' | 'help'
  label: string
  entries: MenuEntry[]
}

export type MenuPlatform = 'darwin' | 'win32' | 'linux'

export const TEXT_EDIT_ACTIONS = {
  undo: COMMANDS['edit.undo'],
  redo: COMMANDS['edit.redo'],
  cut: { label: 'Cut', accelerator: 'CmdOrCtrl+X' },
  copy: { label: 'Copy', accelerator: 'CmdOrCtrl+C' },
  paste: { label: 'Paste', accelerator: 'CmdOrCtrl+V' },
  selectAll: { label: 'Select All', accelerator: 'CmdOrCtrl+A' },
}

export type TextEditAction = keyof typeof TEXT_EDIT_ACTIONS

export interface NativeTextFieldMenu {
  x: number
  y: number
  enabled: Record<TextEditAction, boolean>
  spelling?: { id: number; suggestions: string[] }
}

const command = (id: CommandId): MenuEntry => ({ kind: 'command', id })
const role = (value: SystemRole, label: string, accelerator?: string): MenuEntry =>
  ({ kind: 'role', role: value, label, accelerator })
const separator: MenuEntry = { kind: 'separator' }

/**
 * The menu bar for one platform. macOS keeps app-level items (About,
 * Settings, Quit) in the application menu; Windows and Linux put them in
 * File and Help, where users of those systems look for them.
 */
export function buildMenu(platform: MenuPlatform, options: { developer?: boolean } = {}): MenuSection[] {
  const mac = platform === 'darwin'
  const sections: MenuSection[] = []

  if (mac) {
    sections.push({
      id: 'app', label: 'Ambio', entries: [
        command('app.about'), separator,
        command('app.settings'), command('app.checkUpdates'), separator,
        role('services', 'Services'), separator,
        role('hide', 'Hide Ambio', 'Cmd+H'), role('hideOthers', 'Hide Others', 'Cmd+Alt+H'), role('unhide', 'Show All'), separator,
        role('quit', 'Quit Ambio', 'Cmd+Q'),
      ],
    })
  }

  sections.push({
    id: 'file', label: 'File', entries: [
      command('project.new'), command('project.open'), command('project.openFile'), { kind: 'recent' }, separator,
      command('project.settings'), command('project.map'), command('project.reindex'), command('project.stopIndexing'), command('project.reveal'), separator,
      command('project.exportMap'), command('project.importMap'), separator, command('project.close'),
      ...(mac ? [] : [separator, command('app.settings'), separator, role('quit', 'Exit', 'Alt+F4')]),
    ],
  })

  sections.push({
    id: 'edit', label: 'Edit', entries: [
      command('edit.undo'), command('edit.redo'), separator,
      ...(['cut', 'copy', 'paste', 'selectAll'] as const).map(action =>
        role(action, TEXT_EDIT_ACTIONS[action].label, TEXT_EDIT_ACTIONS[action].accelerator)),
    ],
  })

  sections.push({
    id: 'view', label: 'View', entries: [
      command('view.commandPalette'), command('view.search'), command('view.map'), command('view.code'), separator,
      {
        kind: 'group', label: 'Panels', entries: [
          'view.panelSheetRail', 'view.sessions', 'view.infrastructure', 'view.terminal', 'view.browser', 'view.documents', 'view.explorer',
          'view.sheetRelationships', 'view.panelDetail',
        ],
      },
      separator,
      command('view.fitView'), command('view.zoomSelection'), command('view.zoomMapIn'), command('view.zoomMapOut'), separator,
      command('view.zoomIn'), command('view.zoomOut'), command('view.resetZoom'), separator,
      command('view.fullScreen'),
      ...(options.developer
        ? [separator, role('reload', 'Reload Window', 'CmdOrCtrl+R'), role('toggleDevTools', 'Toggle Developer Tools', mac ? 'Cmd+Alt+I' : 'Ctrl+Shift+I')]
        : []),
    ],
  })

  sections.push({
    id: 'go', label: 'Go', entries: [
      command('go.floor'), command('go.nextSheet'), command('go.previousSheet'), separator,
      command('view.checkouts'), command('view.search'),
    ],
  })

  sections.push({
    id: 'map', label: 'Map', entries: [
      command('map.newSheet'), command('map.importSheetMarkdown'), command('map.copySheetMarkdown'), command('map.copyMermaid'), separator,
      command('map.addInfra'), command('map.addNote'), command('map.lasso'), command('map.tidy'), separator,
      command('view.reviewChanges'),
    ],
  })

  sections.push({
    id: 'tools', label: 'Tools', entries: [
      command('investigation.record'), command('investigation.browse'),
    ],
  })

  sections.push({
    id: 'agent', label: 'Agent', entries: [
      command('agent.newConversation'), command('agent.message'), command('agent.architectureDraft'), command('view.memory'), separator, command('agent.connect'), command('agent.mcpServers'), command('agent.guidedSetup'),
    ],
  })

  if (mac) {
    sections.push({
      id: 'window', label: 'Window', entries: [
        role('minimize', 'Minimize', 'Cmd+M'), role('zoom', 'Zoom'), role('close', 'Close Window', 'Cmd+W'), separator,
        role('front', 'Bring All to Front'),
      ],
    })
  }

  sections.push({
    id: 'help', label: 'Help', entries: [
      command('help.shortcuts'), command('help.tour'), command('help.tourReset'), command('help.docs'), command('help.whatsNew'), separator,
      command('help.feedback'), command('help.reportBug'), command('help.copyDiagnostics'), command('help.openLogs'), separator,
      command('help.privacy'), command('help.license'), command('help.acknowledgements'),
      ...(mac ? [] : [separator, command('app.checkUpdates'), command('app.about')]),
    ],
  })

  return sections
}

// ─── Accelerators ───────────────────────────────────────────────────────────

export interface KeyEventLike {
  key: string
  code?: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
}

interface ParsedAccelerator {
  key: string
  meta: boolean
  ctrl: boolean
  shift: boolean
  alt: boolean
}

function parseAccelerator(accelerator: string, platform: MenuPlatform): ParsedAccelerator {
  const parts = accelerator.split('+')
  // "CmdOrCtrl+=" splits cleanly; "CmdOrCtrl++" would not, and is not used.
  const key = parts.pop() ?? ''
  const parsed: ParsedAccelerator = { key: key.toLowerCase(), meta: false, ctrl: false, shift: false, alt: false }
  for (const modifier of parts) {
    switch (modifier.toLowerCase()) {
      case 'cmdorctrl':
      case 'commandorcontrol':
        if (platform === 'darwin') parsed.meta = true
        else parsed.ctrl = true
        break
      case 'cmd':
      case 'command':
        parsed.meta = true
        break
      case 'ctrl':
      case 'control':
        parsed.ctrl = true
        break
      case 'shift':
        parsed.shift = true
        break
      case 'alt':
      case 'option':
        parsed.alt = true
        break
    }
  }
  return parsed
}

/** Physical-key fallbacks for layouts where Shift changes the produced key. */
const DIGIT_CODES: Record<string, string> = {
  '0': 'Digit0', '1': 'Digit1', '2': 'Digit2', '3': 'Digit3', '4': 'Digit4',
  '5': 'Digit5', '6': 'Digit6', '7': 'Digit7', '8': 'Digit8', '9': 'Digit9',
  '=': 'Equal', '-': 'Minus', '/': 'Slash', ',': 'Comma', '`': 'Backquote',
}

export function matchesAccelerator(event: KeyEventLike, accelerator: string, platform: MenuPlatform): boolean {
  const wanted = parseAccelerator(accelerator, platform)
  if (event.metaKey !== wanted.meta || event.ctrlKey !== wanted.ctrl || event.altKey !== wanted.alt) return false
  if (event.shiftKey !== wanted.shift) return false
  const key = event.key.toLowerCase()
  if (key === wanted.key) return true
  if (wanted.key === 'enter' && key === 'enter') return true
  const code = DIGIT_CODES[wanted.key]
  if (code && event.code === code) return true
  // "CmdOrCtrl+=" should also answer to the "+" users see on that key.
  if (wanted.key === '=' && key === '+') return true
  return false
}

/** The command a key press invokes, if any. */
export function commandForKey(event: KeyEventLike, platform: MenuPlatform): CommandId | null {
  for (const spec of Object.values(COMMANDS)) {
    if (spec.accelerator && matchesAccelerator(event, spec.accelerator, platform)) return spec.id
  }
  return null
}

/** How a shortcut is written for people: ⌘⇧P on macOS, Ctrl+Shift+P elsewhere. */
export function formatAccelerator(accelerator: string, platform: MenuPlatform): string {
  const parsed = parseAccelerator(accelerator, platform)
  const key = parsed.key.length === 1 ? parsed.key.toUpperCase() : parsed.key[0].toUpperCase() + parsed.key.slice(1)
  if (platform === 'darwin') {
    return `${parsed.ctrl ? '⌃' : ''}${parsed.alt ? '⌥' : ''}${parsed.shift ? '⇧' : ''}${parsed.meta ? '⌘' : ''}${key === 'Enter' ? '↩' : key}`
  }
  return [parsed.ctrl && 'Ctrl', parsed.alt && 'Alt', parsed.shift && 'Shift', parsed.meta && 'Win', key]
    .filter(Boolean).join('+')
}

/**
 * Commands for the palette, filtered by a query over their names. Names that
 * start with what was typed come first, then names with a word starting with
 * it, then any other match - so "set" finds Settings before "Reset".
 */
export function paletteCommands(query: string, projectOpen: boolean): CommandSpec[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const scored: Array<{ spec: CommandSpec; score: number; order: number }> = []
  Object.values(COMMANDS).forEach((spec, order) => {
    if (spec.paletteHidden || (spec.needsProject && !projectOpen)) return
    const label = spec.label.toLowerCase()
    const labelWords = label.split(/[^a-z0-9]+/).filter(Boolean)
    let score = 0
    for (const word of words) {
      if (label.startsWith(word)) continue
      if (labelWords.some(labelWord => labelWord.startsWith(word))) { score += 1; continue }
      if (label.includes(word)) { score += 2; continue }
      return
    }
    scored.push({ spec, score, order })
  })
  return scored.sort((left, right) => left.score - right.score || left.order - right.order).map(entry => entry.spec)
}
