import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import {
  infraFieldDraft, infraFieldValue, infraRecordValueText,
  type InfraRecord, type InfraRecordEntry, type InfraRecordField,
} from '../../shared/infraRecord'
import type { DbDependency, DbInfraNode, InfraContent } from '../../shared/types'
import { archdApi } from '../archdEndpoint'
import { useGraphStore } from '../store/graphStore'
import { InfraContents } from './InfraContents'
import { InfraFieldInput } from './InfraFieldInput'
import { Select } from './ui/Select'
import { DisclosureSummary } from './ui/Chevron'

interface Props {
  infra: DbInfraNode
  workspaceId: string
  items: InfraContent[]
  dependencies: DbDependency[]
  nameOf: (id: string) => string
  onOpen: (id: string) => void
  evidence: (ref: string) => ReactNode
  /** Supporting disclosures, listed under More after the settings history. */
  children?: ReactNode
}

interface Draft {
  field: string
  environment: string
  revision: number
  value: string
  state: 'planned' | 'confirmed'
}

/** The order settings are read in: the type's, the provider's, then what every resource has. */
const GROUPS: Array<{ group: string; title: string }> = [
  { group: 'Settings', title: 'Settings' },
  { group: 'Provider', title: 'Provider' },
  { group: 'About', title: 'About' },
]

async function failure(response: Response, fallback: string): Promise<string | null> {
  if (response.ok) return null
  const body = await response.json().catch(() => null) as { error?: string } | null
  return body?.error ?? fallback
}

/**
 * A resource's profile: what its type holds (the tables of a database, the
 * variables of a host), then its settings. A person and an agent fill the
 * same profile, and detection adds what it finds in the code.
 */
export function InfraProfile({ infra, workspaceId, items, dependencies, nameOf, onOpen, evidence, children }: Props) {
  const version = useGraphStore(state => state.infraRecordVersion)
  const [reload, setReload] = useState(0)
  const [record, setRecord] = useState<InfraRecord | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [history, setHistory] = useState<InfraRecordEntry[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showHistory, setShowHistory] = useState(false)

  const base = `${archdApi()}/api/infra`
  const url = `${base}/${encodeURIComponent(infra.id)}/record?workspace=${encodeURIComponent(workspaceId)}`
  useEffect(() => {
    if (!workspaceId) return
    const abort = new AbortController()
    const load = async () => {
      try {
        const read = async (target: string) => {
          const response = await fetch(target, { signal: abort.signal })
          if (!response.ok) throw new Error('The profile could not be loaded.')
          return await response.json() as InfraRecord
        }
        const [current, revisions] = await Promise.all([read(url), showHistory ? read(url + '&history=1') : null])
        if (abort.signal.aborted) return
        if (Array.isArray(current.fields) && Array.isArray(current.entries)) {
          setRecord({ ...current, sections: Array.isArray(current.sections) ? current.sections : [] })
        }
        if (revisions && Array.isArray(revisions.entries)) setHistory(revisions.entries)
      } catch {
        // Detected items still show without the profile; only saving needs it.
      }
    }
    void load()
    return () => abort.abort()
  }, [url, workspaceId, version, reload, showHistory, infra.service, infra.subtype])

  const saveItem = async (kind: string, name: string, detail: Record<string, unknown>) => {
    const response = await fetch(`${base}/${encodeURIComponent(infra.id)}/contents`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, source: 'user', items: [{ kind, name, detail }] }),
    }).catch(() => null)
    return response ? failure(response, 'Could not save.') : 'Could not save.'
  }
  const removeItem = async (item: InfraContent) => {
    const response = await fetch(`${base}/contents/${encodeURIComponent(item.id)}?workspace=${encodeURIComponent(workspaceId)}`,
      { method: 'DELETE' }).catch(() => null)
    return response ? failure(response, 'Could not remove.') : 'Could not remove.'
  }

  const fields = record?.fields ?? []
  const current = record?.entries.filter(entry => entry.state !== 'removed') ?? []
  const field = fields.find(field => field.key === draft?.field)
  const labelOf = (key: string) => fields.find(field => field.key === key)?.label ?? key
  const byline = (entry: InfraRecordEntry) =>
    `${entry.environment ? `${entry.environment}, ` : ''}${entry.state} by ${entry.source === 'user' ? 'you' : entry.author}`

  const start = (next: Draft) => { setError(''); setDraft(next) }
  const edit = (entry: InfraRecordEntry) => start({
    field: entry.field, environment: entry.environment, revision: entry.revision,
    value: infraFieldDraft(entry.value), state: entry.state === 'confirmed' ? 'confirmed' : 'planned',
  })

  const save = async (remove = false) => {
    if (!draft || busy || (!field && !remove)) return
    // The browser checks the text fields; the dropdown has no such check.
    if (!remove && field?.type === 'boolean' && !draft.value) { setError('Choose Yes or No.'); return }
    setError('')
    const environment = draft.environment.trim()
    const previous = record?.entries.find(entry => entry.field === draft.field && entry.environment === environment)
    if (!draft.revision && previous && previous.state !== 'removed') {
      setError('This already has a value for that environment. Edit it instead.')
      return
    }
    setBusy(true)
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{
        field: draft.field, environment, revision: draft.revision || previous?.revision || 0,
        value: remove || !field ? null : infraFieldValue(field, draft.value),
        state: remove ? 'removed' : draft.state,
      }] }),
    }).catch(() => null)
    const failed = response ? await failure(response, 'Could not save.') : 'Could not save.'
    setBusy(false)
    // Someone else changed it first: show theirs before trying again.
    if (failed && response?.status !== 409) { setError(failed); return }
    if (failed) setError(failed)
    else setDraft(null)
    setReload(count => count + 1)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void save()
  }

  return (
    <>
      <InfraContents items={items} sections={record?.sections ?? []} service={infra.service} dependencies={dependencies}
        nameOf={nameOf} onOpen={onOpen} evidence={evidence} onSave={saveItem} onRemove={removeItem} />

      {GROUPS.map(({ group, title }) => {
        const own = fields.filter(field => field.group === group)
        if (own.length === 0) return null
        const keys = new Set(own.map(field => field.key))
        const entries = current.filter(entry => keys.has(entry.field))
        const recorded = new Set(entries.map(entry => entry.field))
        const missing = own.filter(field => !recorded.has(field.key))
        const editing = draft && keys.has(draft.field)
        return (
          <section key={group} className="ambio-inspector-section" aria-label={title}>
            <header className="ambio-infra-bar"><h3>{title}</h3></header>
            <div className="ambio-infra-section__body">
            {entries.length > 0 && (
              <dl className="ambio-infra-facts">
                {entries.map(entry => (
                  <div key={JSON.stringify([entry.environment, entry.field])}>
                    <dt>{labelOf(entry.field)}</dt>
                    <dd>
                      {infraRecordValueText(entry.value)}
                      <span className="ambio-infra-facts__by">
                        <span>{byline(entry)}</span>
                        <button type="button" className="ambio-inspector-link" onClick={() => edit(entry)}
                          aria-label={`Edit ${labelOf(entry.field)}${entry.environment ? ` for ${entry.environment}` : ''}`}>Edit</button>
                      </span>
                      {entry.evidence && evidence(entry.evidence)}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            {editing && field && (
              <form className="ambio-infra-form" onSubmit={submit} aria-label={field.label}>
                <label className="ambio-inspector-field">
                  <span className="ambio-inspector-field__label">{field.label}</span>
                  <InfraFieldInput field={field} required value={draft.value} onChange={value => setDraft({ ...draft, value })} />
                </label>
                <label className="ambio-inspector-field">
                  <span className="ambio-inspector-field__label">Environment</span>
                  <input className="ambio-inspector-input" value={draft.environment} placeholder="All environments" maxLength={100} disabled={draft.revision > 0}
                    onChange={event => setDraft({ ...draft, environment: event.target.value })} />
                </label>
                <label className="ambio-inspector-field">
                  <span className="ambio-inspector-field__label">Status</span>
                  <Select<Draft['state']> label="Status" className="ambio-inspector-input" value={draft.state}
                    options={[{ value: 'planned', label: 'Planned' }, { value: 'confirmed', label: 'Confirmed' }]}
                    onChange={state => setDraft({ ...draft, state })} />
                </label>
                {error && <p className="ambio-inspector-error" role="alert">{error}</p>}
                <div className="ambio-inspector-decide">
                  <button className="ambio-inspector-decide__confirm" disabled={busy}>Save</button>
                  <button className="ambio-inspector-decide__dismiss" disabled={busy} type="button" onClick={() => setDraft(null)}>Cancel</button>
                  {draft.revision > 0 && <button type="button" className="ambio-inspector-link" disabled={busy} onClick={() => void save(true)}>Remove</button>}
                </div>
              </form>
            )}
            {missing.length > 0 && (
              // A long list of what could be recorded stays folded: the panel
              // leads with what is known.
              <details className="ambio-infra-missing" open={missing.length <= 6 || undefined}>
                <DisclosureSummary>Not recorded ({missing.length})</DisclosureSummary>
                <div>
                  {missing.map(field => (
                    <button key={field.key} type="button" aria-label={`Record ${field.label}`}
                      onClick={() => start({ field: field.key, environment: '', revision: 0, value: '', state: 'planned' })}>
                      {field.label}
                    </button>
                  ))}
                </div>
              </details>
            )}
            </div>
          </section>
        )
      })}

      <section className="ambio-inspector-section" aria-label="More">
        <header className="ambio-infra-bar"><h3>More</h3></header>
        <div className="ambio-infra-section__body">
        <div className="ambio-infra-more">
      {(record?.entries.length ?? 0) > 0 && (
        <details onToggle={event => setShowHistory(event.currentTarget.open)}>
          <DisclosureSummary>History of settings</DisclosureSummary>
          {showHistory && <div className="ambio-infra-more__body"><ul className="ambio-inspector-list">
            {history?.map(entry => (
              <li key={JSON.stringify([entry.environment, entry.field, entry.revision])}>
                <strong>{labelOf(entry.field)}</strong>
                <span>{byline(entry)}</span>
                <span>{infraRecordValueText(entry.value)}</span>
                {entry.evidence && evidence(entry.evidence)}
                <time dateTime={new Date(entry.updatedAt).toISOString()}>{new Date(entry.updatedAt).toLocaleString()}</time>
              </li>
            ))}
          </ul></div>}
        </details>
      )}
          {children}
        </div>
        </div>
      </section>
    </>
  )
}
