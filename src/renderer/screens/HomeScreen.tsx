import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ProjectConfig, TrashedProject } from '../../shared/types'
import { clearProjectLocalState } from '../projectLocalState'
import { WorkbenchTitleBar } from '../components/ui/WorkbenchTitleBar'
import { AmbioWordmark } from '../components/ui/AmbioBrand'
import { SEARCH_FROM_PROJECTS, handleLauncherKey, launcherProjects } from './homeScreenModel'
import { projectSetupInProgress } from '../../shared/projectLifecycle'
import { useUpdateStatus } from '../useUpdateStatus'
import { emitCommand } from '../app/commands'
import { archdApi, waitForArchdPorts } from '../archdEndpoint.ts'
import { OpenCodebaseDialog } from './OpenCodebaseDialog'

interface HomeScreenProps {
  /** A command from the menu or palette, e.g. File → New Project. */
  request?: { kind: 'new'; nonce: number } | null
  /** Opens Project Settings for a project without opening it. */
  onEditProject?: (config: ProjectConfig) => void
  onOpenProject: (config: ProjectConfig) => void
  onCreateProject: (config: ProjectConfig) => void
}

interface CommandDeckStatus {
  workspaceId: string
  indexed: boolean
  files: number
  systems: number
  activeWork: Array<{ id: string; agent?: string; goal: string; startedAt: number }>
  openPlans: number
  pendingProposals: number
  lastActivityAt: number
}

const WORKBENCH_CAPABILITIES = [
  { index: '01', title: 'Draw it, and your agent builds it', detail: 'Sketch a change on a sheet and send it as a work order. Ambio checks what was built against what you drew.' },
  { index: '02', title: 'Agents show you the plan first', detail: 'Your agents draw what they intend to build on your map. You approve, correct or reject it before any code moves.' },
  { index: '03', title: 'See what every turn changed', detail: 'Each agent turn shows what it did to the map and to the code, side by side, whenever you want to look back.' },
] as const

// Mirror of the folder-name sanitiser in main.ts, for the live path preview.
function safeFolderName(name: string): string {
  return name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
}

export function HomeScreen({ request, onEditProject, onOpenProject, onCreateProject }: HomeScreenProps) {
  const [recentProjects, setRecentProjects] = useState<ProjectConfig[]>([])
  const [deckStatus, setDeckStatus] = useState<Record<string, CommandDeckStatus>>({})
  const [projectToDelete, setProjectToDelete] = useState<ProjectConfig | null>(null)
  const [removingProjectId, setRemovingProjectId] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  // The project whose actions menu is open, and a moved project awaiting a
  // decision about where its folder went.
  const [menuProjectId, setMenuProjectId] = useState<string | null>(null)
  const [missingProject, setMissingProject] = useState<ProjectConfig | null>(null)
  const [locating, setLocating] = useState(false)
  const [showAll, setShowAll] = useState(false)
  // Recently Deleted, and the outcome of an export shown in the list's notice slot.
  const [trash, setTrash] = useState<TrashedProject[]>([])
  const [trashOpen, setTrashOpen] = useState(false)
  const [trashBusy, setTrashBusy] = useState<string | null>(null)
  const [trashError, setTrashError] = useState<string | null>(null)
  const [mapNotice, setMapNotice] = useState<string | null>(null)
  const [openingCodebase, setOpeningCodebase] = useState(false)

  // New Project flow
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [newLocation, setNewLocation] = useState<string | null>(null)
  const [createBusy, setCreateBusy] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  // Search & keyboard navigation for recent projects
  const [searchQuery, setSearchQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const [isSearchFocused, setIsSearchFocused] = useState(false)
  const [searchRevealed, setSearchRevealed] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const recentListRef = useRef<HTMLUListElement>(null)

  const projectList = useMemo(
    () => launcherProjects(recentProjects, searchQuery, showAll),
    [recentProjects, searchQuery, showAll],
  )
  const filteredProjects = projectList.visible

  // A moved folder cannot be opened; ask where it went instead of failing
  // inside the workbench with an empty map.
  const openOrLocate = (project: ProjectConfig) => {
    if (project.rootMissing) {
      setRemoveError(null)
      setMissingProject(project)
      return
    }
    onOpenProject(project)
  }

  useEffect(() => {
    if (activeIndex !== null && (activeIndex >= filteredProjects.length || activeIndex < 0)) {
      setActiveIndex(filteredProjects.length > 0 ? 0 : null)
    }
  }, [filteredProjects.length, activeIndex])

  useEffect(() => {
    if (activeIndex === null) return
    recentListRef.current?.querySelector(`[data-project-index="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, filteredProjects])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Do not intercept if a modal dialog is active
      if (projectToDelete || openingCodebase || creating || missingProject || menuProjectId) return

      const action = handleLauncherKey(event, {
        isSearchFocused,
        hasQuery: searchQuery.length > 0,
        totalProjects: filteredProjects.length,
        activeIndex,
      })

      switch (action.type) {
        case 'FOCUS_SEARCH':
          // With few projects the box is not shown until it is asked for.
          setSearchRevealed(true)
          requestAnimationFrame(() => {
            searchInputRef.current?.focus()
            searchInputRef.current?.select()
          })
          break
        case 'NAVIGATE':
          setActiveIndex(action.nextIndex ?? null)
          break
        case 'OPEN':
          if (action.nextIndex !== undefined && action.nextIndex !== null && filteredProjects[action.nextIndex]) {
            openOrLocate(filteredProjects[action.nextIndex])
          }
          break
        case 'CLEAR_SEARCH':
          setSearchQuery('')
          setActiveIndex(null)
          searchInputRef.current?.blur()
          break
        case 'NOOP':
          break
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [projectToDelete, openingCodebase, creating, missingProject, menuProjectId, isSearchFocused, searchQuery, filteredProjects, activeIndex, onOpenProject])

  useEffect(() => {
    let active = true
    if (window.ambio) {
      void window.ambio.listRecentProjects()
        .then(projects => { if (active) setRecentProjects(projects) })
        .catch(() => { if (active) setRecentProjects([]) })
    }
    return () => { active = false }
  }, [])

  // Publish each status as it arrives and bound the work when Show All or a
  // search exposes many projects. Obsolete searches release their requests.
  const loadedStatus = useRef(new Set<string>())
  useEffect(() => {
    if (!window.ambio) return
    const pending = filteredProjects.filter(project =>
      !project.rootMissing && !loadedStatus.current.has(project.id))
    if (pending.length === 0) return
    const controller = new AbortController()
    const { signal } = controller
    let next = 0
    const readStatuses = async () => {
      while (!signal.aborted && next < pending.length) {
        const project = pending[next++]
        for (let attempt = 0; attempt < 3 && !signal.aborted; attempt++) {
          try {
            const response = await fetch(
              `${archdApi()}/api/command-deck?workspace=${encodeURIComponent(project.id)}`, { signal },
            )
            if (!response.ok) break
            const status = await response.json() as CommandDeckStatus
            if (!signal.aborted && status.workspaceId === project.id) {
              loadedStatus.current.add(project.id)
              setDeckStatus(previous => ({ ...previous, [project.id]: status }))
            }
            break
          } catch {
            // The launcher can render while the local daemon is starting.
            if (attempt < 2 && !signal.aborted) await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)))
          }
        }
      }
    }
    void waitForArchdPorts().then(() => {
      for (let worker = 0; worker < Math.min(4, pending.length); worker++) void readStatuses()
    }).catch(() => { /* the launcher remains usable while archd is down */ })
    return () => controller.abort()
  }, [filteredProjects])

  // Open the row menu on whichever side of its button has room, cap it to
  // that room, then focus its first item without scrolling: a focus-scroll
  // here used to shift the whole launcher, window chrome included.
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [menuPlacement, setMenuPlacement] = useState<{ up: boolean; maxHeight: number } | null>(null)
  useLayoutEffect(() => {
    const menu = menuRef.current
    const anchor = menu?.parentElement
    if (!menuProjectId || !menu || !anchor) { setMenuPlacement(null); return }
    const margin = 8
    const button = anchor.getBoundingClientRect()
    const titlebar = document.querySelector('.ambio-launcher__titlebar')?.getBoundingClientRect().bottom ?? 0
    const below = window.innerHeight - button.bottom - margin
    const above = button.top - Math.max(0, titlebar) - margin
    const needed = menu.scrollHeight
    const up = needed > below && above > below
    setMenuPlacement({ up, maxHeight: Math.max(120, Math.floor(up ? above : below)) })
    menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true })
  }, [menuProjectId])

  // Close the row menu on any click elsewhere or Escape.
  useEffect(() => {
    if (!menuProjectId) return
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return
      if (event instanceof MouseEvent && (event.target as HTMLElement | null)?.closest('.ambio-launcher__row-menu')) return
      setMenuProjectId(null)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', close)
    }
  }, [menuProjectId])

  const replaceProject = (updated: ProjectConfig) =>
    setRecentProjects(previous => previous.map(project => project.id === updated.id ? updated : project))

  const locateProject = async (project: ProjectConfig) => {
    if (!window.ambio) return
    setLocating(true)
    setRemoveError(null)
    try {
      const updated = await window.ambio.relocateProject(project.id)
      if (!updated) return
      replaceProject(updated)
      setMissingProject(null)
      onOpenProject(updated)
    } catch (error) {
      setRemoveError(error instanceof Error ? error.message : 'Ambio could not use that folder.')
    } finally {
      setLocating(false)
    }
  }

  const refreshTrash = () => {
    void window.ambio?.listTrash?.().then(setTrash).catch(() => setTrash([]))
  }
  useEffect(refreshTrash, [])

  const restoreFromTrash = async (entry: TrashedProject) => {
    setTrashBusy(entry.trashId)
    setTrashError(null)
    try {
      const restored = await window.ambio.restoreTrash(entry.trashId)
      setRecentProjects(previous => [restored, ...previous.filter(project => project.id !== restored.id)])
      setTrash(previous => previous.filter(item => item.trashId !== entry.trashId))
      setShowAll(true)
    } catch (error) {
      setTrashError(error instanceof Error ? error.message : 'Ambio could not restore that map.')
    } finally {
      setTrashBusy(null)
    }
  }

  const purgeFromTrash = async (entry: TrashedProject) => {
    setTrashBusy(entry.trashId)
    setTrashError(null)
    try {
      await window.ambio.purgeTrash(entry.trashId)
      setTrash(previous => previous.filter(item => item.trashId !== entry.trashId))
    } catch (error) {
      setTrashError(error instanceof Error ? error.message : 'Ambio could not delete that map.')
    } finally {
      setTrashBusy(null)
    }
  }

  const exportProjectMap = async (project: ProjectConfig) => {
    setMenuProjectId(null)
    setRemoveError(null)
    setMapNotice(null)
    try {
      const path = await window.ambio.exportMap(project.id)
      if (path) setMapNotice(`Exported the map for ${project.name} to ${path}`)
    } catch (error) {
      setRemoveError(error instanceof Error ? error.message : 'Ambio could not export that map.')
    }
  }

  const setHidden = async (project: ProjectConfig, hidden: boolean) => {
    setMenuProjectId(null)
    if (!window.ambio) return
    try {
      replaceProject(await window.ambio.setProjectHidden(project.id, hidden))
    } catch (error) {
      setRemoveError(error instanceof Error ? error.message : 'Ambio could not update the project list.')
    }
  }

  const revealLabel = window.ambio?.platform === 'darwin'
    ? 'Reveal in Finder'
    : window.ambio?.platform === 'win32' ? 'Show in Explorer' : 'Open containing folder'

  const confirmDelete = async () => {
    if (!projectToDelete) return
    if (!window.ambio) {
      setRecentProjects(previous => previous.filter(project => project.id !== projectToDelete.id))
      setProjectToDelete(null)
      return
    }
    setRemovingProjectId(projectToDelete.id)
    setRemoveError(null)
    try {
      await window.ambio.removeProject(projectToDelete.id)
      // Deleting is deleting. The database goes with the project; so does every
      // local hint keyed to it, or reopening the same folder later inherits
      // "you already reviewed this" from a workspace that no longer exists.
      clearProjectLocalState(projectToDelete.id)
      setRecentProjects(previous => previous.filter(project => project.id !== projectToDelete.id))
      setProjectToDelete(null)
      refreshTrash()
    } catch (error) {
      setRemoveError(error instanceof Error
        ? error.message
        : 'Ambio could not delete this project. Nothing was removed from the project list.')
    } finally {
      setRemovingProjectId(null)
    }
  }

  const openDialog = () => {
    if (window.ambio) { setOpeningCodebase(true); return }
    // Browser demo fallback
    onOpenProject({
      id: 'demo', name: 'Demo Project', rootPath: '/demo', ignoredPaths: [],
      languageOverrides: {}, layoutPreferences: { zoom: 0.5, panX: 0, panY: 0 }, openedAt: Date.now(),
    })
  }

  const startNew = () => {
    if (!window.ambio) {
      onCreateProject({
        id: 'demo-new', name: 'Untitled Model', rootPath: '/demo-new', ignoredPaths: [],
        languageOverrides: {}, layoutPreferences: { zoom: 1, panX: 0, panY: 0 }, openedAt: Date.now(),
      })
      return
    }
    setNewName(''); setNewLocation(null); setCreateError(null); setCreating(true)
  }

  const chooseLocation = async () => {
    if (!window.ambio) return
    const dir = await window.ambio.chooseDirectory()
    if (dir) { setNewLocation(dir); setCreateError(null) }
  }

  const confirmCreate = async () => {
    if (!window.ambio || !newLocation || !safeFolderName(newName)) return
    setCreateBusy(true); setCreateError(null)
    try {
      const config = await window.ambio.createProject(newLocation, newName)
      onCreateProject(config)
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'Could not create the project.')
      setCreateBusy(false)
    }
  }

  const handledRequest = useRef<number | null>(null)
  useEffect(() => {
    if (!request || handledRequest.current === request.nonce) return
    handledRequest.current = request.nonce
    if (request.kind === 'new') startNew()
  })

  const safeName = safeFolderName(newName)
  const canCreate = !!newLocation && !!safeName && !createBusy

  const showSearch = searchRevealed || searchQuery.length > 0 || recentProjects.length >= SEARCH_FROM_PROJECTS

  return (
    <main className="ambio-launcher">
      <WorkbenchTitleBar className="ambio-launcher__titlebar" />

      <div className="ambio-launcher__body">
        <section className="ambio-launcher__introduction" aria-labelledby="ambio-launcher-title">
          <h1 id="ambio-launcher-title"><AmbioWordmark /></h1>
          <p className="ambio-launcher__statement">
            See your entire codebase.<br />
            Steer what your agents build.
          </p>
          <p className="ambio-launcher__description">
            A live map of your code, connected to your coding agents. Explore how the system fits together,
            sketch what you want built, and review what agents changed on the map instead of in a long diff.
          </p>

          <ol className="ambio-launcher__capabilities">
            {WORKBENCH_CAPABILITIES.map(capability => (
              <li key={capability.index}>
                <span>{capability.index}</span>
                <div>
                  <strong>{capability.title}</strong>
                  <p>{capability.detail}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="ambio-launcher__workspace" aria-labelledby="ambio-workspace-title">
          <div className="ambio-launcher__workspace-heading">
            <h2 id="ambio-workspace-title">Get started</h2>
            <p>Open the code you are working on, or start a new project from nothing.</p>
          </div>

          <div className="ambio-launcher__forks">
            <button className="ambio-launcher__fork ambio-launcher__fork--open" aria-haspopup="dialog" onClick={openDialog}>
              <span className="ambio-launcher__fork-glyph" aria-hidden="true">▤</span>
              <span className="ambio-launcher__fork-copy">
                <strong>Open Codebase</strong>
                <small>Open a local folder or clone a Git repository.</small>
              </span>
              <span className="ambio-launcher__fork-arrow" aria-hidden="true">→</span>
            </button>

            <button className="ambio-launcher__fork ambio-launcher__fork--new" onClick={startNew}>
              <span className="ambio-launcher__fork-glyph" aria-hidden="true">＋</span>
              <span className="ambio-launcher__fork-copy">
                <strong>New Project</strong>
                <small>Start empty and design before any code exists.</small>
              </span>
              <span className="ambio-launcher__fork-arrow" aria-hidden="true">→</span>
            </button>
          </div>

          {recentProjects.length > 0 && (
            <div className="ambio-launcher__recent">
              <div className="ambio-launcher__section-label">
                <span>{projectList.mode === 'search' ? 'MATCHING PROJECTS' : projectList.mode === 'all' ? 'ALL PROJECTS' : 'RECENTLY OPENED'}</span>
                {filteredProjects.length < recentProjects.length && (
                  <small>{filteredProjects.length} OF {recentProjects.length}</small>
                )}
              </div>

              {showSearch && <div className="ambio-launcher__search-box">
                <span className="ambio-launcher__search-icon" aria-hidden="true">⌕</span>
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={event => {
                    setSearchQuery(event.target.value)
                    setActiveIndex(0)
                  }}
                  onFocus={() => setIsSearchFocused(true)}
                  onBlur={() => setIsSearchFocused(false)}
                  placeholder="Search projects…"
                  aria-label="Search all projects"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    className="ambio-launcher__search-clear"
                    onClick={() => {
                      setSearchQuery('')
                      setActiveIndex(null)
                      searchInputRef.current?.focus()
                    }}
                    aria-label="Clear search"
                  >
                    ×
                  </button>
                ) : (
                  <kbd className="ambio-launcher__search-shortcut" title="Press / to focus search">/</kbd>
                )}
              </div>}

              {removeError && (
                <div className="ambio-launcher__remove-error" role="alert">{removeError}</div>
              )}
              {mapNotice && !removeError && (
                <div className="ambio-launcher__map-notice" role="status">{mapNotice}</div>
              )}

              {filteredProjects.length === 0 ? (
                <div className="ambio-launcher__empty-search" role="status">
                  No projects matching &ldquo;{searchQuery}&rdquo;
                </div>
              ) : (
                <ul ref={recentListRef} aria-label="Recent projects">
                  {filteredProjects.map((project, index) => {
                    const isActive = index === activeIndex
                    const menuOpen = menuProjectId === project.id
                    return (
                      <li
                        key={project.id}
                        data-project-index={index}
                        className={[
                          'ambio-launcher__recent-item',
                          isActive ? 'ambio-launcher__recent-item--active' : '',
                          project.rootMissing ? 'ambio-launcher__recent-item--missing' : '',
                        ].filter(Boolean).join(' ')}
                        onMouseEnter={() => setActiveIndex(index)}
                      >
                        <button
                          className={`ambio-launcher__recent-open${isActive ? ' ambio-launcher__recent-open--active' : ''}`}
                          onClick={() => openOrLocate(project)}
                          aria-label={project.rootMissing ? `Locate the folder for ${project.name}` : `Open ${project.name}`}
                        >
                          <span className="ambio-launcher__project-index" aria-hidden="true">◆</span>
                          <span className="ambio-launcher__project-copy">
                            <strong>{project.name}</strong>
                            <small title={project.rootPath}>{project.rootPath}</small>
                            {project.rootMissing
                              ? (
                                <span className="ambio-launcher__deck-signals">
                                  <span className="ambio-launcher__deck-signal ambio-launcher__deck-signal--attention">LOCATE MISSING FOLDER</span>
                                </span>
                              )
                              : <ProjectDeckSignals status={deckStatus[project.id]} setupUnfinished={projectSetupInProgress(project)} />}
                          </span>
                          {/* A hand-edited or damaged projects.json can lack the time; the rest of the list still draws. */}
                          {Number.isFinite(project.openedAt) && <time dateTime={new Date(project.openedAt).toISOString()}>{timeAgo(project.openedAt)}</time>}
                        </button>
                        <div className="ambio-launcher__row-menu">
                          <button
                            className="ambio-launcher__recent-remove"
                            onClick={() => setMenuProjectId(menuOpen ? null : project.id)}
                            disabled={removingProjectId !== null}
                            aria-haspopup="menu"
                            aria-expanded={menuOpen}
                            aria-label={`Actions for ${project.name}`}
                            title="Project actions"
                          >
                            {removingProjectId === project.id ? '…' : '⋯'}
                          </button>
                          {menuOpen && (
                            <div
                              ref={menuRef}
                              className={`ambio-launcher__menu${menuPlacement?.up ? ' ambio-launcher__menu--up' : ''}`}
                              style={menuPlacement ? { maxHeight: menuPlacement.maxHeight } : undefined}
                              role="menu"
                              aria-label={`${project.name} actions`}
                            >
                              <button role="menuitem" onClick={() => { setMenuProjectId(null); openOrLocate(project) }}>
                                {project.rootMissing ? 'Locate folder…' : 'Open'}
                              </button>
                              {!project.rootMissing && (
                                <button role="menuitem" onClick={() => { setMenuProjectId(null); window.ambio?.showInFolder(project.rootPath) }}>
                                  {revealLabel}
                                </button>
                              )}
                              {!project.rootMissing && onEditProject && (
                                <button role="menuitem" onClick={() => { setMenuProjectId(null); onEditProject(project) }}>
                                  Project settings…
                                </button>
                              )}
                              {!project.rootMissing && (
                                <button role="menuitem" onClick={() => { setMenuProjectId(null); void locateProject(project) }}>
                                  Change folder location…
                                </button>
                              )}
                              <button role="menuitem" onClick={() => void exportProjectMap(project)}>
                                Export map…
                              </button>
                              {project.hiddenFromRecents
                                ? <button role="menuitem" onClick={() => void setHidden(project, false)}>Show in recents</button>
                                : <button role="menuitem" onClick={() => void setHidden(project, true)}>Hide from recents</button>}
                              <hr />
                              <button
                                role="menuitem"
                                className="ambio-launcher__menu-danger"
                                onClick={() => {
                                  setMenuProjectId(null)
                                  setRemoveError(null)
                                  setProjectToDelete(project)
                                }}
                              >
                                Delete project map…
                              </button>
                            </div>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}

              {!searchQuery && (projectList.notShown > 0 || showAll) && (
                <button
                  type="button"
                  className="ambio-launcher__show-all"
                  onClick={() => { setShowAll(value => !value); setActiveIndex(null) }}
                >
                  {showAll ? 'Show recent projects only' : `Show all ${recentProjects.length} projects`}
                </button>
              )}
            </div>
          )}

          <footer className="ambio-launcher__local-note">
            <span aria-hidden="true" />
            <p>Ambio indexes code and stores maps on this computer. Connected agents may send project context to their model service.</p>
          </footer>
          {window.ambio && <SupportLinks trashCount={trash.length} onOpenTrash={() => { setTrashError(null); setTrashOpen(true) }} />}
        </section>
      </div>

      {projectToDelete && (
        <div
          className="ambio-create__scrim"
          onClick={() => removingProjectId === null && setProjectToDelete(null)}
        >
          <div
            className="ambio-remove-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ambio-remove-title"
            onClick={event => event.stopPropagation()}
            onKeyDown={event => {
              if (event.key === 'Escape' && removingProjectId === null) {
                setProjectToDelete(null)
              }
            }}
            tabIndex={-1}
          >
            <div className="ambio-remove-modal__head">
              <span className="ambio-remove-modal__kicker">DELETE PROJECT MAP</span>
              <h3 id="ambio-remove-title">Delete the map for &ldquo;{projectToDelete.name}&rdquo;?</h3>
              <button
                className="ambio-remove-modal__close"
                onClick={() => setProjectToDelete(null)}
                aria-label="Cancel"
                disabled={removingProjectId !== null}
              >
                ×
              </button>
            </div>

            <p className="ambio-remove-modal__body">
              Ambio will forget this project: its systems, layout, sheets, and change history move to Recently Deleted,
              where you can restore them for 30 days. Your code on disk is not touched. To only tidy this list, use
              Hide from recents instead.
            </p>

            {removeError && <div className="ambio-create__error" role="alert">{removeError}</div>}

            <div className="ambio-remove-modal__actions">
              <button
                className="ambio-remove-modal__cancel"
                onClick={() => setProjectToDelete(null)}
                disabled={removingProjectId !== null}
                autoFocus
              >
                Cancel
              </button>
              <button
                className="ambio-remove-modal__danger"
                onClick={() => void confirmDelete()}
                disabled={removingProjectId !== null}
              >
                {removingProjectId !== null ? 'Deleting…' : 'Delete Map'}
              </button>
            </div>
          </div>
        </div>
      )}

      {trashOpen && (
        <div className="ambio-create__scrim" onClick={() => !trashBusy && setTrashOpen(false)}>
          <div
            className="ambio-remove-modal ambio-trash-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ambio-trash-title"
            onClick={event => event.stopPropagation()}
            onKeyDown={event => { if (event.key === 'Escape' && !trashBusy) setTrashOpen(false) }}
            tabIndex={-1}
          >
            <div className="ambio-remove-modal__head">
              <span className="ambio-remove-modal__kicker">RECENTLY DELETED</span>
              <h3 id="ambio-trash-title">Deleted project maps</h3>
              <button className="ambio-remove-modal__close" onClick={() => setTrashOpen(false)} aria-label="Close" disabled={trashBusy !== null}>×</button>
            </div>
            <p className="ambio-remove-modal__body">
              Maps stay here for 30 days after you delete them, then Ambio removes them for good.
            </p>
            {trashError && <div className="ambio-create__error" role="alert">{trashError}</div>}
            {trash.length === 0
              ? <p className="ambio-trash-modal__empty">Nothing here.</p>
              : (
                <ul className="ambio-trash-modal__list" aria-label="Deleted project maps">
                  {trash.map(entry => (
                    <li key={entry.trashId}>
                      <span className="ambio-trash-modal__copy">
                        <strong>{entry.config.name}</strong>
                        <small title={entry.config.rootPath}>{entry.config.rootPath}</small>
                        <small>Deleted {timeAgo(entry.deletedAt)}, {daysLeft(entry.expiresAt)}</small>
                      </span>
                      <button
                        className="ambio-remove-modal__cancel"
                        onClick={() => void purgeFromTrash(entry)}
                        disabled={trashBusy !== null}
                      >
                        Delete Forever
                      </button>
                      <button
                        className="ambio-create__go"
                        onClick={() => void restoreFromTrash(entry)}
                        disabled={trashBusy !== null}
                      >
                        {trashBusy === entry.trashId ? 'Working…' : 'Restore'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
          </div>
        </div>
      )}

      {missingProject && (
        <div className="ambio-create__scrim" onClick={() => !locating && setMissingProject(null)}>
          <div
            className="ambio-remove-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ambio-missing-title"
            onClick={event => event.stopPropagation()}
            onKeyDown={event => { if (event.key === 'Escape' && !locating) setMissingProject(null) }}
            tabIndex={-1}
          >
            <div className="ambio-remove-modal__head">
              <span className="ambio-remove-modal__kicker">FOLDER NOT FOUND</span>
              <h3 id="ambio-missing-title">Where did &ldquo;{missingProject.name}&rdquo; go?</h3>
              <button
                className="ambio-remove-modal__close"
                onClick={() => setMissingProject(null)}
                aria-label="Cancel"
                disabled={locating}
              >
                ×
              </button>
            </div>
            <p className="ambio-remove-modal__body">
              Ambio can&rsquo;t find <code>{missingProject.rootPath}</code>. If you moved or renamed the folder, point
              Ambio at its new location and the map, layout, and history come with it. Your files stay where they are.
            </p>
            {removeError && <div className="ambio-create__error" role="alert">{removeError}</div>}
            <div className="ambio-remove-modal__actions">
              <button
                className="ambio-remove-modal__cancel"
                onClick={() => { const project = missingProject; setMissingProject(null); setProjectToDelete(project) }}
                disabled={locating}
              >
                Delete Map
              </button>
              <button
                className="ambio-create__go"
                onClick={() => void locateProject(missingProject)}
                disabled={locating}
                autoFocus
              >
                {locating ? 'Moving map…' : 'Locate Folder…'}
              </button>
            </div>
          </div>
        </div>
      )}

      {openingCodebase && (
        <OpenCodebaseDialog
          onClose={() => setOpeningCodebase(false)}
          onOpen={config => {
            setOpeningCodebase(false)
            onOpenProject(config)
          }}
        />
      )}

      {creating && (
        <div className="ambio-create__scrim" onClick={() => !createBusy && setCreating(false)}>
          <div
            className="ambio-create"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ambio-create-title"
            onClick={event => event.stopPropagation()}
          >
            <div className="ambio-create__head">
              <span className="ambio-create__kicker">NEW PROJECT</span>
              <h3 id="ambio-create-title">Create a model from scratch</h3>
              <button className="ambio-create__close" onClick={() => setCreating(false)} aria-label="Cancel" disabled={createBusy}>×</button>
            </div>

            <label className="ambio-create__field">
              <span>PROJECT NAME</span>
              <input
                autoFocus
                value={newName}
                onChange={event => { setNewName(event.target.value); setCreateError(null) }}
                onKeyDown={event => { if (event.key === 'Enter' && canCreate) void confirmCreate() }}
                placeholder="e.g. pose-engine"
              />
            </label>

            <label className="ambio-create__field">
              <span>LOCATION</span>
              <button type="button" className="ambio-create__location" onClick={() => void chooseLocation()}>
                {newLocation
                  ? <code title={newLocation}>{newLocation}</code>
                  : <em>Choose a parent folder…</em>}
                <span aria-hidden="true">⌕</span>
              </button>
            </label>

            {newLocation && safeName && (
              <p className="ambio-create__preview">
                Creates <code>{newLocation}{newLocation.includes('\\') ? '\\' : '/'}{safeName}</code>
              </p>
            )}

            {createError && <div className="ambio-create__error" role="alert">{createError}</div>}

            <div className="ambio-create__actions">
              <button className="ambio-create__cancel" onClick={() => setCreating(false)} disabled={createBusy}>Cancel</button>
              <button className="ambio-create__go" onClick={() => void confirmCreate()} disabled={!canCreate}>
                {createBusy ? 'Creating…' : 'Create & Open'} <span aria-hidden="true">→</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}

function daysLeft(expiresAt: number): string {
  const days = Math.max(0, Math.ceil((expiresAt - Date.now()) / 86_400_000))
  return days <= 1 ? 'removed within a day' : `${days} days left`
}

function SupportLinks({ trashCount, onOpenTrash }: { trashCount: number; onOpenTrash: () => void }) {
  const update = useUpdateStatus()
  return (
    <nav className="ambio-launcher__support" aria-label="Maps and settings">
      {update.state !== 'idle' && (
        <button type="button" className="ambio-launcher__update" onClick={() => void window.ambio.installUpdate()}>
          {update.state === 'ready'
            ? `Restart to update to ${update.version}`
            : `Download Ambio ${update.version}`}
        </button>
      )}
      <button type="button" onClick={() => emitCommand('project.importMap')}>Import a map</button>
      {trashCount > 0 && <button type="button" onClick={onOpenTrash}>Recently deleted ({trashCount})</button>}
      <button type="button" onClick={() => emitCommand('app.settings')}>Settings</button>
    </nav>
  )
}

function ProjectDeckSignals({ status, setupUnfinished }: { status?: CommandDeckStatus; setupUnfinished: boolean }) {
  // Opening this project goes back into setup; say so before anything else.
  const unfinished = setupUnfinished
    ? <span className="ambio-launcher__deck-signal ambio-launcher__deck-signal--attention">SETUP NOT FINISHED</span>
    : null
  if (!status) {
    return <span className="ambio-launcher__deck-signals ambio-launcher__deck-signals--loading">{unfinished ?? 'READING MAP…'}</span>
  }
  if (!status.indexed) {
    return <span className="ambio-launcher__deck-signals">{unfinished ?? 'NOT INDEXED YET'}</span>
  }
  const signals: Array<{ label: string; tone?: string }> = []
  if (status.activeWork.length > 0) {
    signals.push({
      label: `${status.activeWork.length} AGENT${status.activeWork.length === 1 ? '' : 'S'} ACTIVE`,
      tone: 'live',
    })
  }
  if (status.openPlans > 0) {
    signals.push({ label: `${status.openPlans} OPEN PLAN${status.openPlans === 1 ? '' : 'S'}` })
  }
  if (status.pendingProposals > 0) {
    signals.push({ label: `${status.pendingProposals} PROPOSAL${status.pendingProposals === 1 ? '' : 'S'}` })
  }
  if (signals.length === 0 && !unfinished) {
    signals.push({ label: `${status.systems} SYSTEM${status.systems === 1 ? '' : 'S'}`, tone: 'clean' })
  }
  return (
    <span className="ambio-launcher__deck-signals">
      {unfinished}
      {signals.slice(0, unfinished ? 2 : 3).map(signal => (
        <span
          key={signal.label}
          className={signal.tone
            ? `ambio-launcher__deck-signal ambio-launcher__deck-signal--${signal.tone}`
            : 'ambio-launcher__deck-signal'}
        >
          {signal.label}
        </span>
      ))}
    </span>
  )
}

export function timeAgo(ts: number, now = Date.now()): string {
  const diff = Math.max(0, now - ts)
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}
