import React from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { DbDependency, DbFile, DbInfraNode, DbSystem } from '../../shared/types'
import { IMPLEMENTATION_LABEL, RELATIONSHIP_LABEL, RELATIONSHIP_ORDER, ROLE_LABEL, readDetectedBy } from '../canvas/infraRoles'
import { apiUpdateSystem } from '../canvas/arcdApi'
import { filenameForLanguage, languageDefinition, languageFromFilename, LanguagePicker } from '../canvas/languages'
import { plannedFileProperties, plannedFileSymbols, renamePlannedFile, fileSymbolTab, plannedDescription } from '../canvas/plannedFileIdentity'
import { UmlMetadataPanel } from '../canvas/nodes/UmlMetadataPanel'
import { useGraphStore } from '../store/graphStore'
import { usePresence } from './ui/usePresence'
import { useRegistryStore } from '../store/registryStore'
import {
  plannedMetadata,
  plannedMembers,
  useSheetStore,
  type PlannedNode,
  type PlannedNodeMetadata,
} from '../store/sheetStore'
import { archdApi } from '../archdEndpoint.ts'
import { useCheckoutStore } from '../store/checkoutStore'

import { DisclosureSummary } from './ui/Chevron'
import { InfraProfile } from './InfraProfile'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import '../styles/infraInspector.css'

/**
 * Tells the page the properties panel is open or closing, so the canvas, its
 * controls and the session strip make room for it (appChrome.css).
 */
function useDockedPanelState(state: 'open' | 'closing' | null): void {
  React.useLayoutEffect(() => {
    const body = document.body
    if (state) body.dataset.detailPanelState = state
    else delete body.dataset.detailPanelState
  }, [state])
  React.useLayoutEffect(() => () => { delete document.body.dataset.detailPanelState }, [])
}

export function DetailPanel() {
  const { liveInspectedId, files, systems, infraNodes, dependencies, setSelectedNode, setInspectedNode } = useGraphStore(
    useShallow(s => ({
      liveInspectedId: s.inspectedNodeId,
      files: s.files,
      systems: s.systems,
      infraNodes: s.infraNodes,
      dependencies: s.dependencies,
      setSelectedNode: s.setSelectedNode,
      setInspectedNode: s.setInspectedNode,
    }))
  )
  const plannedNodes = useSheetStore(s => s.planned)
  // While it closes, the panel keeps showing what it was showing.
  const lastInspected = React.useRef<string | null>(null)
  if (liveInspectedId) lastInspected.current = liveInspectedId
  const presence = usePresence(!!liveInspectedId)
  const inspectedNodeId = liveInspectedId ?? (presence.closing ? lastInspected.current : null)
  const shown = !!inspectedNodeId && (
    files.some(candidate => candidate.id === inspectedNodeId) || systems.some(candidate => candidate.id === inspectedNodeId) ||
    infraNodes.some(candidate => candidate.id === inspectedNodeId) ||
    (inspectedNodeId.startsWith('planned:') && plannedNodes.some(node => node.id === inspectedNodeId.slice('planned:'.length))))
  // Code covers the map and its properties panel: it takes no room there.
  const codeOpen = useSourcePreviewStore(s => s.visible && s.workspaceId === useGraphStore.getState().currentProject?.id)
  useDockedPanelState(shown && !codeOpen ? presence.closing ? 'closing' : 'open' : null)

  if (!inspectedNodeId) return null

  const file = files.find(candidate => candidate.id === inspectedNodeId)
  const system = !file ? systems.find(candidate => candidate.id === inspectedNodeId) : undefined
  const infra = !file && !system ? infraNodes.find(candidate => candidate.id === inspectedNodeId) : undefined
  const planned = inspectedNodeId.startsWith('planned:')
    ? plannedNodes.find(node => node.id === inspectedNodeId.slice('planned:'.length))
    : undefined

  if (!file && !system && !infra && !planned) return null

  const typeLabel = planned
    ? `Planned ${planned.kind.replace('_', ' ')}`
    : file
      ? 'File'
      : system
        ? 'System'
        : 'Infrastructure'

  return (
    <aside
      className="ambio-detail-panel"
      aria-label={`${typeLabel} properties`}
      data-inspected-node-id={inspectedNodeId}
      data-closing={presence.closing || undefined}
      data-infrastructure={!!infra || undefined}
    >
      <header className="ambio-detail-panel__titlebar">
        <span>Properties</span>
        <span className="ambio-detail-panel__type">{typeLabel}</span>
        <button
          type="button"
          className="ambio-detail-panel__close"
          aria-label="Close properties"
          onClick={() => setInspectedNode(null)}
        >
          ×
        </button>
      </header>

      <div className="ambio-detail-panel__body">
        {planned && <PlannedDetail node={planned} />}
        {file && !planned && (
          <FileDetail
            file={file}
            systems={systems}
            dependencies={dependencies}
            setSelectedNode={id => {
              setSelectedNode(id)
              setInspectedNode(id)
            }}
          />
        )}
        {system && <SystemDetail system={system} files={files} systems={systems} />}
        {infra && (
          <InfraDetail
            key={infra.id}
            infra={infra}
            dependencies={dependencies}
            onOpen={id => {
              setSelectedNode(id)
              setInspectedNode(id)
            }}
          />
        )}
      </div>
    </aside>
  )
}

function InspectorIdentity({
  kicker,
  name,
  detail,
}: {
  kicker: string
  name: string
  detail?: React.ReactNode
}) {
  return (
    <div className="ambio-detail-panel__identity">
      <div className="ambio-detail-panel__kicker">{kicker}</div>
      <h2>{name}</h2>
      {detail && <div className="ambio-detail-panel__identity-detail">{detail}</div>}
    </div>
  )
}

function InspectorText({
  label,
  value,
  multiline,
  onCommit,
}: {
  label: string
  value: string
  multiline?: boolean
  onCommit: (value: string) => void
}) {
  const [draft, setDraft] = React.useState(value)
  React.useEffect(() => setDraft(value), [value])
  const common = {
    value: draft,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value),
    onBlur: () => {
      if (draft !== value) onCommit(draft)
    },
    className: 'ambio-inspector-input',
  }

  return (
    <label className="ambio-inspector-field">
      <span className="ambio-inspector-field__label">{label}</span>
      {multiline ? <textarea {...common} rows={3} /> : <input {...common} />}
    </label>
  )
}

interface KeyValueRow {
  id: number
  key: string
  value: string
}

function KeyValueEditor({
  label,
  value,
  onChange,
}: {
  label: string
  value: Record<string, string>
  onChange: (value: Record<string, string>) => void
}) {
  const nextId = React.useRef(0)
  const toRows = React.useCallback((record: Record<string, string>): KeyValueRow[] =>
    Object.entries(record).map(([key, entryValue]) => ({
      id: nextId.current++,
      key,
      value: entryValue,
    })), [])
  const serialized = JSON.stringify(value)
  const lastCommitted = React.useRef(serialized)
  const [rows, setRows] = React.useState<KeyValueRow[]>(() => toRows(value))

  React.useEffect(() => {
    if (serialized === lastCommitted.current) return
    lastCommitted.current = serialized
    setRows(toRows(value))
  }, [serialized, toRows, value])

  const commit = (nextRows: KeyValueRow[]) => {
    const next: Record<string, string> = {}
    for (const row of nextRows) {
      const key = row.key.trim()
      if (key) next[key] = row.value
    }
    const nextSerialized = JSON.stringify(next)
    if (nextSerialized === serialized) return
    lastCommitted.current = nextSerialized
    onChange(next)
  }

  const updateRow = (id: number, field: 'key' | 'value', entryValue: string) => {
    setRows(current => current.map(row => row.id === id ? { ...row, [field]: entryValue } : row))
  }
  const removeRow = (id: number) => {
    const next = rows.filter(row => row.id !== id)
    setRows(next)
    commit(next)
  }
  const addRow = () => {
    setRows(current => [...current, { id: nextId.current++, key: '', value: '' }])
  }

  return (
    <div className="ambio-inspector-field">
      <div className="ambio-inspector-field__label">{label}</div>
      {rows.length > 0 && (
        <div className="ambio-inspector-key-values">
          <span>Key</span>
          <span>Value</span>
          <span />
          {rows.map((row, index) => (
            <React.Fragment key={row.id}>
              <input
                autoFocus={index === rows.length - 1 && !row.key}
                className="ambio-inspector-input ambio-inspector-input--mono"
                value={row.key}
                placeholder="VARIABLE_NAME"
                onChange={event => updateRow(row.id, 'key', event.target.value)}
                onBlur={() => commit(rows)}
              />
              <input
                className="ambio-inspector-input ambio-inspector-input--mono"
                value={row.value}
                placeholder="value"
                onChange={event => updateRow(row.id, 'value', event.target.value)}
                onBlur={() => commit(rows)}
              />
              <button
                type="button"
                className="ambio-inspector-icon-button"
                aria-label={`Remove ${row.key || 'environment variable'}`}
                onClick={() => removeRow(row.id)}
              >
                ×
              </button>
            </React.Fragment>
          ))}
        </div>
      )}
      <button
        type="button"
        className="ambio-inspector-add-button"
        onClick={addRow}
        title="Add environment variable"
      >
        <span aria-hidden="true">+</span> Add variable
      </button>
    </div>
  )
}

function PlannedDetail({ node }: { node: PlannedNode }) {
  const metadata = plannedMetadata(node)
  const file = node.kind === 'file' ? plannedFileProperties(node, metadata) : null
  const symbols = file ? plannedFileSymbols(metadata, plannedMembers(node)) : []
  const updatePlanned = useSheetStore(s => s.updatePlanned)
  const { services, loaded, fetchRegistry } = useRegistryStore()
  const setInfraPickerNode = useGraphStore(s => s.setInfraPickerNode)
  const hasContainedNodes = useSheetStore(s => [
    ...s.planned.map(child => child.parentSystemId),
    ...s.elements.map(child => child.parentSystemId),
  ].includes(`planned:${node.id}`))

  React.useEffect(() => {
    if (!loaded) void fetchRegistry()
  }, [loaded, fetchRegistry])

  const update = (patch: Partial<PlannedNode>, metadataPatch?: Partial<PlannedNodeMetadata>) => {
    const current = useSheetStore.getState().layersById[node.sheetId]?.planned.find(item => item.id === node.id) ?? node
    void updatePlanned(node.workspaceId, {
      ...current,
      ...patch,
      metadata: metadataPatch ? { ...plannedMetadata(current), ...metadataPatch, version: 1 } : current.metadata,
    })
  }
  const service = metadata.service ? services.find(item => item.id === metadata.service) : undefined
  const config = metadata.config ?? {}

  return (
    <>
      <InspectorIdentity
        kicker={`Planned ${node.kind.replace('_', ' ')}`}
        name={file?.filename ?? node.name}
        detail={node.approvalStatus === 'approved' ? 'Approved proposal' : 'Proposed architecture element'}
      />
      <div className="ambio-inspector-form">
        <InspectorText label={file ? 'FILE NAME' : 'NAME'} value={file?.filename ?? node.name} onCommit={name => {
          if (!file) { update({ name }); return }
          const patch = renamePlannedFile(node, name)
          const language = languageFromFilename(patch.declaredPath)?.id
          update(patch, language ? { language } : undefined)
        }} />

        {(node.kind === 'class' || node.kind === 'file') && (
          <div className="ambio-inspector-field">
            <div className="ambio-inspector-field__label">LANGUAGE</div>
            <div className="ambio-inspector-language">
              <LanguagePicker
                value={file?.language ?? metadata.language ?? ''}
                onChange={language => {
                  update(file ? renamePlannedFile(node, filenameForLanguage(node.declaredPath || node.name, language)) : {}, { language })
                }}
              />
              <span>{languageDefinition(file?.language ?? metadata.language ?? '')?.label || file?.language || metadata.language || 'Choose language'}</span>
            </div>
          </div>
        )}

        {node.kind === 'class' && (
          <>
            <label className="ambio-inspector-field">
              <span className="ambio-inspector-field__label">CLASS KIND</span>
              <select
                className="ambio-inspector-input"
                value={metadata.classKind ?? 'class'}
                onChange={event => update({}, { classKind: event.target.value as PlannedNodeMetadata['classKind'] })}
              >
                <option value="class">Class</option>
                <option value="interface">Interface</option>
                <option value="abstract">Abstract class</option>
              </select>
            </label>
            <InspectorText label="ROLE (OPTIONAL)" value={metadata.role ?? ''} onCommit={role => update({}, { role })} />
          </>
        )}

        <InspectorText
          label="DESCRIPTION (OPTIONAL)"
          value={plannedDescription(node, metadata)}
          multiline
          onCommit={description => update({}, { description })}
        />

        {file && <Section title="Members">
          {(['function', 'variable', 'class'] as const).map(kind => <div key={kind} className="ambio-planned-file-members">
            <h4>{kind === 'class' ? 'Classes' : `${kind[0].toUpperCase()}${kind.slice(1)}s`}</h4>
            {symbols.map((symbol, index) => ({ symbol, index })).filter(({ symbol }) => fileSymbolTab(symbol.kind) === (kind === 'class' ? 'classes' : `${kind}s`)).map(({ symbol, index }) => <div key={index} style={{ display: 'flex', alignItems: 'end', gap: 4 }}>
              <InspectorText label={`${kind.toUpperCase()} NAME`} value={symbol.name} onCommit={name => update({ members: '[]' }, { symbols: symbols.map((row, i) => ({ name: i === index ? name : row.name, kind: row.kind })) })} />
              <button type="button" className="ambio-inspector-icon-button" aria-label={`Remove ${symbol.name}`} onClick={() => update({ members: '[]' }, { symbols: symbols.filter((_, i) => i !== index).map(({ name, kind }) => ({ name, kind })) })}>×</button>
            </div>)}
            <button type="button" className="ambio-inspector-add-button" onClick={() => update({ members: '[]' }, { symbols: [...symbols.map(({ name, kind }) => ({ name, kind })), { name: kind === 'function' ? 'newFunction' : kind === 'class' ? 'NewClass' : 'newVariable', kind }] })}>Add {kind}</button>
          </div>)}
        </Section>}

        {(node.kind === 'class' || node.kind === 'service') && (
          <Section title="Detailed structure">
            <div className="ambio-inspector-uml-frame">
              <UmlMetadataPanel
                kind={node.kind}
                metadata={metadata}
                editable
                onChange={next => update({}, next)}
              />
            </div>
          </Section>
        )}

        {node.kind === 'infra' && (
          <>
            <div className="ambio-inspector-field">
              <div className="ambio-inspector-field__label">INFRASTRUCTURE</div>
              <div className="ambio-inspector-service">
                <strong>{service?.name ?? 'Not assigned'}</strong>
                {service && (
                  <span>
                    {service.provider}, {service.category}{service.subtype ? ` / ${service.subtype}` : ''}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="ambio-inspector-command"
                onClick={() => setInfraPickerNode(node.id)}
              >
                {service ? 'Change infrastructure…' : 'Choose infrastructure…'}
              </button>
              {hasContainedNodes && (
                <span className="ambio-inspector-help">
                  This node contains hosted elements, so it can only be reassigned to other container-capable infrastructure.
                </span>
              )}
            </div>

            {service?.configFields?.map(field => (
              <InspectorText
                key={field}
                label={field.toUpperCase()}
                value={config[field] ?? ''}
                onCommit={value => update({}, { config: { ...config, [field]: value } })}
              />
            ))}

            {(metadata.capabilities?.includes('environment') || metadata.category === 'platform') && (
              <KeyValueEditor
                label="ENVIRONMENT VARIABLES"
                value={metadata.environmentVariables ?? {}}
                onChange={environmentVariables => update({}, { environmentVariables })}
              />
            )}

            {(metadata.capabilities?.includes('schema') || metadata.category === 'database') && (
              <InspectorText
                label="TABLES / COLLECTIONS (ONE PER LINE)"
                value={(metadata.tables ?? []).map(table =>
                  table.schema ? `${table.name}: ${table.schema}` : table.name
                ).join('\n')}
                multiline
                onCommit={value => update({}, {
                  tables: value.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
                    const [name, ...schema] = line.split(':')
                    return { name: name.trim(), schema: schema.join(':').trim() || undefined }
                  }),
                })}
              />
            )}
          </>
        )}
      </div>
    </>
  )
}

function FileDetail({
  file,
  systems,
  dependencies,
  setSelectedNode,
}: {
  file: DbFile
  systems: DbSystem[]
  dependencies: DbDependency[]
  setSelectedNode: (id: string | null) => void
}) {
  const filename = file.relPath.split('/').pop() ?? file.relPath
  const parentSystem = systems.find(system => system.id === file.systemId)
  const churn = file.churnScore ?? 0
  const outDeps = dependencies.filter(dependency => dependency.src === file.id && dependency.srcType === 'file')
  const inDeps = dependencies.filter(dependency => dependency.dst === file.id && dependency.dstType === 'file')

  const openFile = () => {
    if (window.ambio) window.ambio.showInFolder(file.path)
  }

  return (
    <>
      <InspectorIdentity
        kicker="Selected source file"
        name={filename}
        detail={(
          <button type="button" className="ambio-detail-panel__path" onClick={openFile} title="Show in folder">
            {file.relPath}
          </button>
        )}
      />

      <Section title="General">
        <div className="ambio-inspector-properties">
          <Stat label="Language" value={file.language} />
          {file.lineCount > 0 && <Stat label="Lines" value={String(file.lineCount)} />}
          {churn > 0 && <Stat label="Churn" value={`${Math.round(churn * 100)}%`} warn={churn > 0.7} />}
          {parentSystem && <Stat label="System" value={parentSystem.name} />}
        </div>
      </Section>

      {outDeps.length > 0 && (
        <DependencySection
          title={`Imports (${outDeps.length})`}
          dependencies={outDeps}
          direction="out"
          onClick={setSelectedNode}
        />
      )}
      {inDeps.length > 0 && (
        <DependencySection
          title={`Imported by (${inDeps.length})`}
          dependencies={inDeps}
          direction="in"
          onClick={setSelectedNode}
        />
      )}
    </>
  )
}

function SystemDetail({
  system,
  files,
  systems,
}: {
  system: DbSystem
  files: DbFile[]
  systems: DbSystem[]
}) {
  const childFiles = files.filter(file => file.systemId === system.id)
  const childSystems = systems.filter(candidate => candidate.parentId === system.id)
  const parent = systems.find(candidate => candidate.id === system.parentId)
  const [confirming, setConfirming] = React.useState(false)
  const [confirmationError, setConfirmationError] = React.useState<string | null>(null)

  const confirmArchitecture = async () => {
    if (confirming || system.source !== 'cluster') return
    setConfirming(true)
    setConfirmationError(null)
    try {
      await apiUpdateSystem({ ...system, source: 'user' })
    } catch (error) {
      setConfirmationError(error instanceof Error ? error.message : 'Unable to confirm system')
    } finally {
      setConfirming(false)
    }
  }

  return (
    <>
      <InspectorIdentity
        kicker="Selected system"
        name={system.name}
        detail={system.description}
      />

      <Section title="General">
        <div className="ambio-inspector-properties">
          <Stat label="Files" value={String(childFiles.length)} />
          {childSystems.length > 0 && <Stat label="Subsystems" value={String(childSystems.length)} />}
          <Stat label="Source" value={system.source} />
          {parent && <Stat label="Parent" value={parent.name} />}
        </div>
      </Section>

      {system.source === 'cluster' && (
        <Section title="Architectural proposal">
          <div className="ambio-inspector-note">
            Ambio inferred this boundary from authored names, parsed symbols, dependencies, and co-change signals.
            Confirm it to protect this system from future automatic reclustering.
          </div>
          <button
            type="button"
            className="ambio-inspector-command"
            disabled={confirming}
            onClick={() => void confirmArchitecture()}
          >
            {confirming ? 'Confirming…' : 'Confirm as architecture'}
          </button>
          {confirmationError && (
            <div className="ambio-inspector-property__value--warn">{confirmationError}</div>
          )}
        </Section>
      )}

      {system.agentNotes && (
        <Section title="Agent notes">
          <div className="ambio-inspector-note">{system.agentNotes}</div>
        </Section>
      )}

      <OtherBranchesSection systemId={system.id} />
    </>
  )
}

/** Other checkouts changing this system before anything merges. */
function OtherBranchesSection({ systemId }: { systemId: string }) {
  const branches = useCheckoutStore(state => state.bySystem.get(systemId))
  const others = branches?.filter(branch => !branch.focused) ?? []
  if (others.length === 0) return null
  return (
    <Section title="Changing on other branches">
      <ul className="ambio-inspector-branches">
        {others.map(branch => (
          <li key={branch.rootId}>
            <strong>{branch.name}</strong>
            <span>{branch.claim}</span>
            <code title={branch.files.join('\n')}>{branch.files.slice(0, 3).join(', ')}{branch.files.length > 3 ? ` +${branch.files.length - 3}` : ''}</code>
          </li>
        ))}
      </ul>
      {branches!.some(branch => branch.focused) && (
        <div className="ambio-inspector-note">The Floor’s branch changes it too, so these may conflict when they merge.</div>
      )}
    </Section>
  )
}

function DependencySection({
  title,
  dependencies,
  direction,
  onClick,
}: {
  title: string
  dependencies: DbDependency[]
  direction: 'in' | 'out'
  onClick: (id: string) => void
}) {
  const nameOf = useNodeName()
  const shown = dependencies.slice(0, 10)
  return (
    <Section title={title}>
      <div className="ambio-inspector-dependencies">
        {shown.map(dependency => {
          const target = direction === 'out' ? dependency.dst : dependency.src
          return (
            <button
              type="button"
              key={dependency.id}
              className="ambio-inspector-dependency"
              onClick={() => onClick(target)}
              title={nameOf(target)}
            >
              <span>{direction === 'out' ? '→' : '←'} {dependency.dependencyType}</span>
              <strong>{nameOf(target)}</strong>
            </button>
          )
        })}
        {dependencies.length > 10 && (
          <div className="ambio-inspector-more">+{dependencies.length - 10} more</div>
        )}
      </div>
    </Section>
  )
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="ambio-inspector-property">
      <span>{label}</span>
      <strong className={warn ? 'ambio-inspector-property__value--warn' : undefined}>{value}</strong>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="ambio-inspector-section">
      <h3>{title}</h3>
      <div className="ambio-inspector-section__body">{children}</div>
    </section>
  )
}

/** Resolves a node id to what a person calls it: a path, a system or infra name. */
function useNodeName(): (id: string) => string {
  const files = useGraphStore(state => state.files)
  const systems = useGraphStore(state => state.systems)
  const infraNodes = useGraphStore(state => state.infraNodes)
  return React.useMemo(() => {
    const names = new Map<string, string>()
    for (const file of files) names.set(file.id, file.relPath)
    for (const system of systems) names.set(system.id, system.name)
    for (const node of infraNodes) names.set(node.id, node.name)
    return (id: string) => names.get(id) ?? id
  }, [files, systems, infraNodes])
}

/**
 * An infra node as the plan says it must read (docs/INFRA.md "Why this
 * exists"): what role it plays and what fills it here, who touches it and
 * how, what code depends on inside it, and what running it locally needs.
 */
function InfraDetail({
  infra,
  dependencies,
  onOpen,
}: {
  infra: DbInfraNode
  dependencies: DbDependency[]
  onOpen: (id: string) => void
}) {
  const service = useRegistryStore(state => state.byId.get(infra.service))
  const contents = useGraphStore(state => state.infraContents)
  const requirements = useGraphStore(state => state.infraRequirements)
  const workspaceId = useGraphStore(state => state.currentProject?.id ?? '')
  const nameOf = useNodeName()
  const [error, setError] = React.useState<string | null>(null)

  const touching = dependencies.filter(d => d.dst === infra.id && d.dstType === 'infra' && d.status !== 'dismissed')
  // One row per file and kind, with the items it touches: "bookings.ts -
  // bookings, slips" rather than a row per table. A file already listed with
  // a specific relationship is not repeated under the generic "uses".
  const specificSources = new Set(touching.filter(d => d.dependencyType !== 'USES').map(d => d.src))
  const byKind = new Map<string, Map<string, { dep: DbDependency; items: string[]; proposed: boolean }>>()
  for (const dep of touching) {
    if (dep.dependencyType === 'USES' && specificSources.has(dep.src)) continue
    const rows = byKind.get(dep.dependencyType) ?? new Map()
    const row = rows.get(dep.src) ?? { dep, items: [], proposed: false }
    if (dep.targetItem) row.items.push(dep.targetItem)
    row.proposed ||= dep.status === 'proposed'
    rows.set(dep.src, row)
    byKind.set(dep.dependencyType, rows)
  }
  const kinds = [...byKind.keys()].sort((a, b) => RELATIONSHIP_ORDER.indexOf(a) - RELATIONSHIP_ORDER.indexOf(b))
  const items = contents.filter(item => item.infraId === infra.id)
  // A near-identical name on the other side (a likely typo) is the gap most
  // often behind a bug; it leads.
  const gapsSeen = new Set<string>()
  const gaps = items.filter(item => typeof item.detail?.warning === 'string')
    .sort((a, b) => (b.detail?.similar ? 1 : 0) - (a.detail?.similar ? 1 : 0))
    // A typo shows on both sides (receipts published, receipt consumed): once.
    .filter(item => {
      const similar = typeof item.detail?.similar === 'string' ? item.detail.similar : null
      if (similar && gapsSeen.has(similar)) return false
      gapsSeen.add(item.name)
      return true
    })
  const needs = requirements.filter(req => req.infraId === infra.id && req.kind !== 'secret')
  const detected = readDetectedBy(infra.detectedBy)
  const implementations = infra.implementations ?? []
  const files = useGraphStore(state => state.files)
  const openSource = useSourcePreviewStore(state => state.open)
  const evidence = (reference: string) => {
    const match = reference.match(/^(.*):(\d+)$/)
    const file = files.find(file => file.relPath === (match?.[1] ?? reference))
    if (!file || !workspaceId) return <code>{reference}</code>
    return (
      <button type="button" className="ambio-inspector-link" onClick={() => openSource({
        fileId: file.id, workspaceId, name: file.relPath, lineStart: Number(match?.[2] ?? 1), wholeFile: !match,
      })}>{reference}</button>
    )
  }


  const saveSubtitle = async (subtitle: string) => {
    setError(null)
    const response = await fetch(`${archdApi()}/api/infra/${encodeURIComponent(infra.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, subtitle }),
    })
    if (!response.ok) { setError(`Could not save: ${await response.text()}`); return }
    useGraphStore.setState(state => ({
      infraNodes: state.infraNodes.map(node => node.id === infra.id ? { ...node, subtitle: subtitle.trim() } : node),
    }))
  }

  const decide = async (status: 'confirmed' | 'dismissed') => {
    setError(null)
    const response = await fetch(`${archdApi()}/api/infra/${encodeURIComponent(infra.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, status }),
    })
    if (!response.ok) setError(`Could not save: ${await response.text()}`)
  }

  return (
    <>
      <InspectorIdentity
        kicker={ROLE_LABEL[infra.category] ?? 'Infrastructure'}
        name={infra.name}
        detail={infra.subtitle || (service?.name !== infra.name ? service?.name : undefined)}
      />
      <div className="ambio-infra-inspector">
        {infra.status === 'proposed' && (
          <div className="ambio-infra-inspector__proposal">
            <span>Detected in project</span>
            <div className="ambio-inspector-decide">
              <button type="button" className="ambio-inspector-decide__confirm" onClick={() => void decide('confirmed')}>Confirm</button>
              <button type="button" className="ambio-inspector-decide__dismiss" onClick={() => void decide('dismissed')}>Dismiss</button>
            </div>
          </div>
        )}

        {error && <p className="ambio-inspector-error" role="alert">{error}</p>}

        {gaps.length > 0 && (
          <Section title="Looks wrong">
            <ul className="ambio-inspector-list ambio-inspector-list--gaps">
              {gaps.map(item => {
                const who = [item.detail?.publishers, item.detail?.consumers]
                  .flatMap(value => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])
                const fileId = who.length > 0 ? useGraphStore.getState().files.find(file => file.relPath === who[0])?.id : undefined
                return (
                  <li key={item.id} title={item.evidence ?? undefined}>
                    <span><code>{item.name}</code> is {String(item.detail!.warning)}.</span>
                    {fileId && (
                      <button type="button" className="ambio-inspector-link" onClick={() => onOpen(fileId)}>{who[0]}</button>
                    )}
                  </li>
                )
              })}
            </ul>
          </Section>
        )}

        <InfraProfile infra={infra} workspaceId={workspaceId} items={items} dependencies={touching}
          nameOf={nameOf} onOpen={onOpen} evidence={evidence}>
          {kinds.length > 0 && (
            <details>
              <DisclosureSummary>Code relationships</DisclosureSummary>
              <div className="ambio-infra-more__body">
              {kinds.map(kind => {
                const rows = [...(byKind.get(kind)?.values() ?? [])]
                return (
                  <div key={kind}>
                    <h4>{`${RELATIONSHIP_LABEL[kind] ?? kind} (${rows.length})`}</h4>
                    <ul className="ambio-inspector-list">
                      {rows.map(({ dep, items: touched, proposed }) => (
                        <li key={dep.id}>
                          <button type="button" className="ambio-inspector-link" onClick={() => onOpen(dep.src)}>{nameOf(dep.src)}</button>
                          {touched.length > 0 && <code>{touched.sort().join(', ')}</code>}
                          {proposed && <span className="ambio-inspector-list__proposed">proposed</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )
              })}
              </div>
            </details>
          )}

          {(implementations.length > 0 || needs.length > 0) && (
            <details>
              <DisclosureSummary>Setup and requirements</DisclosureSummary>
              <div className="ambio-infra-more__body">
              {implementations.length > 0 && (
                <div>
                  <h4>How it runs</h4>
                  <ul className="ambio-inspector-list">
                    {implementations.map((impl, index) => {
                      const fileId = impl.kind === 'in-process' || impl.kind === 'vendor'
                        ? files.find(file => file.relPath === impl.ref)?.id
                        : undefined
                      return (
                        <li key={`${impl.kind}-${impl.ref}-${index}`}>
                          <span className="ambio-inspector-list__kind">{impl.environment}, {IMPLEMENTATION_LABEL[impl.kind] ?? impl.kind}</span>
                          {fileId
                            ? <button type="button" className="ambio-inspector-link" onClick={() => onOpen(fileId)}>{impl.ref}</button>
                            : <code>{impl.ref.startsWith('compose:') ? `${impl.ref.slice(8)} (docker compose)` : impl.ref}</code>}
                        </li>
                      )
                    })}
                  </ul>
                </div>
              )}

              {needs.length > 0 && (
                <div>
                  <h4>Needs to run</h4>
                  <ul className="ambio-inspector-list">
                    {needs.map(req => (
                      <li key={req.id} title={req.evidence ?? undefined}>
                        <code>{req.name}</code>
                        <span className={req.present ? 'ambio-inspector-list__ok' : 'ambio-inspector-list__missing'}>
                          {req.present ? 'set in .env' : 'not set locally'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              </div>
            </details>
          )}

          {(detected.evidence?.length ?? 0) > 0 && (
            <details>
              <DisclosureSummary>Detection evidence</DisclosureSummary>
              <div className="ambio-infra-more__body">
                <ul className="ambio-inspector-list ambio-inspector-list--quiet">
                  {detected.evidence!.map((entry, index) => (
                    <li key={`${entry.ref}-${index}`}>
                      <span className="ambio-inspector-list__kind">{entry.signal}</span>
                      {evidence(entry.ref)}
                      {entry.detail && <span>{entry.detail}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            </details>
          )}
          <details>
            <DisclosureSummary>Resource settings</DisclosureSummary>
            <div className="ambio-infra-more__body">
              {infra.subtype && <dl className="ambio-infra-facts">
                <div><dt>Subtype</dt><dd>{infra.subtype}</dd></div>
              </dl>}
              <InspectorText label="Subtitle" value={infra.subtitle ?? ''} onCommit={subtitle => void saveSubtitle(subtitle)} />
            </div>
          </details>
        </InfraProfile>
      </div>
    </>
  )
}
