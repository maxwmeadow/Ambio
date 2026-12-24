// User preferences. Stored in ~/.ambio/settings.json beside other app state
// (the resume marker lives there too), so unknown keys are always preserved.

export type ThemePreference = 'system' | 'light' | 'dark'

export interface AppSettings {
  /** Global desktop appearance. */
  theme: ThemePreference
  /** Open the project you last had open when Ambio starts. */
  reopenLastProject: boolean
  /** Look for new versions on GitHub Releases in the background. */
  checkForUpdates: boolean
  /** Update the agent CLIs Ambio runs while they are idle. */
  updateAgents: boolean
  /** The agent new conversations start with where no other was chosen; '' picks one that is ready. */
  defaultAgent: string
  /** Interface zoom factor, 0.8-1.5. */
  uiZoom: number
  /** 'system' follows the OS setting; 'always' reduces motion regardless. */
  reduceMotion: 'system' | 'always'
  /** Show Reload and Developer Tools in the View menu. */
  developerMenu: boolean
  /** Where "Open in Editor" opens source files: 'auto' or an editor id. */
  editor: string
  /** A system notification when an agent picks up or answers a work order while Ambio is in the background. */
  workOrderNotifications: boolean
  /**
   * Agents in the Browser panel: 'own' gives them a profile of their own,
   * signed out of everything; 'shared' lets them use the person's sign-ins;
   * 'off' turns the browser tool off.
   */
  agentBrowser: 'own' | 'shared' | 'off'
  /** Codex's own memory in the sessions Ambio starts: 'auto' is on unless Codex's config turns it off. */
  codexMemory: 'auto' | 'on' | 'off'
  /** The same for Grok Build, whose memory is off until asked for. */
  grokMemory: 'auto' | 'on' | 'off'
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  reopenLastProject: true,
  checkForUpdates: true,
  updateAgents: true,
  defaultAgent: '',
  uiZoom: 1,
  reduceMotion: 'system',
  developerMenu: false,
  editor: 'auto',
  workOrderNotifications: true,
  agentBrowser: 'own',
  codexMemory: 'auto',
  grokMemory: 'auto',
}

export const UI_ZOOM_MIN = 0.8
export const UI_ZOOM_MAX = 1.5
export const UI_ZOOM_STEP = 0.1

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.round(Math.min(UI_ZOOM_MAX, Math.max(UI_ZOOM_MIN, value)) * 100) / 100
}

/** Settings from whatever is on disk: invalid values fall back to defaults. */
export function normalizeSettings(raw: unknown): AppSettings {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const bool = (key: keyof AppSettings) =>
    typeof source[key] === 'boolean' ? source[key] as boolean : DEFAULT_SETTINGS[key] as boolean
  return {
    theme: source.theme === 'light' || source.theme === 'dark' ? source.theme : DEFAULT_SETTINGS.theme,
    reopenLastProject: bool('reopenLastProject'),
    checkForUpdates: bool('checkForUpdates'),
    updateAgents: bool('updateAgents'),
    defaultAgent: typeof source.defaultAgent === 'string' && /^@?[a-z0-9-]{1,40}$/.test(source.defaultAgent) ? source.defaultAgent : '',
    uiZoom: typeof source.uiZoom === 'number' ? clampZoom(source.uiZoom) : DEFAULT_SETTINGS.uiZoom,
    reduceMotion: source.reduceMotion === 'always' ? 'always' : 'system',
    developerMenu: bool('developerMenu'),
    editor: typeof source.editor === 'string' && /^[a-z0-9-]{1,32}$/.test(source.editor) ? source.editor : 'auto',
    workOrderNotifications: bool('workOrderNotifications'),
    agentBrowser: source.agentBrowser === 'shared' || source.agentBrowser === 'off' ? source.agentBrowser : 'own',
    codexMemory: source.codexMemory === 'on' || source.codexMemory === 'off' ? source.codexMemory : 'auto',
    grokMemory: source.grokMemory === 'on' || source.grokMemory === 'off' ? source.grokMemory : 'auto',
  }
}

/** Apply a patch, keeping only known keys with valid values. */
export function patchSettings(current: AppSettings, patch: Partial<AppSettings>): AppSettings {
  return normalizeSettings({ ...current, ...patch })
}
