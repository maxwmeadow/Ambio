import type { ReactNode } from 'react'
import '../styles/settingsPages.css'

/**
 * The top of every Settings page: its name, a line about it only where the
 * name does not say enough, and the page's own action on the right. Below it, choices are ruled rows
 * (.ambio-settings__row) and things the person has, such as an account or a
 * connection, are cards (.ambio-settings__card).
 */
export function SettingsHead({ title, id, action, children }: { title: string; id?: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <header className="ambio-settings__head">
      <div>
        <h2 id={id}>{title}</h2>
        {children && <p>{children}</p>}
      </div>
      {action}
    </header>
  )
}

/** Related rows under a small heading. */
export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="ambio-settings__group" aria-label={title}>
      <h3>{title}</h3>
      {children}
    </section>
  )
}
