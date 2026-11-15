import type { DbDependency, InfraContent } from '../../shared/types'
import { infraContentTitle, infraItemDetails } from '../../shared/infraProperties'
import { ITEM_ROLE, RELATIONSHIP_LABEL, RELATIONSHIP_ORDER } from '../canvas/infraRoles'
import { DisclosureSummary } from './ui/Chevron'

interface Props {
  items: InfraContent[]
  service: string
  dependencies: DbDependency[]
  nameOf: (id: string) => string
  onOpen: (id: string) => void
  evidence: (ref: string) => React.ReactNode
}

const priority = new Map(['function', 'hosts', 'table', 'collection', 'bucket', 'user_pool', 'model', 'route']
  .map((kind, index) => [kind, index]))

type ItemDetail = ReturnType<typeof infraItemDetails>[number]

function itemPreview(facts: ItemDetail[]): React.ReactNode {
  const main = facts.find(({ label }) => label !== 'Resource' && label !== 'Name in code')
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

export function InfraContents({ items, service, dependencies, nameOf, onOpen, evidence }: Props) {
  const kinds = [...new Set(items.map(item => item.kind))]
    .sort((a, b) => (priority.get(a) ?? priority.size) - (priority.get(b) ?? priority.size) || a.localeCompare(b))
  const itemLinks = new Map<string, DbDependency[]>()
  for (const dep of dependencies) {
    if (!dep.targetItem) continue
    const links = itemLinks.get(dep.targetItem) ?? []
    links.push(dep)
    itemLinks.set(dep.targetItem, links)
  }

  return kinds.map(kind => {
    const group = items.filter(item => item.kind === kind)
    return (
      <section key={kind}>
        <header className="ambio-infra-inspector__section-heading">
          <h3>{infraContentTitle(kind)}</h3>
          <span className="ambio-infra-inspector__count">{group.length}</span>
        </header>
        <ul className="ambio-infra-inspector__rows">
          {group.map(item => {
            const facts = infraItemDetails(service, item)
            const links = itemLinks.get(item.name) ?? []
            const linkKinds = [...new Set(links.map(dep => dep.dependencyType))]
              .sort((a, b) => RELATIONSHIP_ORDER.indexOf(a) - RELATIONSHIP_ORDER.indexOf(b))
            const counts = linkKinds.map(kind => {
              const count = new Set(links.filter(dep => dep.dependencyType === kind).map(dep => dep.src)).size
              const label = ITEM_ROLE[kind]?.[count === 1 ? 0 : 1] ?? RELATIONSHIP_LABEL[kind] ?? kind
              return `${count} ${label.toLowerCase()}`
            }).join(', ')
            const summary = (
              <span className="ambio-infra-item__summary">
                <span className="ambio-infra-item__identity">
                  <code>{item.name}</code>
                  {counts && <span className="ambio-infra-item__usage">{counts}</span>}
                </span>
                {itemPreview(facts)}
              </span>
            )

            return (
              <li key={item.id}>
                {facts.length || links.length || item.evidence ? (
                  <details className="ambio-infra-item">
                    <DisclosureSummary>{summary}</DisclosureSummary>
                    <div className="ambio-infra-item__details">
                      {facts.length > 0 && (
                        <dl className="ambio-infra-item__facts">
                          {facts.map(({ label, values }) => (
                            <div key={label}>
                              <dt>{label}</dt>
                              <dd>{values.length === 1 ? values[0] : (
                                <ul className="ambio-infra-item__values">
                                  {[...new Set(values)].map(value => <li key={value}><code>{value}</code></li>)}
                                </ul>
                              )}</dd>
                            </div>
                          ))}
                        </dl>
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
      </section>
    )
  })
}
