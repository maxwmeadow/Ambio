import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { infraRecordValueText, type InfraRecord, type InfraRecordEntry, type InfraRecordField } from '../../shared/infraRecord'
import type { DbInfraNode } from '../../shared/types'
import { archdApi } from '../archdEndpoint'
import { useGraphStore } from '../store/graphStore'
import { DisclosureSummary } from './ui/Chevron'

interface Props {
  infra: DbInfraNode
  workspaceId: string
  evidence: (ref: string) => ReactNode
}

interface Draft {
  field: string
  environment: string
  revision: number
  value: string
  state: 'planned' | 'confirmed'
  evidence: string
}

const emptyDraft: Draft = { field: '', environment: '', revision: 0, value: '', state: 'planned', evidence: '' }

function draftValue(field: InfraRecordField, value: string) {
  switch (field.type) {
    case 'list':
    case 'env': return value.split('\n').map(line => line.trim()).filter(Boolean)
    case 'integer': return Number(value)
    case 'boolean': return value === 'Yes'
    default: return value.trim()
  }
}

function InfraRecordInput({ field, value, onChange }: {
  field: InfraRecordField
  value: string
  onChange: (value: string) => void
}) {
  switch (field.type) {
    case 'boolean':
      return <select required value={value} onChange={event => onChange(event.target.value)}>
        <option value="">Choose</option><option>Yes</option><option>No</option>
      </select>
    case 'integer':
      return <input type="number" required min={1} step={1} value={value} onChange={event => onChange(event.target.value)} />
    default:
      return <textarea required rows={3} value={value} onChange={event => onChange(event.target.value)}
        placeholder={field.type === 'env' ? 'One variable name per line' : field.type === 'list' ? 'One entry per line' : undefined} />
  }
}

export function InfraRecordPanel({ infra, workspaceId, evidence }: Props) {
  const version = useGraphStore(state => state.infraRecordVersion)
  const [reload, setReload] = useState(0)
  const [record, setRecord] = useState<InfraRecord | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [history, setHistory] = useState<InfraRecordEntry[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showHistory, setShowHistory] = useState(false)

  const url = `${archdApi()}/api/infra/${encodeURIComponent(infra.id)}/record?workspace=${encodeURIComponent(workspaceId)}`
  useEffect(() => {
    if (!workspaceId) return
    const abort = new AbortController()
    const load = async () => {
      try {
        const read = async (target: string) => {
          const response = await fetch(target, { signal: abort.signal })
          if (!response.ok) throw new Error('Infrastructure record could not be loaded.')
          return await response.json() as InfraRecord
        }
        const [current, revisions] = await Promise.all([
          read(url),
          showHistory ? read(url + '&history=1') : null,
        ])
        if (abort.signal.aborted) return
        if (Array.isArray(current.fields) && Array.isArray(current.entries)) setRecord(current)
        if (revisions && Array.isArray(revisions.entries)) setHistory(revisions.entries)
      } catch (failure) {
        if (!abort.signal.aborted) setError(String(failure))
      }
    }
    void load()
    return () => abort.abort()
  }, [url, workspaceId, version, reload, showHistory, infra.service, infra.subtype])

  if (!record && !error) return null
  const current = record?.entries.filter(entry => entry.state !== 'removed') ?? []
  const fields = record?.fields ?? []
  const field = fields.find(field => field.key === draft?.field)
  const labelOf = (key: string) => fields.find(field => field.key === key)?.label ?? key

  const edit = (entry: InfraRecordEntry) => {
    setError('')
    setDraft({
      field: entry.field, environment: entry.environment, revision: entry.revision,
      value: infraRecordValueText(entry.value), state: entry.state === 'confirmed' ? 'confirmed' : 'planned',
      evidence: entry.evidence ?? '',
    })
  }

  const save = async (remove = false) => {
    if (!draft || busy || (!field && !remove)) return
    setError('')
    setBusy(true)
    const environment = draft.environment.trim()
    const previous = record?.entries.find(entry => entry.field === draft.field && entry.environment === environment)
    if (!draft.revision && previous && previous.state !== 'removed') {
      setError('This field already has a value for that environment. Edit the existing entry.')
      setBusy(false)
      return
    }
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [{
          ...draft, environment, revision: draft.revision || previous?.revision || 0,
          value: remove || !field ? null : draftValue(field, draft.value),
          state: remove ? 'removed' : draft.state,
        }] }),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null
        if (response.status === 409) setReload(count => count + 1)
        throw new Error(body?.error ?? 'Could not save the infrastructure record.')
      }
      setDraft(null)
      setReload(count => count + 1)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void save()
  }

  return (
    <section className="ambio-infra-record" aria-label="Infrastructure record">
      <div className="ambio-infra-inspector__section-heading">
        <h3>Record</h3>
        {record && !draft && <button type="button" className="ambio-infra-record__add" onClick={() => {
          setError('')
          setDraft(emptyDraft)
        }}><span aria-hidden="true">+</span> Add property</button>}
      </div>
      {error && <p className="ambio-inspector-error" role="alert">{error}</p>}
      {current.length > 0 && (
        <ul className="ambio-infra-inspector__rows ambio-infra-record__entries">
          {current.map(entry => (
            <li key={JSON.stringify([entry.environment, entry.field])}>
              <div className="ambio-infra-record__header">
                <strong>{labelOf(entry.field)}</strong>
                <button type="button" className="ambio-inspector-link" onClick={() => edit(entry)}
                  aria-label={`Edit ${labelOf(entry.field)} for ${entry.environment || 'all environments'}`}>Edit</button>
              </div>
              <div className="ambio-infra-record__value">{infraRecordValueText(entry.value)}</div>
              <div className="ambio-infra-record__byline">
                {entry.environment || 'All environments'}, {entry.state} by {entry.source === 'user' ? 'you' : entry.author}
              </div>
              {entry.evidence && <div>{evidence(entry.evidence)}</div>}
            </li>
          ))}
        </ul>
      )}
      {draft && (
        <form className="ambio-infra-record__form" onSubmit={submit}>
          <label>Property
            <select required value={draft.field} disabled={draft.revision > 0} onChange={event => {
              setDraft({ ...draft, field: event.target.value, value: '' })
            }}>
              <option value="">Choose a property</option>
              {['Project', 'Type', 'Provider', 'Service'].map(group => (
                fields.some(field => field.group === group) && <optgroup key={group} label={group}>
                  {fields.filter(field => field.group === group).map(field => <option key={field.key} value={field.key}>{field.label}</option>)}
                </optgroup>
              ))}
              {draft.field && !field && <option value={draft.field}>{labelOf(draft.field)}</option>}
            </select>
          </label>
          <label>Environment
            <input value={draft.environment} placeholder="All environments" maxLength={100} disabled={draft.revision > 0}
              onChange={event => setDraft({ ...draft, environment: event.target.value })} />
          </label>
          {field && <label>{field.label}
            <InfraRecordInput field={field} value={draft.value} onChange={value => setDraft({ ...draft, value })} />
          </label>}
          <label>Status
            <select value={draft.state} onChange={event => setDraft({ ...draft, state: event.target.value === 'confirmed' ? 'confirmed' : 'planned' })}>
              <option value="planned">Planned</option><option value="confirmed">Confirmed</option>
            </select>
          </label>
          <label>Evidence
            <input value={draft.evidence} placeholder="Optional file or reference" maxLength={1_000}
              onChange={event => setDraft({ ...draft, evidence: event.target.value })} />
          </label>
          <div className="ambio-inspector-decide">
            <button className="ambio-inspector-decide__confirm" disabled={!field || busy}>Save</button>
            <button className="ambio-inspector-decide__dismiss" disabled={busy} type="button" onClick={() => setDraft(null)}>Cancel</button>
            {draft.revision > 0 && <button type="button" className="ambio-inspector-link" disabled={busy} onClick={() => void save(true)}>Remove</button>}
          </div>
        </form>
      )}
      {(record?.entries.length ?? 0) > 0 && (
        <details className="ambio-inspector-disclosure" onToggle={event => setShowHistory(event.currentTarget.open)}>
          <DisclosureSummary>Record history</DisclosureSummary>
          {showHistory && <ul className="ambio-inspector-list">
            {history?.map(entry => (
              <li key={JSON.stringify([entry.environment, entry.field, entry.revision])}>
                <strong>{labelOf(entry.field)}</strong>
                <span>{entry.environment || 'All environments'}, {entry.state} by {entry.source === 'user' ? 'you' : entry.author}</span>
                <span className="ambio-infra-record__value">{infraRecordValueText(entry.value)}</span>
                {entry.evidence && evidence(entry.evidence)}
                <time dateTime={new Date(entry.updatedAt).toISOString()}>{new Date(entry.updatedAt).toLocaleString()}</time>
              </li>
            ))}
          </ul>}
        </details>
      )}
    </section>
  )
}
