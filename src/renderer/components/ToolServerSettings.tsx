import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DisclosureSummary } from './ui/Chevron'
import {
  describeServer, parseServerInput, placeholders, serversToJson,
  type ConnectionState, type ToolServerConfig, type ToolServerList, type ToolServerScope, type ToolServerStatus,
} from '../../shared/toolServers'
import { SettingsHead } from './SettingsPage'
import '../styles/toolServers.css'

/**
 * Settings, MCP servers: add a server once and every agent Ambio is installed
 * in gets its tools through the Ambio tools entry. Paste what the server's own
 * instructions say to add (the mcpServers JSON or a "claude mcp add" command),
 * for all projects or for the projects ticked. A server in several projects is
 * saved under each one and shown here as one row.
 */

// The standard shape, pretty-printed: what most server READMEs show.
const EXAMPLE = [
  '{',
  '  "mcpServers": {',
  '    "server-name": {',
  '      "command": "npx",',
  '      "args": ["-y", "package-name"]',
  '    }',
  '  }',
  '}',
].join('\n')
const EXAMPLE_ROWS = EXAMPLE.split('\n').length
/** Past this the box scrolls instead of growing. */
const INPUT_MAX_HEIGHT = 360

const folderName = (root: string) => root.split(/[\\/]/).filter(Boolean).pop() ?? root
const sameRoot = (a: string, b: string) => a.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase() === b.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()

interface ProjectChoice { root: string; name: string }

/** One row: a server, everywhere it applies with the same configuration. */
interface ServerRow {
  key: string
  name: string
  config: ToolServerConfig
  global: boolean
  roots: string[]
  statuses: ToolServerStatus[]
}

function groupRows(servers: ToolServerStatus[]): ServerRow[] {
  const rows = new Map<string, ServerRow>()
  for (const server of servers) {
    const global = server.scope.kind === 'global'
    const key = global ? `global/${server.name}` : `projects/${server.name}/${JSON.stringify(server.config)}`
    const row = rows.get(key) ?? { key, name: server.name, config: server.config, global, roots: [], statuses: [] }
    if (server.scope.kind === 'project') row.roots.push(server.scope.root)
    row.statuses.push(server)
    rows.set(key, row)
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || Number(b.global) - Number(a.global))
}

const scopesOf = (row: Pick<ServerRow, 'global' | 'roots'>): ToolServerScope[] =>
  row.global ? [{ kind: 'global' }] : row.roots.map(root => ({ kind: 'project', root }))

/** The row's state: working if any copy works; otherwise the most telling one. */
function rowState(row: ServerRow): { state: ConnectionState; error?: string; tools: ToolServerStatus['tools'] } {
  const ready = row.statuses.find(status => status.state === 'ready')
  if (ready) return { state: 'ready', tools: ready.tools }
  for (const state of ['failed', 'starting', 'off'] as ConnectionState[]) {
    const found = row.statuses.find(status => status.state === state)
    if (found) return { state, error: found.error, tools: [] }
  }
  return { state: 'idle', tools: [] }
}

function stateText(row: ServerRow, state: ReturnType<typeof rowState>): string {
  switch (state.state) {
    case 'off': return 'Off'
    case 'starting': return 'Starting…'
    case 'ready': return state.tools.length === 1 ? '1 tool' : `${state.tools.length} tools`
    case 'failed': return 'Not working'
    default: return row.global ? 'Not started' : 'Starts when an agent works in the project'
  }
}

/** The JSON a person would paste for this server, for editing it. */
function editableText(name: string, config: ToolServerConfig): string {
  return serversToJson({ [name]: config })
}

export function ToolServerSettings({ projectRoot }: { projectRoot?: string; projectName?: string }) {
  const [list, setList] = useState<ToolServerList>({ servers: [], agents: [] })
  const [loaded, setLoaded] = useState(false)
  const [adding, setAdding] = useState(false)
  const [known, setKnown] = useState<ProjectChoice[]>([])
  const [text, setText] = useState('')
  const [description, setDescription] = useState('')
  const [where, setWhere] = useState<'all' | 'projects'>('all')
  const [chosen, setChosen] = useState<string[]>([])
  const [editing, setEditing] = useState<{ name: string; scopes: ToolServerScope[]; disabled?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reformatted, setReformatted] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)

  // The box fits what is in it, up to INPUT_MAX_HEIGHT; empty, it shows the whole example.
  useLayoutEffect(() => {
    const box = input.current
    if (!box) return
    box.style.height = ''
    if (!text) return
    box.style.height = '0px'
    const borders = box.offsetHeight - box.clientHeight
    box.style.height = `${Math.min(box.scrollHeight + borders, INPUT_MAX_HEIGHT)}px`
  }, [text])

  useEffect(() => {
    const refresh = () => { void window.ambio.listToolServers().then(next => { setList(next); setLoaded(true) }) }
    refresh()
    void window.ambio.listRecentProjects().then(projects => setKnown(projects.map(project => ({ root: project.rootPath, name: project.name }))))
    return window.ambio.onToolServersChanged(refresh)
  }, [])

  const rows = useMemo(() => groupRows(list.servers), [list.servers])
  // With no servers yet, adding one is what the page is for.
  const formOpen = adding || !!editing || (loaded && rows.length === 0)
  useEffect(() => {
    if (!adding && !editing) return
    input.current?.focus({ preventScroll: true })
    input.current?.closest('.ambio-tool-servers__form')?.scrollIntoView({ block: 'nearest' })
  }, [adding, editing])

  // Every project Ambio knows, and any a server still names after its project was removed.
  const projects = useMemo(() => {
    const all = [...known]
    for (const row of rows) for (const root of row.roots) {
      if (!all.some(project => sameRoot(project.root, root))) all.push({ root, name: folderName(root) })
    }
    return all.sort((a, b) => a.name.localeCompare(b.name))
  }, [known, rows])
  const projectName = (root: string) => projects.find(project => sameRoot(project.root, root))?.name ?? folderName(root)

  let parsed: Record<string, ToolServerConfig> | undefined
  let parseError: string | undefined
  if (text.trim()) {
    try { parsed = parseServerInput(text, editing?.name).servers } catch (problem) { parseError = (problem as Error).message }
  }
  const unfilled = parsed ? Object.entries(parsed).flatMap(([name, config]) => placeholders(config).map(place => `${name} ${place}`)) : []
  const scopes: ToolServerScope[] = where === 'all' ? [{ kind: 'global' }] : chosen.map(root => ({ kind: 'project', root }))

  const reset = () => { setAdding(false); setText(''); setReformatted(false); setDescription(''); setEditing(null); setError(null); setWhere('all'); setChosen([]) }

  const chooseProjects = () => {
    setWhere('projects')
    if (chosen.length === 0 && projectRoot) setChosen([projectRoot])
  }
  const toggleProject = (root: string, on: boolean) =>
    setChosen(current => on ? [...current.filter(item => !sameRoot(item, root)), root] : current.filter(item => !sameRoot(item, root)))

  const refreshList = async () => setList(await window.ambio.listToolServers())

  const add = async () => {
    if (!parsed || scopes.length === 0) return
    setBusy(true)
    setError(null)
    try {
      const entries = Object.entries(parsed)
      for (const [name, config] of entries) {
        const next: ToolServerConfig = {
          ...config,
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(editing?.disabled ? { disabled: true } : {}),
        }
        await window.ambio.saveToolServer(scopes, name, next, editing && entries.length === 1 ? { scopes: editing.scopes, name: editing.name } : undefined)
      }
      reset()
      await refreshList()
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem))
    } finally {
      setBusy(false)
    }
  }

  const edit = (row: ServerRow) => {
    setEditing({ name: row.name, scopes: scopesOf(row), disabled: row.config.disabled })
    setText(editableText(row.name, row.config))
    setDescription(row.config.description ?? '')
    setWhere(row.global ? 'all' : 'projects')
    setChosen(row.global ? [] : row.roots)
    setError(null)
  }

  const toggle = async (row: ServerRow, on: boolean) => {
    const { disabled: _disabled, ...config } = row.config
    await window.ambio.saveToolServer(scopesOf(row), row.name, on ? config : { ...config, disabled: true }, { scopes: scopesOf(row), name: row.name })
    await refreshList()
  }

  const remove = async (row: ServerRow) => {
    await window.ambio.removeToolServer(scopesOf(row), row.name)
    if (editing?.name === row.name) reset()
    await refreshList()
  }

  const placesText = (row: ServerRow) => {
    if (row.global) return 'All projects'
    const names = row.roots.map(projectName)
    return names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
  }

  return (
    <div className="ambio-tool-servers">
      <SettingsHead title="MCP servers" action={rows.length > 0 && !formOpen
        && <button type="button" className="ambio-settings__button ambio-tool-servers__primary" onClick={() => setAdding(true)}>Add server</button>}>
        Add a server once and every agent gets its tools while Ambio is open: Ambio chat, every agent Ambio runs for you, and
        {list.agents.length > 0
          ? <> {list.agents.join(', ')} in {list.agents.length === 1 ? 'its own app' : 'their own apps'}.</>
          : <> any agent you connect under Agents, in its own app.</>}
      </SettingsHead>

      {formOpen && <div className="ambio-settings__card ambio-tool-servers__form">
        <div className="ambio-tool-servers__label-row">
          <label className="ambio-tool-servers__label" htmlFor="ambio-tool-server-config">
            {editing ? `Edit ${editing.name}` : 'Add a server'}
          </label>
          <small>Paste what the server’s instructions say to add.</small>
        </div>
        <textarea
          id="ambio-tool-server-config"
          className="ambio-tool-servers__input"
          spellCheck={false}
          ref={input}
          rows={text ? 1 : EXAMPLE_ROWS}
          placeholder={EXAMPLE}
          value={text}
          onChange={event => { setText(event.target.value); setError(null); setReformatted(false) }}
          onPaste={event => {
            // Pasted into an empty box, anything Ambio can read (another client's
            // shape, an "mcp add" command, one line of JSON) becomes the standard block.
            if (text.trim()) return
            const pasted = event.clipboardData.getData('text')
            try {
              const pretty = serversToJson(parseServerInput(pasted).servers)
              if (pretty === pasted.trim()) return
              event.preventDefault()
              setText(pretty)
              setReformatted(true)
              setError(null)
            } catch { /* left as pasted, with the problem shown below */ }
          }}
        />
        {parsed && !parseError && (
          <ul className="ambio-tool-servers__preview" aria-label="What Ambio read">
            {Object.entries(parsed).map(([name, config]) => (
              <li key={name}><strong>{name}</strong> {describeServer(config)}</li>
            ))}
            {reformatted && <li className="ambio-tool-servers__preview-note">Rewritten in the standard mcpServers format so you can check and edit it.</li>}
          </ul>
        )}
        <input
          className="ambio-tool-servers__description"
          type="text"
          placeholder="What it’s for, so agents know when to use it (optional)"
          aria-label="What the server is for"
          value={description}
          onChange={event => setDescription(event.target.value)}
        />

        <div className="ambio-tool-servers__where">
          <span className="ambio-tool-servers__where-label" id="ambio-tool-server-where">Available in</span>
          <div className="ambio-tool-servers__segmented" role="radiogroup" aria-labelledby="ambio-tool-server-where">
            <button type="button" role="radio" aria-checked={where === 'all'} onClick={() => setWhere('all')}>All projects</button>
            <button type="button" role="radio" aria-checked={where === 'projects'} disabled={projects.length === 0} onClick={chooseProjects}>Chosen projects</button>
          </div>
        </div>
        {where === 'projects' && (
          <div className="ambio-tool-servers__projects" role="group" aria-label="Projects">
            {projects.map(project => {
              const checked = chosen.some(root => sameRoot(root, project.root))
              return (
                <label key={project.root} className="ambio-tool-servers__project" title={project.root}>
                  <input type="checkbox" checked={checked} onChange={event => toggleProject(project.root, event.target.checked)} />
                  <span>{project.name}</span>
                  {projectRoot && sameRoot(project.root, projectRoot) && <small>Open now</small>}
                </label>
              )
            })}
          </div>
        )}

        {parseError && <p className="ambio-tool-servers__problem" role="alert">{parseError}</p>}
        {unfilled.length > 0 && (
          <p className="ambio-tool-servers__problem" role="alert">
            Replace the placeholder {unfilled.length === 1 ? 'value' : 'values'} first: {unfilled.join(', ')}.
          </p>
        )}
        {where === 'projects' && chosen.length === 0 && parsed && <p className="ambio-tool-servers__problem" role="alert">Tick at least one project.</p>}
        {error && <p className="ambio-tool-servers__problem" role="alert">{error}</p>}

        <div className="ambio-tool-servers__actions">
          {rows.length > 0 && <button type="button" className="ambio-settings__button" onClick={reset}>Cancel</button>}
          <button
            type="button"
            className="ambio-settings__button ambio-tool-servers__primary"
            disabled={!parsed || unfilled.length > 0 || scopes.length === 0 || busy}
            onClick={() => void add()}
          >
            {busy ? 'Starting…' : editing ? 'Save' : parsed && Object.keys(parsed).length > 1 ? `Add ${Object.keys(parsed).length} servers` : 'Add'}
          </button>
        </div>
      </div>}

      {rows.length > 0 && (
        <ul className="ambio-tool-servers__list" aria-label="MCP servers">
          {rows.map(row => {
            const state = rowState(row)
            return (
              <li key={row.key} className="ambio-tool-servers__server" data-state={state.state}>
                <div className="ambio-tool-servers__head">
                  <div className="ambio-tool-servers__title">
                    <strong>{row.name}</strong>
                    <span className="ambio-tool-servers__scope" title={row.global ? undefined : row.roots.join('\n')}>{placesText(row)}</span>
                    <span className="ambio-tool-servers__state">{stateText(row, state)}</span>
                  </div>
                  <div className="ambio-tool-servers__buttons">
                    {state.state === 'failed' && (
                      <button type="button" className="ambio-tool-servers__quiet" onClick={() => void window.ambio.restartToolServer(scopesOf(row), row.name)}>Try again</button>
                    )}
                    <button type="button" className="ambio-tool-servers__quiet" onClick={() => edit(row)}>Edit</button>
                    <button type="button" className="ambio-tool-servers__quiet ambio-tool-servers__quiet--danger" onClick={() => void remove(row)}>Remove</button>
                    <input
                      className="ambio-tool-servers__switch"
                      type="checkbox"
                      role="switch"
                      title={row.config.disabled ? 'Off: agents don’t get this server' : 'On: agents get this server'}
                      aria-label={`Offer ${row.name} to agents`}
                      checked={!row.config.disabled}
                      onChange={event => void toggle(row, event.target.checked)}
                    />
                  </div>
                </div>
                {row.config.description && <small className="ambio-tool-servers__about">{row.config.description}</small>}
                {state.state === 'failed' && state.error && <pre className="ambio-tool-servers__error">{state.error}</pre>}
                {placeholders(row.config).length > 0 && state.state !== 'failed' && (
                  <small className="ambio-tool-servers__about">Still has a placeholder in {placeholders(row.config).join(', ')}.</small>
                )}
                {state.tools.length > 0 && (
                  <details className="ambio-tool-servers__tools">
                    <DisclosureSummary>Tools</DisclosureSummary>
                    <dl className="ambio-tool-servers__tool-list">
                      {state.tools.map(tool => (
                        <div key={tool.name} className="ambio-tool-servers__tool">
                          <dt><code>{tool.name}</code></dt>
                          <dd title={tool.description}>{tool.description?.split('\n')[0] ?? ''}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
