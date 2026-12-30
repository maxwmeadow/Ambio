import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { markWords, projectMarks, type ProjectMark } from '../../shared/projectNews'
import type { ProjectConfig } from '../../shared/types'
import { requestOpenRecent } from '../app/commands'
import { useProjectNewsStore } from '../store/projectNewsStore'

/** The Sessions button's own dot: gold when something waits for the person, green when there is something new. */
const Dot = ({ mark }: { mark: ProjectMark }) => <i className="ambio-project-dot" data-kind={mark.waiting ? 'needs-you' : 'new'} aria-hidden="true" />

export function ProjectSwitcher({ workspaceId, projectName }: { workspaceId: string; projectName: string }) {
  const panelId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [projects, setProjects] = useState<ProjectConfig[] | 'loading' | 'error'>('loading')

  useEffect(() => {
    const popup = panel.current
    if (!popup) return
    popup.popover = 'manual'
    const syncOpen = () => setOpen(popup.matches(':popover-open'))
    const dismiss = () => { if (popup.matches(':popover-open')) popup.hidePopover() }
    popup.addEventListener('toggle', syncOpen)
    window.addEventListener('resize', dismiss)
    return () => {
      popup.removeEventListener('toggle', syncOpen)
      window.removeEventListener('resize', dismiss)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    let active = true
    setProjects('loading')
    void window.ambio.listRecentProjects().then(list => {
      if (active) setProjects(list.filter(project => !project.rootMissing).sort((a, b) =>
        (b.openedAt ?? 0) - (a.openedAt ?? 0) || a.name.localeCompare(b.name)))
    }).catch(() => { if (active) setProjects('error') })
    return () => { active = false }
  }, [open])

  const close = () => {
    panel.current?.hidePopover()
    setOpen(false)
    trigger.current?.focus()
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && (panel.current?.contains(target) || trigger.current?.contains(target))) return
      panel.current?.hidePopover()
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const toggle = () => {
    const popup = panel.current, button = trigger.current
    if (!popup || !button) return
    if (popup.matches(':popover-open')) { close(); return }
    const anchor = button.getBoundingClientRect()
    popup.style.top = `${anchor.bottom + 6}px`
    popup.style.maxHeight = `${Math.min(360, window.innerHeight - anchor.bottom - 14)}px`
    popup.showPopover()
    popup.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - popup.offsetWidth - 8))}px`
    setOpen(true)
    popup.focus()
  }

  const waiting = useProjectNewsStore(state => state.waiting), ended = useProjectNewsStore(state => state.ended)
  const marks = useMemo(() => projectMarks(waiting, ended, workspaceId), [waiting, ended, workspaceId])
  const elsewhere = useMemo(() => [...marks.values()].reduce((sum, mark) => ({ waiting: sum.waiting + mark.waiting, ended: sum.ended + mark.ended }), { waiting: 0, ended: 0 }), [marks])
  const news = markWords(elsewhere)
  const available = Array.isArray(projects) ? projects : []
  const others = available.filter(project => project.id !== workspaceId)
  // A name says which project, unless two share it: then the folder it is in does.
  const shared = (name: string) => available.filter(project => project.name === name).length > 1
  const folderOf = (path: string) => path.split(/[\\/]+/).filter(Boolean).at(-2) ?? path
  return <>
    <button ref={trigger} type="button" className="ambio-project-button"
      title={news ? `${projectName}. In other projects: ${news}` : projectName} aria-label={`Switch project, ${projectName}${news ? `. In other projects: ${news}` : ''}`} aria-haspopup="dialog"
      aria-expanded={open} aria-controls={panelId} onClick={toggle}>
      <span>Project{news && <Dot mark={elsewhere} />}</span>
      <strong>{projectName}</strong>
    </button>
    <div ref={panel} id={panelId} className="ambio-project-switcher" role="dialog" aria-label="Switch project" tabIndex={-1}>
      <div className="ambio-project-switcher__list">
        {others.map(project => {
          const mark = marks.get(project.id)
          return <button type="button" key={project.id} title={project.rootPath} onClick={() => {
          close()
          requestOpenRecent(project.id)
        }}><strong>{project.name}</strong>{shared(project.name) && <small>{folderOf(project.rootPath)}</small>}{mark && <em><Dot mark={mark} />{markWords(mark)}</em>}</button>
        })}
        {projects === 'loading' && <p role="status">Loading projects…</p>}
        {projects === 'error' && <p role="status">Could not load projects.</p>}
        {Array.isArray(projects) && others.length === 0 && <p>No other available projects.</p>}
      </div>
    </div>
  </>
}
