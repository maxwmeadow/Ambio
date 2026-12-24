import { lazy, Suspense, useMemo } from 'react'
import { noteGroups } from './whatsNewNotes'

const MarkdownView = lazy(() => import('../components/MarkdownView').then(module => ({ default: module.MarkdownView })))

/** A release's notes: each group's name beside its entries, a title and one line each. */
export function WhatsNew({ notes }: { notes: string }) {
  const groups = useMemo(() => noteGroups(notes), [notes])
  if (!groups) return <div className="ambio-whats-new"><Suspense fallback={null}><MarkdownView source={notes} /></Suspense></div>
  return (
    <div className="ambio-whats-new">
      {groups.map((group, index) => (
        <section key={index} className="ambio-whats-new__group">
          {group.heading && <h3>{group.heading}</h3>}
          <ul>
            {group.entries.map((entry, at) => (
              <li key={at}>
                {entry.title && <strong>{entry.title}</strong>}
                {entry.detail && <Suspense fallback={<p>{entry.detail}</p>}><MarkdownView source={entry.detail} /></Suspense>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
