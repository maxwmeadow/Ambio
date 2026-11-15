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

  return kinds.map(kind => (
    <section key={kind} className="ambio-inspector-section">
      <h3>{kind === 'table' && service === 'aws/dynamodb' ? 'DynamoDB tables' : infraContentTitle(kind)}</h3>
      <ul className="ambio-inspector-list ambio-infra-contents">
        {items.filter(item => item.kind === kind).map(item => {
          const detail = infraItemDetails(service, item)
          const links = itemLinks.get(item.name) ?? []
          const linkKinds = [...new Set(links.map(dep => dep.dependencyType))]
            .sort((a, b) => RELATIONSHIP_ORDER.indexOf(a) - RELATIONSHIP_ORDER.indexOf(b))
          const counts = linkKinds.map(kind => {
            const count = new Set(links.filter(dep => dep.dependencyType === kind).map(dep => dep.src)).size
            const label = ITEM_ROLE[kind]?.[count === 1 ? 0 : 1] ?? RELATIONSHIP_LABEL[kind] ?? kind
            return `${count} ${label.toLowerCase()}`
          }).join(', ')
          const title = <><code>{item.name}</code>{counts && <span className="ambio-inspector-list__kind">{counts}</span>}</>
          const facts = detail.filter(({ values }) => values.length === 1)
          const lists = detail.filter(({ values }) => values.length > 1)
          return (
            <li key={item.id}>
              <div className="ambio-infra-contents__name">{title}</div>
              {facts.length > 0 && (
                <dl className="ambio-infra-contents__facts">
                  {facts.map(({ label, values }) => (
                    <div key={label}><dt>{label}</dt><dd>{values[0]}</dd></div>
                  ))}
                </dl>
              )}
              {lists.map(({ label, values }) => (
                <details key={label} className="ambio-infra-contents__disclosure">
                  <DisclosureSummary>{label} ({values.length})</DisclosureSummary>
                  <ul className="ambio-infra-contents__values">
                    {[...new Set(values)].map(value => <li key={value}><code>{value}</code></li>)}
                  </ul>
                </details>
              ))}
              {item.evidence && <div className="ambio-infra-contents__evidence">{evidence(item.evidence)}</div>}
              {links.length > 0 && (
                <details className="ambio-infra-contents__disclosure">
                  <DisclosureSummary>Related source</DisclosureSummary>
                  <ul className="ambio-infra-contents__values">
                    {links.map(dep => (
                      <li key={dep.id}>
                        <span>{RELATIONSHIP_LABEL[dep.dependencyType] ?? dep.dependencyType}</span>
                        {dep.evidence ? evidence(dep.evidence) : (
                          <button type="button" className="ambio-inspector-link" onClick={() => onOpen(dep.src)}>{nameOf(dep.src)}</button>
                        )}
                        {dep.status === 'proposed' && <span className="ambio-inspector-list__proposed">proposed</span>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  ))
}
