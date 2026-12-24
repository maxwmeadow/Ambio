import { DisclosureSummary } from '../components/ui/Chevron'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { COMMANDS, buildMenu, commandForKey, commandIds, formatAccelerator, paletteCommands, type CommandId } from '../../shared/appMenu'
import { DEFAULT_SETTINGS, UI_ZOOM_MAX, UI_ZOOM_MIN, type AppSettings, type ThemePreference } from '../../shared/appSettings'
import { useTutorialStore } from '../store/tutorialStore'
import { TOUR_STOPS, TUTORIAL_PROJECT_ID } from '../../shared/tutorial'
import { projectUsesBlankSetup, sourceBoundariesAreComplete } from '../../shared/projectLifecycle'
import { useGraphStore } from '../store/graphStore'
import { currentPlatform, emitCommand, useCommandHandlers } from './commands'
import { AgentConnections } from '../components/AgentConnections'
import { AgentSetup } from '../components/AgentSetup'
import { useResumeEnabled } from '../components/UsageLimitNotice'
import { AmbioWordmark } from '../components/ui/AmbioBrand'
import { ChatProviderSettings } from '../components/ChatProviderSettings'
import { AccountNavButton, AccountSettings } from '../components/AccountSettings'
import { SettingsGroup, SettingsHead } from '../components/SettingsPage'
import { DeviceSettings } from '../components/DeviceSettings'
import { TeamSettings } from '../components/AgentTeams'
import { AMBIO_CHAT_CLIENT } from '../../shared/agentTeams'
import { Select } from '../components/ui/Select'
import { ToolServerSettings } from '../components/ToolServerSettings'
import { CHAT_PROVIDERS_CHANGED } from '../components/AgentChatPanel'
import { OPEN_AGENT_SETTINGS, OPEN_MODEL_SERVICES, OPEN_TEAM_SETTINGS, type ModelServiceSetupRequest } from '../modelServiceNavigation'
import type { ChatProvider } from '../../shared/agentChat'

const MarkdownView = lazy(() => import('../components/MarkdownView').then(module => ({ default: module.MarkdownView })))

type Dialog = 'palette' | 'settings' | 'agentSetup' | 'shortcuts' | 'about' | 'acknowledgements' | 'whatsNew' | null

function isEditable(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  const tag = element?.tagName?.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(element?.isContentEditable)
}

/**
 * Owns every command shortcut and the app-level dialogs (command palette,
 * Settings, Keyboard Shortcuts, About). Mounted once, above every screen.
 */
export function GlobalCommands() {
  const projectOpen = useGraphStore(state => state.currentProject !== null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general')
  const [modelServiceSetup, setModelServiceSetup] = useState<ModelServiceSetupRequest>()
  // A team whose page Settings opens on, from the message box.
  const [teamToEdit, setTeamToEdit] = useState<{ id: string; at: number }>()
  const [agentToSetUp, setAgentToSetUp] = useState<{ id: string; at: number }>()
  // Settings opened from agent setup, to connect a model, returns to it.
  const returnToSetup = useRef(false)
  const shownDialog = useRef<Dialog>(null)
  shownDialog.current = dialog
  const [toast, setToast] = useState<string | null>(null)
  const [whatsNew, setWhatsNew] = useState<{ version: string; notes: string } | null>(null)

  // After an update, the release notes for the new version, once.
  useEffect(() => {
    void window.ambio?.takeWhatsNew?.().then(notes => {
      if (!notes) return
      setWhatsNew(notes)
      setDialog('whatsNew')
    })
  }, [])
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const platform = currentPlatform()

  const say = (message: string) => {
    setToast(message)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 2600)
  }

  // Keys → commands. Commands with a Cmd/Ctrl modifier work everywhere; bare
  // keys (Shift+1) never fire while typing.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const tour = useTutorialStore.getState()
      if (event.defaultPrevented || event.repeat || tour.welcome) return
      const id = commandForKey(event, platform)
      if (!id || (tour.open && !TOUR_STOPS[tour.stop].shortcuts?.includes(id))) return
      // The terminal owns editing, signals and shell shortcuts. Only its toggle
      // and the command palette escape to Ambio while it has keyboard focus.
      if ((event.target as Element)?.closest?.('.ambio-terminal__screen') && id !== 'view.terminal' && id !== 'view.commandPalette') return
      const spec = COMMANDS[id]
      const modified = event.metaKey || event.ctrlKey
      if (!modified && isEditable(event.target)) return
      // A text field's own undo history answers its undo keys.
      if ((id === 'edit.undo' || id === 'edit.redo') && isEditable(event.target)) return
      if (spec.needsProject && !useGraphStore.getState().currentProject) return
      event.preventDefault()
      emitCommand(id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [platform])

  // The native macOS menu reports clicks here.
  useEffect(() => window.ambio?.onMenuCommand?.(id => {
    const tour = useTutorialStore.getState()
    if (tour.welcome || (tour.open && !TOUR_STOPS[tour.stop].shortcuts?.includes(id))) return
    emitCommand(id)
  }), [])

  // Project commands enable and disable with the project.
  useEffect(() => { void window.ambio?.setMenuState?.({ projectOpen }) }, [projectOpen])
  // Connection links carry their destination through Settings to the actual form.
  useEffect(() => {
    const open = (event: Event) => {
      returnToSetup.current = shownDialog.current === 'agentSetup'
      setAgentToSetUp(undefined)
      setModelServiceSetup({ ...(event as CustomEvent<ModelServiceSetupRequest>).detail })
      setSettingsSection('connections'); setDialog('settings')
    }
    window.addEventListener(OPEN_MODEL_SERVICES, open)
    const openTeam = (event: Event) => {
      setModelServiceSetup(undefined)
      setAgentToSetUp(undefined)
      setTeamToEdit({ id: (event as CustomEvent<{ teamId: string }>).detail.teamId, at: Date.now() })
      setSettingsSection('teams'); setDialog('settings')
    }
    window.addEventListener(OPEN_TEAM_SETTINGS, openTeam)
    const openAgent = (event: Event) => {
      setModelServiceSetup(undefined)
      setAgentToSetUp({ id: (event as CustomEvent<{ clientId: string }>).detail.clientId, at: Date.now() })
      setSettingsSection('agents'); setDialog('settings')
    }
    window.addEventListener(OPEN_AGENT_SETTINGS, openAgent)
    return () => {
      window.removeEventListener(OPEN_MODEL_SERVICES, open)
      window.removeEventListener(OPEN_TEAM_SETTINGS, openTeam)
      window.removeEventListener(OPEN_AGENT_SETTINGS, openAgent)
    }
  }, [])

  useCommandHandlers({
    'view.commandPalette': () => setDialog(current => (current === 'palette' ? null : 'palette')),
    'app.settings': () => { setModelServiceSetup(undefined); setSettingsSection('general'); setDialog('settings') },
    // Agent connections are a section of Settings, with or without a project.
    'agent.connect': () => { setModelServiceSetup(undefined); setAgentToSetUp(undefined); setSettingsSection('agents'); setDialog('settings') },
    // Getting an agent ready, with or without a project.
    'agent.guidedSetup': () => setDialog('agentSetup'),
    // The MCP servers every agent gets (Ambio tools); also /mcp in the message box.
    'agent.mcpServers': () => { setModelServiceSetup(undefined); setSettingsSection('mcp'); setDialog('settings') },
    'help.shortcuts': () => setDialog(current => (current === 'shortcuts' ? null : 'shortcuts')),
    'app.about': () => setDialog('about'),
    'app.checkUpdates': () => {
      if (!window.ambio) return
      say('Checking for updates…')
      void window.ambio.checkForUpdates().then(result => {
        say({
          'up-to-date': 'Ambio is up to date.',
          available: 'A new version is available - see the update notice.',
          unavailable: 'Updates are checked in installed builds only.',
          failed: 'Could not check for updates. Try again later.',
        }[result])
      })
    },
    'view.zoomIn': () => { void window.ambio?.zoom('in').then(factor => say(`Interface zoom ${Math.round(factor * 100)}%`)) },
    'view.zoomOut': () => { void window.ambio?.zoom('out').then(factor => say(`Interface zoom ${Math.round(factor * 100)}%`)) },
    'view.resetZoom': () => { void window.ambio?.zoom('reset').then(() => say('Interface zoom 100%')) },
    'view.fullScreen': () => { void window.ambio?.toggleFullScreen() },
    'help.docs': () => { void window.ambio?.openHelp('docs') },
    'help.privacy': () => { void window.ambio?.openHelp('privacy') },
    'help.license': () => { void window.ambio?.openHelp('license') },
    'help.acknowledgements': () => setDialog('acknowledgements'),
    'help.whatsNew': () => {
      void window.ambio?.whatsNew?.().then(notes => {
        if (!notes) { say('Release notes are not available for this build.'); return }
        setWhatsNew(notes)
        setDialog('whatsNew')
      })
    },
    'help.reportBug': () => { void window.ambio?.reportBug() },
    'help.feedback': () => { void window.ambio?.openHelp('feedback') },
    'help.copyDiagnostics': () => { void window.ambio?.copyDiagnostics().then(() => say('Diagnostics copied to the clipboard.')) },
    'help.openLogs': () => { void window.ambio?.openLogsFolder() },
  })

  return (
    <>
      {dialog === 'palette' && <CommandPalette projectOpen={projectOpen} platform={platform} onClose={() => setDialog(null)} />}
      {dialog === 'settings' && <SettingsDialog key={`${settingsSection}:${teamToEdit?.at ?? ''}:${agentToSetUp?.at ?? ''}`}
        initialSection={settingsSection} modelServiceSetup={modelServiceSetup} editTeam={teamToEdit?.id} initialAgent={agentToSetUp?.id}
        onClose={() => {
          setDialog(returnToSetup.current ? 'agentSetup' : null); returnToSetup.current = false
          setTeamToEdit(undefined); setAgentToSetUp(undefined)
        }} />}
      {dialog === 'agentSetup' && <AgentSetupDialog onClose={() => setDialog(null)} />}
      {dialog === 'shortcuts' && <ShortcutsDialog platform={platform} onClose={() => setDialog(null)} />}
      {dialog === 'about' && <AboutDialog onClose={() => setDialog(null)} />}
      {dialog === 'acknowledgements' && <AcknowledgementsDialog onClose={() => setDialog(null)} />}
      {dialog === 'whatsNew' && whatsNew && (
        <Modal title={whatsNew.version === 'Unreleased' ? "What's New (unreleased)" : `What's New in ${whatsNew.version}`} width={620} onClose={() => setDialog(null)}>
          <div className="ambio-whats-new"><Suspense fallback={null}><MarkdownView source={whatsNew.notes} /></Suspense></div>
        </Modal>
      )}
      {toast && <div className="ambio-app-toast" role="status">{toast}</div>}
    </>
  )
}

// ─── Shared modal shell ─────────────────────────────────────────────────────

function Modal({ title, width, onClose, children, className = '' }: {
  title: string
  width: number
  onClose: () => void
  children: React.ReactNode
  className?: string
}) {
  const surface = useRef<HTMLElement>(null)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const first = surface.current?.querySelector<HTMLElement>('[autofocus], input, button, select')
    first?.focus()
    return () => previous?.focus?.()
  }, [])
  return (
    <div
      className="ambio-dialog-backdrop ambio-app-modal__backdrop"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}
    >
      <section
        ref={surface}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`ambio-dialog-surface ambio-app-modal ${className}`.trim()}
        style={{ '--ambio-dialog-width': `${width}px` } as React.CSSProperties}
      >
        <header className="ambio-dialog-header ambio-app-modal__header">
          <h2 className="ambio-dialog-title">{title}</h2>
          <button type="button" className="ambio-app-modal__close" onClick={onClose} aria-label="Close">×</button>
        </header>
        <div className="ambio-app-modal__body">{children}</div>
      </section>
    </div>
  )
}

// ─── Agent setup ────────────────────────────────────────────────────────────

function AgentSetupDialog({ onClose }: { onClose: () => void }) {
  const project = useGraphStore(state => state.currentProject) ?? undefined
  // The mapping screen takes over: it checks the project's folders first, then follows the run.
  const openMapping = () => { onClose(); setTimeout(() => emitCommand('project.map'), 0) }
  const mappable = project && project.id !== TUTORIAL_PROJECT_ID && !projectUsesBlankSetup(project)
  return (
    <Modal title="Agent setup" width={860} onClose={onClose} className="ambio-settings ambio-agent-guide__dialog">
      <div className="ambio-settings__panel">
        <AgentSetup project={project} action={<button type="button" className="ambio-settings__button" onClick={onClose}>Done</button>}
          mapping={mappable ? { onStarted: openMapping, before: () => {
            if (sourceBoundariesAreComplete(project)) return false
            openMapping()
            return true
          } } : undefined} />
      </div>
    </Modal>
  )
}

// ─── Command palette ────────────────────────────────────────────────────────

function CommandPalette({ projectOpen, platform, onClose }: {
  projectOpen: boolean
  platform: 'darwin' | 'win32' | 'linux'
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const results = useMemo(() => paletteCommands(query, projectOpen), [query, projectOpen])
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => { setActive(0) }, [query])
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const run = (id: CommandId) => {
    onClose()
    // Let the palette unmount first so a command that opens a dialog gets focus.
    setTimeout(() => emitCommand(id), 0)
  }

  return (
    <div
      className="ambio-dialog-backdrop ambio-palette__backdrop"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}
    >
      <section className="ambio-palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <input
          autoFocus
          className="ambio-palette__input"
          value={query}
          placeholder="Type a command…"
          aria-label="Command"
          aria-controls="ambio-palette-results"
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() }
            if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => Math.min(index + 1, results.length - 1)) }
            if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(index - 1, 0)) }
            if (event.key === 'Enter' && results[active]) { event.preventDefault(); run(results[active].id) }
          }}
        />
        <ul id="ambio-palette-results" ref={list} className="ambio-palette__results" role="listbox">
          {results.length === 0 && <li className="ambio-palette__empty">No matching commands</li>}
          {results.map((spec, index) => (
            <li
              key={spec.id}
              data-index={index}
              role="option"
              aria-selected={index === active}
              className={index === active ? 'ambio-palette__item ambio-palette__item--active' : 'ambio-palette__item'}
              onMouseEnter={() => setActive(index)}
              onMouseDown={event => { event.preventDefault(); run(spec.id) }}
            >
              <span>{spec.label.replace(/…$/, '')}</span>
              {spec.accelerator && <kbd>{formatAccelerator(spec.accelerator, platform)}</kbd>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

// ─── Keyboard shortcuts ─────────────────────────────────────────────────────

function ShortcutsDialog({ platform, onClose }: { platform: 'darwin' | 'win32' | 'linux'; onClose: () => void }) {
  const sections = buildMenu(platform)
    .map(section => ({
      label: section.id === 'app' ? 'Ambio' : section.label,
      commands: commandIds(section.entries)
        .map(id => COMMANDS[id])
        .filter(spec => spec.accelerator),
    }))
    .filter(section => section.commands.length > 0)
  const seen = new Set<CommandId>()
  return (
    <Modal title="Keyboard Shortcuts" width={560} onClose={onClose}>
      <div className="ambio-shortcuts">
        {sections.map(section => {
          const commands = section.commands.filter(spec => !seen.has(spec.id))
          commands.forEach(spec => seen.add(spec.id))
          if (commands.length === 0) return null
          return (
            <section key={section.label}>
              <h3>{section.label}</h3>
              <dl>
                {commands.map(spec => (
                  <div key={spec.id}>
                    <dt>{spec.label.replace(/…$/, '')}</dt>
                    <dd><kbd>{formatAccelerator(spec.accelerator!, platform)}</kbd></dd>
                  </div>
                ))}
              </dl>
            </section>
          )
        })}
        <section>
          <h3>Map</h3>
          <dl>
            <div><dt>Next / previous change while reviewing</dt><dd><kbd>J</kbd> <kbd>K</kbd></dd></div>
            <div><dt>Search projects on the launcher</dt><dd><kbd>/</kbd></dd></div>
          </dl>
        </section>
      </div>
    </Modal>
  )
}

// ─── About ──────────────────────────────────────────────────────────────────

function AboutDialog({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<{ version: string; platform: string; isPackaged: boolean } | null>(null)
  useEffect(() => { void window.ambio?.getAppInfo().then(setInfo) }, [])
  return (
    <Modal title="About Ambio" width={420} onClose={onClose}>
      <div className="ambio-about">
        <AmbioWordmark />
        <p>Version {info?.version ?? '…'}{info && !info.isPackaged ? ' (development)' : ''}</p>
        <p>A live architecture map of your codebase, shared with your coding agents.</p>
        <p>Open source under the Mozilla Public License 2.0.</p>
        <div className="ambio-about__links">
          <button type="button" onClick={() => void window.ambio?.openHelp('license')}>License</button>
          <button type="button" onClick={() => void window.ambio?.openHelp('privacy')}>Privacy</button>
          <button type="button" onClick={() => void window.ambio?.openHelp('releases')}>Release notes</button>
          <button type="button" onClick={() => void window.ambio?.openHelp('source')}>Source code</button>
          <button type="button" onClick={() => { onClose(); setTimeout(() => emitCommand('help.acknowledgements'), 0) }}>Acknowledgements</button>
        </div>
      </div>
    </Modal>
  )
}

// ─── Acknowledgements ───────────────────────────────────────────────────────

function AcknowledgementsDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    void (window.ambio?.thirdPartyNotices?.() ?? Promise.resolve('Available in the desktop app.')).then(setText)
  }, [])
  return (
    <Modal title="Acknowledgements" width={760} onClose={onClose}>
      <div className="ambio-acknowledgements">
        <p>Ambio is built on open-source software. These are the components it includes and their licenses.</p>
        <pre>{text ?? 'Loading…'}</pre>
      </div>
    </Modal>
  )
}

// ─── Settings ───────────────────────────────────────────────────────────────

/** What happens when an agent runs out of usage (AGENT_TEAMS_PLAN §6.3). */
function UsageLimitSetting() {
  const [enabled, setEnabled] = useResumeEnabled()
  return <Toggle label="Continue after a usage reset"
    detail="When an agent runs out of usage, Ambio picks the conversation up again by itself once its usage resets."
    checked={enabled} onChange={value => { void setEnabled(value) }} />
}

type SettingsSection = 'account' | 'general' | 'appearance' | 'agents' | 'teams' | 'connections' | 'mcp' | 'devices' | 'privacy' | 'advanced'

const SECTIONS: Array<{ id: SettingsSection; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'agents', label: 'Agents' },
  { id: 'teams', label: 'Teams' },
  { id: 'connections', label: 'Connections' },
  { id: 'mcp', label: 'MCP servers' },
  { id: 'devices', label: 'Devices' },
  { id: 'privacy', label: 'Privacy & Data' },
  { id: 'advanced', label: 'Advanced' },
]

function SettingsDialog({ onClose, initialSection = 'general', modelServiceSetup, editTeam, initialAgent }: {
  onClose: () => void; initialSection?: SettingsSection; modelServiceSetup?: ModelServiceSetupRequest; editTeam?: string; initialAgent?: string
}) {
  const [section, setSection] = useState<SettingsSection>(initialSection)
  const [setUpClient, setSetUpClient] = useState(initialAgent)
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [loaded, setLoaded] = useState(false)
  const [initialMotion, setInitialMotion] = useState<AppSettings['reduceMotion'] | null>(null)
  const [paths, setPaths] = useState<{ config: string; data: string; logs: string } | null>(null)
  const [version, setVersion] = useState('')
  const [checkResult, setCheckResult] = useState<string | null>(null)
  const [editors, setEditors] = useState<Array<{ id: string; label: string }>>([])
  const project = useGraphStore(state => state.currentProject)
  const [chatProviders, setChatProviders] = useState<ChatProvider[]>([])
  const [themeError, setThemeError] = useState(false)
  const themeRequest = useRef(0)
  const projectOpen = project !== null

  const updateTheme = (theme: ThemePreference) => {
    const request = ++themeRequest.current
    setThemeError(false)
    void window.ambio?.setSettings({ theme }).catch(() => {
      if (request === themeRequest.current) setThemeError(true)
    })
  }

  useEffect(() => { if (modelServiceSetup) setSection('connections') }, [modelServiceSetup])

  useEffect(() => {
    if (section !== 'connections' || !window.ambio) return
    let active = true
    const refresh = () => { void window.ambio.chatProviders().then(providers => { if (active) setChatProviders(providers) }) }
    refresh()
    window.addEventListener(CHAT_PROVIDERS_CHANGED, refresh)
    return () => { active = false; window.removeEventListener(CHAT_PROVIDERS_CHANGED, refresh) }
  }, [section])

  useEffect(() => {
    if (!window.ambio) { setLoaded(true); return }
    void window.ambio.getSettings().then(current => {
      setSettings(current)
      setInitialMotion(current.reduceMotion)
      setLoaded(true)
    })
    void window.ambio.getAppPaths().then(setPaths)
    void window.ambio.getAppInfo().then(info => setVersion(info.version))
    void window.ambio.listEditors?.().then(setEditors)
    return window.ambio.onSettingsChanged(setSettings)
  }, [])

  const update = (patch: Partial<AppSettings>) => {
    setSettings(current => ({ ...current, ...patch }))
    void window.ambio?.setSettings(patch).then(setSettings)
  }

  return (
    <Modal title="Settings" width={860} onClose={onClose} className="ambio-settings">
      <div className="ambio-settings__layout">
        <nav className="ambio-settings__nav" aria-label="Settings sections">
          {SECTIONS.map(item => (
            <button
              key={item.id}
              type="button"
              aria-current={section === item.id ? 'page' : undefined}
              className={section === item.id ? 'ambio-settings__nav-item ambio-settings__nav-item--active' : 'ambio-settings__nav-item'}
              onClick={() => setSection(item.id)}
            >
              {item.label}
            </button>
          ))}
          <AccountNavButton active={section === 'account'} onOpen={() => setSection('account')} />
        </nav>

        <div key={section} className="ambio-settings__panel" aria-busy={!loaded}>
          {section === 'general' && (
            <>
              <SettingsHead title="General" />
              <Toggle
                label="Reopen the last project on launch"
                detail="Start where you left off. When off, Ambio always opens on the project list."
                checked={settings.reopenLastProject}
                onChange={value => update({ reopenLastProject: value })}
              />
              <Toggle
                label="Notify me about work orders"
                detail="A system notification when an agent picks up or replies to a work order while Ambio is in the background."
                checked={settings.workOrderNotifications}
                onChange={value => update({ workOrderNotifications: value })}
              />
              <Toggle
                label="Check for updates automatically"
                detail="Ambio asks GitHub Releases for new versions. Nothing about you or your code is sent."
                checked={settings.checkForUpdates}
                onChange={value => update({ checkForUpdates: value })}
              />
              <div className="ambio-settings__row">
                <div>
                  <strong>Open files in</strong>
                  <small>
                    {editors.length > 0
                      ? 'Used by Open in Editor. Source files never open in the system default app, which may run them.'
                      : 'No code editor found. Install VS Code, Cursor, Zed or another editor with a command-line launcher.'}
                  </small>
                </div>
                <Select
                  value={editors.some(editor => editor.id === settings.editor) ? settings.editor : 'auto'}
                  label="Open files in"
                  options={[{ value: 'auto', label: 'Automatic', ...(editors[0] ? { detail: editors[0].label } : {}) }, ...editors.map(editor => ({ value: editor.id, label: editor.label }))]}
                  onChange={editor => update({ editor })}
                />
              </div>
              <div className="ambio-settings__row">
                <div>
                  <strong>Version {version}</strong>
                  {checkResult && <small>{checkResult}</small>}
                </div>
                <button
                  type="button"
                  className="ambio-settings__button"
                  onClick={() => {
                    setCheckResult('Checking…')
                    void window.ambio?.checkForUpdates().then(result => setCheckResult({
                      'up-to-date': 'You have the latest version.',
                      available: 'A new version is available.',
                      unavailable: 'Updates are checked in installed builds only.',
                      failed: 'Could not reach GitHub. Try again later.',
                    }[result]))
                  }}
                >
                  Check now
                </button>
              </div>
            </>
          )}

          {section === 'appearance' && (
            <>
              <SettingsHead title="Appearance" />
              <div className="ambio-settings__row">
                <div>
                  <strong>Theme</strong>
                  <small>System follows your desktop appearance.</small>
                  {themeError && <small className="ambio-settings__theme-error" role="alert">Could not save the theme. Choose it again to retry.</small>}
                </div>
                <Select<ThemePreference>
                  label="Theme"
                  value={settings.theme}
                  options={[
                    { value: 'system', label: 'System' },
                    { value: 'light', label: 'Light' },
                    { value: 'dark', label: 'Dark' },
                  ]}
                  onChange={updateTheme}
                />
              </div>
              <div className="ambio-settings__row">
                <div>
                  <strong>Interface zoom</strong>
                  <small>Scales all of Ambio. Also {formatAccelerator('CmdOrCtrl+=', currentPlatform())} and {formatAccelerator('CmdOrCtrl+-', currentPlatform())}.</small>
                </div>
                <ZoomSlider value={settings.uiZoom} onCommit={value => update({ uiZoom: value })} />
              </div>
              <div className="ambio-settings__row">
                <div>
                  <strong>Reduce motion</strong>
                  <small>
                    Calms the map&rsquo;s animations.
                    {initialMotion !== null && initialMotion !== settings.reduceMotion && ' Takes effect the next time Ambio starts.'}
                  </small>
                </div>
                <Select<AppSettings['reduceMotion']>
                  value={settings.reduceMotion}
                  label="Reduce motion"
                  options={[{ value: 'system', label: 'Match system setting' }, { value: 'always', label: 'Always' }]}
                  onChange={reduceMotion => update({ reduceMotion })}
                />
              </div>
            </>
          )}

          {section === 'agents' && (
            <>
              <AgentConnections
                project={project ?? undefined}
                onSetUp={() => emitCommand('agent.guidedSetup')}
                settings={settings} onSettings={update}
                key={setUpClient} initialClient={setUpClient}
              />
              <UsageLimitSetting />
              <details className="ambio-agent-connections__bulk"><DisclosureSummary>Disconnect agents from this computer</DisclosureSummary><RemoveFromAgents /></details>
            </>
          )}

          {section === 'teams' && <TeamSettings editTeam={editTeam} onSetUp={client => {
            if (client === AMBIO_CHAT_CLIENT) { setSection('connections'); return }
            setSetUpClient(client); setSection('agents')
          }} />}

          {section === 'connections' && <div className="ambio-chat">
            <ChatProviderSettings providers={chatProviders} setupRequest={modelServiceSetup}
              onSaved={() => window.dispatchEvent(new Event(CHAT_PROVIDERS_CHANGED))} />
          </div>}

          {section === 'mcp' && <ToolServerSettings projectRoot={project?.rootPath} projectName={project?.name} />}

          {section === 'account' && <>
            <SettingsHead title="Account" />
            <AccountSettings onOpenDevices={() => setSection('devices')} />
          </>}

          {section === 'devices' && <>
            <SettingsHead title="Devices">Follow your agents, answer their questions and send new work from your phone, while Ambio is open on this computer.</SettingsHead>
            <DeviceSettings onOpenAccount={() => setSection('account')} />
          </>}

          {section === 'privacy' && (
            <>
              <SettingsHead title="Privacy &amp; Data"
                action={<button type="button" className="ambio-settings__link" onClick={() => void window.ambio?.openHelp('privacy')}>Privacy policy</button>}>
                Project maps and history stay on this computer. Integrated chat sends messages and agent-read context to your chosen model service. Ambio does not collect usage analytics.
              </SettingsHead>
              <SettingsGroup title="Browser panel">
                <div className="ambio-settings__row">
                  <div>
                    <strong>Agents in the browser</strong>
                    <small>{settings.agentBrowser === 'own' ? 'Agents browse in a profile of their own, signed out of every site. They ask before using one of your tabs.'
                      : settings.agentBrowser === 'shared' ? 'Agents browse signed in as you, on every site you are signed in to in the Browser panel.'
                        : 'Agents cannot use the Browser panel.'}</small>
                  </div>
                  <Select<AppSettings['agentBrowser']>
                    className="ambio-settings__select-wide"
                    value={settings.agentBrowser}
                    label="Agents in the browser"
                    options={[
                      { value: 'own', label: 'Their own profile' },
                      { value: 'shared', label: 'Your sign-ins' },
                      { value: 'off', label: 'Off' },
                    ]}
                    onChange={agentBrowser => update({ agentBrowser })}
                  />
                </div>
                <ClearBrowsingData />
              </SettingsGroup>
              <SettingsGroup title="On this computer">
                <PathRow label="Project data" path={paths?.data} onOpen={() => void window.ambio?.openAppPath('data')} />
                <PathRow label="Logs" path={paths?.logs} onOpen={() => void window.ambio?.openAppPath('logs')} />
                <div className="ambio-settings__row">
                  <div><strong>Diagnostics</strong><small>Version, OS and recent log lines, with your home folder replaced by ~. Only ever copied by you.</small></div>
                  <button type="button" className="ambio-settings__button" onClick={() => emitCommand('help.copyDiagnostics')}>Copy</button>
                </div>
                <DeleteAllData />
              </SettingsGroup>
            </>
          )}

          {section === 'advanced' && (
            <>
              <SettingsHead title="Advanced" />
              <Toggle
                label="Developer menu"
                detail="Adds Reload and Developer Tools to the View menu."
                checked={settings.developerMenu}
                onChange={value => update({ developerMenu: value })}
              />
              <CliInstallRow />
              <AppImageIntegrationRow />
              <PathRow label="Settings folder" path={paths?.config} onOpen={() => void window.ambio?.openAppPath('config')} />
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}

/**
 * The zoom applies when the slider is let go, not while it moves: rescaling
 * the window mid-drag moves the slider out from under the pointer, which reads
 * as the next drag position and makes the zoom jump around.
 */
function ZoomSlider({ value, onCommit }: { value: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<number | null>(null)
  const shown = draft ?? value
  const commit = () => {
    if (draft === null) return
    if (draft !== value) onCommit(draft)
    setDraft(null)
  }
  return (
    <div className="ambio-settings__zoom">
      <input
        type="range"
        min={UI_ZOOM_MIN}
        max={UI_ZOOM_MAX}
        step={0.1}
        value={shown}
        style={{ '--fill': (shown - UI_ZOOM_MIN) / (UI_ZOOM_MAX - UI_ZOOM_MIN), '--steps': Math.round((UI_ZOOM_MAX - UI_ZOOM_MIN) / 0.1) } as CSSProperties}
        aria-label="Interface zoom"
        aria-valuetext={`${Math.round(shown * 100)}%`}
        onChange={event => setDraft(Number(event.target.value))}
        onPointerUp={commit}
        onPointerCancel={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <output>{Math.round(shown * 100)}%</output>
    </div>
  )
}

function ClearBrowsingData() {
  const [cleared, setCleared] = useState(false)
  return (
    <div className="ambio-settings__row">
      <div>
        <strong>Browsing data</strong>
        <small>{cleared ? 'Cleared. Sites in the Browser panel will ask you to sign in again.'
          : 'Cookies, sign-ins, cache, history and zoom from the Browser panel. Downloaded files stay.'}</small>
      </div>
      <button type="button" className="ambio-settings__button" onClick={() => {
        void window.ambio?.browser.clearData().then(done => { if (done) setCleared(true) })
      }}>
        Clear…
      </button>
    </div>
  )
}

function DeleteAllData() {
  return (
    <div className="ambio-settings__row">
      <div>
        <strong>Delete all Ambio data</strong>
        <small>Every project map, your settings and the logs on this computer. Your code is not touched. Ambio restarts afterwards.</small>
      </div>
      <button
        type="button"
        className="ambio-settings__button ambio-settings__button--danger"
        onClick={() => { void window.ambio?.clearAllData() }}
      >
        Delete…
      </button>
    </div>
  )
}

/** `ambio .` in a terminal, like `code .`. */
function CliInstallRow() {
  const [result, setResult] = useState<{ ok: boolean; manual?: string; detail: string } | null>(null)
  return (
    <div className="ambio-settings__row">
      <div>
        <strong>Command-line launcher</strong>
        <small>{result?.detail ?? 'Open a folder with ambio . or a file with ambio path/to/file.'}</small>
      </div>
      {result?.manual ? (
        <button type="button" className="ambio-settings__button" onClick={() => void window.ambio?.copyText(result.manual!)}>Copy</button>
      ) : (
        <button type="button" className="ambio-settings__button" onClick={() => { void window.ambio?.installCli().then(setResult) }}>
          {result?.ok ? 'Installed' : 'Install'}
        </button>
      )}
    </div>
  )
}

function AppImageIntegrationRow() {
  const [status, setStatus] = useState<Awaited<ReturnType<Window['ambio']['desktopIntegration']>> | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (window.ambio?.platform === 'linux') void window.ambio.desktopIntegration?.().then(setStatus).catch(() => {})
  }, [])
  if (!status?.available) return null
  return <div className="ambio-settings__row">
    <div>
      <strong>Desktop integration</strong>
      <small>{status.detail ?? 'Show Ambio in your application launcher and Open With menu.'}</small>
    </div>
    <button type="button" className="ambio-settings__button" disabled={busy} onClick={() => {
      setBusy(true)
      void window.ambio.desktopIntegration(!status.enabled).then(setStatus)
        .catch(error => setStatus({ ...status, detail: String(error) })).finally(() => setBusy(false))
    }}>{status.enabled ? 'Remove' : 'Enable'}</button>
  </div>
}

/** Undo every agent install. Two clicks, because it reaches into other tools' settings. */
function RemoveFromAgents() {
  const [armed, setArmed] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const projectRoot = useGraphStore(state => state.currentProject?.rootPath)
  return (
    <div className="ambio-settings__row">
      <div>
        <strong>Remove Ambio from all agents</strong>
        <small>
          {result ?? 'Deletes the "ambio" connection and the ambio-map and ambio-inbox workflows Ambio added to your agents. Nothing else in their settings changes.'}
        </small>
      </div>
      <button
        type="button"
        className={armed ? 'ambio-settings__button ambio-settings__button--danger' : 'ambio-settings__button'}
        onClick={() => {
          if (!armed) { setArmed(true); return }
          setArmed(false)
          void window.ambio?.uninstallAllAgents(projectRoot).then(outcome => setResult(outcome.detail))
        }}
        onBlur={() => setArmed(false)}
      >
        {armed ? 'Click again to remove' : 'Remove…'}
      </button>
    </div>
  )
}

function Toggle({ label, detail, checked, onChange }: {
  label: string
  detail: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <label className="ambio-settings__row ambio-settings__toggle">
      <div><strong>{label}</strong><small>{detail}</small></div>
      <input type="checkbox" role="switch" checked={checked} onChange={event => onChange(event.target.checked)} />
    </label>
  )
}

function PathRow({ label, path, onOpen }: { label: string; path?: string; onOpen: () => void }) {
  return (
    <div className="ambio-settings__row">
      <div><strong>{label}</strong><small><code>{path ?? '…'}</code></small></div>
      <button type="button" className="ambio-settings__button" onClick={onOpen}>Open</button>
    </div>
  )
}
