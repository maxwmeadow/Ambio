/**
 * What only a mounted editor or terminal knows, for the `screen` tool: each
 * registers a reader while it is there (agentScreen.ts asks them).
 */

export interface EditorSpot { line: number; selected?: { start: number; end: number; text: string } }
/** By editor tab id. */
export const openEditors = new Map<string, () => EditorSpot | null>()

/** By terminal session id: its text, one entry per line as it was printed. */
export const openTerminals = new Map<string, () => string[]>()

/** The document open in Documents, by file id. */
let document: string | null = null
export function publishDocument(fileId: string | null): void { document = fileId }
export const openDocumentId = () => document

export interface TerminalTab { id: string; shell: string; exitCode?: number }
let terminals: { workspaceId: string; tabs: TerminalTab[]; active: string } | null = null
export function publishTerminals(next: typeof terminals): void { terminals = next }
export function terminalTabs(workspaceId: string) { return terminals?.workspaceId === workspaceId ? terminals : null }
