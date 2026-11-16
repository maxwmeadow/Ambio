import { useState, type FormEvent, type ReactNode } from 'react'
import type { DbDependency, InfraContent } from '../../shared/types'
import { infraContentTitle, infraItemDetails } from '../../shared/infraProperties'
import {
  infraAttributeAuthor, infraAttributeValues, infraFieldDraft, infraFieldValue,
  type InfraProfileSection, type InfraRecordField,
} from '../../shared/infraRecord'
import { ITEM_ROLE, RELATIONSHIP_LABEL, RELATIONSHIP_ORDER } from '../canvas/infraRoles'
import { InfraFieldInput } from './InfraFieldInput'
import { DisclosureSummary } from './ui/Chevron'

interface Props {
  items: InfraContent[]
  /** What a resource of this type holds. Empty until the profile has loaded. */
  sections: InfraProfileSection[]
  service: string
  dependencies: DbDependency[]
  nameOf: (id: string) => string
  onOpen: (id: string) => void
  evidence: (ref: string) => ReactNode
  /** Writes the attributes that changed; null clears one. Resolves to an error message, or null. */
  onSave: (kind: string, name: string, detail: Record<string, unknown>) => Promise<string | null>
  onRemove: (item: InfraContent) => Promise<string | null>
}

const priority = new Map(['function', 'hosts', 'table', 'collection', 'bucket', 'user_pool', 'model', 'route']
  .map((kind, index) => [kind, index]))

interface Fact { label: string; values: string[]; by?: string }

/** What is being added (id null) or edited, and the text of each attribute. */
interface Draft { kind: string; id: string | null; name: string; values: Record<string, string> }

function itemPreview(facts: Fact[]): ReactNode {
  const main = facts.find(({ label }) => label !== 'Resource' && label !== 'Name in code' && label !== 'Notes')
  if (!main) return null
  const declaredKeys = facts.filter(({ label }) => label === 'Partition key' || label === 'Sort key')
  const values = declaredKeys.length ? declaredKeys.flatMap(({ values }) => values) : main.values
  const label = declaredKeys.length === 2 ? 'Primary key'
    : main.label === 'Key fields used in code' ? 'Keys in code'
    : main.label

  return (
    <span className="ambio-infra-item__preview">
      <span>{label}</span>
      <code>{values.slice(0, 3).join(', ')}{values.length > 3 ? ` +${values.length - 3}` : ''}</code>
    </span>
  )
}

function itemFacts(service: string, item: InfraContent, fields: InfraRecordField[]): Fact[] {
  const recorded = fields.flatMap(field => {
    const values = infraAttributeValues(item.detail?.[field.key])
    return values.length ? [{ label: field.label, values, by: infraAttributeAuthor(item.detail, field.key) }] : []
  })
  return [...recorded, ...infraItemDetails(service, item, new Set(fields.map(field => field.key)))]
}

export function InfraContents({ items, sections, service, dependencies, nameOf, onOpen, evidence, onSave, onRemove }: Props) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const profiled = new Set(sections.map(section => section.kind))
  const detectedOnly = [...new Set(items.map(item => item.kind))].filter(kind => !profiled.has(kind))
    .sort((a, b) => (priority.get(a) ?? priority.size) - (priority.get(b) ?? priority.size) || a.localeCompare(b))
  const groups: InfraProfileSection[] = [
    ...sections,
    ...detectedOnly.map(kind => ({ kind, title: infraContentTitle(kind), item: '', fields: [] })),
  ]
  const itemLinks = new Map<string, DbDependency[]>()
  for (const dep of dependencies) {
    if (!dep.targetItem) continue
    const links = itemLinks.get(dep.targetItem) ?? []
    links.push(dep)
    itemLinks.set(dep.targetItem, links)
  }

  const begin = (next: Draft) => { setError(''); setDraft(next) }
  const edit = (item: InfraContent, fields: InfraRecordField[]) => begin({
    kind: item.kind, id: item.id, name: item.name,
    values: Object.fromEntries(fields.map(field => [field.key, infraFieldDraft(item.detail?.[field.key])])),
  })

  const finish = async (work: Promise<string | null>) => {
    setBusy(true)
    const failure = await work
    setBusy(false)
    if (failure) setError(failure)
    else setDraft(null)
  }

  const save = (event: FormEvent, fields: InfraRecordField[]) => {
    event.preventDefault()
    if (!draft || busy) return
    const name = draft.name.trim()
    const existing = items.find(item => item.kind === draft.kind && item.name === name)
    if (!draft.id && existing) { setError(`${name} is already listed.`); return }
    // Only what changed is sent, so an attribute detection found stays its own.
    const detail: Record<string, unknown> = {}
    for (const field of fields) {
      const text = draft.values[field.key] ?? ''
      if (text.trim() !== infraFieldDraft(existing?.detail?.[field.key])) detail[field.key] = infraFieldValue(field, text)
    }
    void finish(onSave(draft.kind, name, detail))
  }

  const form = (section: InfraProfileSection, item?: InfraContent) => draft && (
    <form className="ambio-infra-form" onSubmit={event => save(event, section.fields)}
      aria-label={item ? `Edit ${item.name}` : `Add ${section.item}`}>
      {!item && (
        <label className="ambio-inspector-field">
          <span className="ambio-inspector-field__label">Name</span>
          <input className="ambio-inspector-input" required autoFocus value={draft.name} maxLength={200}
            onChange={event => setDraft({ ...draft, name: event.target.value })} />
        </label>
      )}
      {section.fields.map(field => (
        <label key={field.key} className="ambio-inspector-field">
          <span className="ambio-inspector-field__label">{field.label}</span>
          <InfraFieldInput field={field} value={draft.values[field.key] ?? ''}
            onChange={value => setDraft({ ...draft, values: { ...draft.values, [field.key]: value } })} />
        </label>
      ))}
      {error && <p className="ambio-inspector-error" role="alert">{error}</p>}
      <div className="ambio-inspector-decide">
        <button className="ambio-inspector-decide__confirm" disabled={busy}>Save</button>
        <button className="ambio-inspector-decide__dismiss" disabled={busy} type="button" onClick={() => setDraft(null)}>Cancel</button>
        {/* Detection would only list a found item again; one a person or agent added can go. */}
        {item && item.source !== 'parser' && (
          <button type="button" className="ambio-inspector-link" disabled={busy} onClick={() => void finish(onRemove(item))}>Remove</button>
        )}
      </div>
    </form>
  )

  return groups.map(section => {
    const group = items.filter(item => item.kind === section.kind)
    const adding = draft?.kind === section.kind && draft.id === null
    return (
      <section key={section.kind} className="ambio-inspector-section" aria-label={section.title}>
        <header className="ambio-infra-bar">
          <h3>{section.title}</h3>
          {group.length > 0 && <span className="ambio-infra-bar__count">{group.length}</span>}
          {section.fields.length > 0 && !adding && (
            <button type="button" className="ambio-infra-bar__add" aria-label={`Add ${section.item}`}
              onClick={() => begin({ kind: section.kind, id: null, name: '', values: {} })}>+ Add</button>
          )}
        </header>
        <div className="ambio-infra-section__body">
        {group.length === 0 && !adding && <p className="ambio-infra-empty">None recorded yet.</p>}
        {group.length > 0 && (
          <ul className="ambio-infra-items">
            {group.map(item => {
              const facts = itemFacts(service, item, section.fields)
              const links = itemLinks.get(item.name) ?? []
              const linkKinds = [...new Set(links.map(dep => dep.dependencyType))]
                .sort((a, b) => RELATIONSHIP_ORDER.indexOf(a) - RELATIONSHIP_ORDER.indexOf(b))
              const counts = linkKinds.map(kind => {
                const count = new Set(links.filter(dep => dep.dependencyType === kind).map(dep => dep.src)).size
                const label = ITEM_ROLE[kind]?.[count === 1 ? 0 : 1] ?? RELATIONSHIP_LABEL[kind] ?? kind
                return `${count} ${label.toLowerCase()}`
              }).join(', ')
              const editing = draft?.id === item.id
              const summary = (
                <span className="ambio-infra-item__summary">
                  <span className="ambio-infra-item__identity">
                    <code>{item.name}</code>
                    {counts && <span className="ambio-infra-item__usage">{counts}</span>}
                  </span>
                  {itemPreview(facts)}
                </span>
              )
              const expandable = facts.length > 0 || links.length > 0 || !!item.evidence || section.fields.length > 0

              return (
                <li key={item.id}>
                  {expandable ? (
                    <details className="ambio-infra-item" open={editing || undefined}>
                      <DisclosureSummary>{summary}</DisclosureSummary>
                      <div className="ambio-infra-item__details">
                        {editing ? form(section, item) : (
                          <>
                            {facts.length > 0 && (
                              <dl className="ambio-infra-facts">
                                {facts.map(({ label, values, by }) => (
                                  <div key={label}>
                                    <dt>{label}</dt>
                                    <dd>
                                      {values.length === 1 ? values[0] : (
                                        <ul>{[...new Set(values)].map(value => <li key={value}>{value}</li>)}</ul>
                                      )}
                                      {by && <span className="ambio-infra-facts__by">{by === 'you' ? 'by you' : `by ${by}`}</span>}
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            )}
                            {section.fields.length > 0 && (
                              <button type="button" className="ambio-inspector-link"
                                aria-label={`Edit ${item.name}`} onClick={() => edit(item, section.fields)}>
                                {facts.length > 0 ? 'Edit' : 'Add details'}
                              </button>
                            )}
                          </>
                        )}
                        {item.evidence && (
                          <div className="ambio-infra-item__source">
                            <span>Source</span>
                            {evidence(item.evidence)}
                          </div>
                        )}
                        {links.length > 0 && (
                          <div className="ambio-infra-item__links">
                            {linkKinds.map(kind => (
                              <section key={kind}>
                                <h4>{RELATIONSHIP_LABEL[kind] ?? kind}</h4>
                                <ul className="ambio-inspector-list">
                                  {links.filter(dep => dep.dependencyType === kind).map(dep => (
                                    <li key={dep.id}>
                                      {dep.evidence ? evidence(dep.evidence) : (
                                        <button type="button" className="ambio-inspector-link" onClick={() => onOpen(dep.src)}>{nameOf(dep.src)}</button>
                                      )}
                                      {dep.status === 'proposed' && <span className="ambio-inspector-list__proposed">proposed</span>}
                                    </li>
                                  ))}
                                </ul>
                              </section>
                            ))}
                          </div>
                        )}
                      </div>
                    </details>
                  ) : <div className="ambio-infra-item__static">{summary}</div>}
                </li>
              )
            })}
          </ul>
        )}
        {adding && form(section)}
        </div>
      </section>
    )
  })
}
