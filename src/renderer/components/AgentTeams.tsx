import { useEffect, useMemo, useState } from 'react'
import type { DeliveryHost, ModelOption } from '../../shared/agentDelivery'
import { chatModels, type ChatProvider } from '../../shared/agentChat'
import {
  AMBIO_CHAT_CLIENT, DEFAULT_ROLES, TEAM_LIMITS, memberWords, newTeam,
  type AgentTeam, type TeamMember, type TeamSession,
} from '../../shared/agentTeams'
import { CHAT_PROVIDERS_CHANGED } from './AgentChatPanel'
import { DisclosureSummary } from './ui/Chevron'
import { ConfirmDialog } from './ui/ConfirmDialog'
import { Select, type SelectOption } from './ui/Select'
import '../styles/agentTeams.css'

const cleanError = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error)

/** The saved teams, kept current. */
export function useTeams(active = true): AgentTeam[] {
  const [teams, setTeams] = useState<AgentTeam[]>([])
  useEffect(() => {
    if (!active || !window.ambio?.listTeams) return
    let live = true
    void window.ambio.listTeams().then(items => { if (live) setTeams(items) }, () => {})
    const unsubscribe = window.ambio.onTeamsChanged(items => { if (live) setTeams(items) })
    return () => { live = false; unsubscribe() }
  }, [active])
  return teams
}

/** The project's team conversations: leads, their tasks and who is doing each. */
export function useTeamSessions(workspaceId: string | undefined): TeamSession[] {
  const [sessions, setSessions] = useState<TeamSession[]>([])
  useEffect(() => {
    setSessions([])
    if (!workspaceId || !window.ambio?.teamSessions) return
    let live = true
    void window.ambio.teamSessions(workspaceId).then(items => { if (live) setSessions(items) }, () => {})
    const unsubscribe = window.ambio.onTeamSessionsChanged(change => { if (live && change.workspaceId === workspaceId) setSessions(change.sessions) })
    return () => { live = false; unsubscribe() }
  }, [workspaceId])
  return sessions
}

/** Who can be in a team: every client Ambio runs, and Ambio chat on each saved connection. */
export interface TeamClients {
  hosts: DeliveryHost[]
  providers: ChatProvider[]
  clientName: (client: string) => string
  connectionName: (id: string) => string
  usable: (member: TeamMember) => boolean
}

export function useTeamClients(active = true): TeamClients {
  const [hosts, setHosts] = useState<DeliveryHost[]>([])
  const [providers, setProviders] = useState<ChatProvider[]>([])
  useEffect(() => {
    if (!active || !window.ambio) return
    let live = true
    void window.ambio.listDeliveryHosts().then(items => { if (live) setHosts(items.filter(item => item.route === 'run')) }, () => {})
    const readProviders = () => { void window.ambio.chatProviders().then(items => { if (live) setProviders(items) }, () => {}) }
    readProviders()
    window.addEventListener(CHAT_PROVIDERS_CHANGED, readProviders)
    return () => { live = false; window.removeEventListener(CHAT_PROVIDERS_CHANGED, readProviders) }
  }, [active])
  return useMemo(() => ({
    hosts, providers,
    clientName: (client: string) => client === AMBIO_CHAT_CLIENT ? 'Ambio chat' : hosts.find(host => host.id === client)?.label ?? client,
    connectionName: (id: string) => providers.find(provider => provider.id === id)?.name ?? 'a removed connection',
    usable: (member: TeamMember) => member.client === AMBIO_CHAT_CLIENT
      ? providers.some(provider => provider.id === member.connection)
      : hosts.some(host => host.id === member.client && host.available),
  }), [hosts, providers])
}

/** One line naming the lead and who does each role. */
export function teamSummary(team: AgentTeam, clients: Pick<TeamClients, 'clientName' | 'connectionName'>): string {
  const words = (member: TeamMember) => memberWords(member, clients.clientName, clients.connectionName)
  const backups = (count: number) => count > 1 ? ` (+${count - 1} backup${count > 2 ? 's' : ''})` : ''
  return [`Lead: ${words(team.lead[0])}${backups(team.lead.length)}`,
    ...team.roles.map(role => `${role.name}: ${role.candidates[0] ? words(role.candidates[0]) : 'nobody'}${backups(role.candidates.length)}`)].join('. ')
}

// ─── Settings → Teams ────────────────────────────────────────────────────────

/** Settings → Teams: who leads, who it hands work to, and who steps in when one runs out. */
export function TeamSettings() {
  const teams = useTeams()
  const clients = useTeamClients()
  const [editing, setEditing] = useState<AgentTeam | null>(null)
  const firstMember = (): TeamMember | undefined => {
    const host = clients.hosts.find(item => item.available)
    if (host) return { client: host.id }
    const provider = clients.providers[0]
    return provider ? { client: AMBIO_CHAT_CLIENT, connection: provider.id } : undefined
  }
  const start = firstMember()
  const models = useAllModels(clients)
  if (editing) return <TeamEditor team={editing} clients={clients} onDone={() => setEditing(null)} />
  const words = (member: TeamMember) => memberWords({ ...member, ...(member.model ? { model: models(member).find(item => item.id === member.model)?.label ?? member.model } : {}) }, clients.clientName, clients.connectionName)
  return <section className="ambio-teams" aria-label="Teams">
    <header className="ambio-teams__intro">
      <p>A lead agent plans with you and hands work to the agents on its team.</p>
      <small>Choose a team in the message box&rsquo;s agent menu to talk to its lead. When an agent runs out of usage, its backup carries on.</small>
    </header>
    {teams.length > 0 && <ul className="ambio-teams__list" aria-label="Saved teams">
      {teams.map(team => <li key={team.id}>
        <div className="ambio-teams__card">
          <strong>{team.name}</strong>
          <dl>
            <div><dt>Lead</dt><dd>{words(team.lead[0])}{team.lead.length > 1 && <small>{backupWords(team.lead.length - 1)}</small>}</dd></div>
            {team.roles.map(role => <div key={role.id}><dt>{role.name}</dt><dd>{role.candidates[0] ? words(role.candidates[0]) : 'Nobody yet'}{role.candidates.length > 1 && <small>{backupWords(role.candidates.length - 1)}</small>}</dd></div>)}
          </dl>
        </div>
        <button type="button" className="ambio-settings__button" aria-label={`Edit ${team.name}`} onClick={() => setEditing(structuredClone(team))}>Edit</button>
      </li>)}
    </ul>}
    <div className="ambio-teams__new">
      <button type="button" className="ambio-settings__button ambio-teams__primary" disabled={!start}
        onClick={() => { if (start) setEditing(newTeam('', Date.now(), start)) }}>New team</button>
      {!start && <small>Set up an agent in Agents, or an Ambio chat connection in Connections, first.</small>}
    </div>
  </section>
}

const backupWords = (count: number) => count === 1 ? '1 backup' : `${count} backups`

const ROLE_VERBS: Record<string, string> = { executor: 'builds', reviewer: 'reviews', researcher: 'researches' }

/** "Opus plans, Gemini builds": a name from the lead and the first role, offered until the person types their own. */
function suggestedName(team: AgentTeam, who: (member: TeamMember) => string): string {
  const role = team.roles[0]
  const helper = role?.candidates[0] ? `, ${who(role.candidates[0])} ${ROLE_VERBS[role.id] ?? 'helps'}` : ''
  return `${who(team.lead[0])} plans${helper}`
}

function TeamEditor({ team: initial, clients, onDone }: { team: AgentTeam; clients: TeamClients; onDone: () => void }) {
  const [team, setTeam] = useState(initial)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const models = useAllModels(clients)
  const update = (patch: Partial<AgentTeam>) => { setTeam(current => ({ ...current, ...patch })); setError('') }
  const setRole = (index: number, candidates: TeamMember[]) => update({ roles: team.roles.map((role, at) => at === index ? { ...role, candidates } : role) })
  const who = (member: TeamMember) => {
    const model = member.model && models(member).find(item => item.id === member.model)
    return model ? model.label : member.client === AMBIO_CHAT_CLIENT ? clients.connectionName(member.connection ?? '') : clients.clientName(member.client)
  }
  const suggestion = suggestedName(team, who)
  const unused = DEFAULT_ROLES.filter(role => !team.roles.some(item => item.id === role.id))
  const save = async () => {
    setSaving(true)
    try { await window.ambio.saveTeam({ ...team, name: team.name.trim() || suggestion.slice(0, TEAM_LIMITS.name) }); onDone() }
    catch (failure) { setError(cleanError(failure)) } finally { setSaving(false) }
  }
  return <section className="ambio-teams__editor" aria-label={team.id ? `Edit ${team.name}` : 'New team'}>
    <label className="ambio-teams__name">
      <span>Team name</span>
      <input value={team.name} maxLength={TEAM_LIMITS.name} placeholder={suggestion} autoFocus={!team.id} onChange={event => update({ name: event.target.value })} />
    </label>

    <ol className="ambio-teams__lineup" aria-label="Who does what">
      <RoleRow name="Lead" purpose="Plans with you and hands out the work." members={team.lead} clients={clients} models={models}
        onChange={lead => update({ lead })} />
      {team.roles.map((role, index) => <RoleRow key={role.id} name={role.name} purpose={role.purpose} members={role.candidates} clients={clients} models={models}
        onChange={candidates => setRole(index, candidates)}
        onRemove={team.roles.length > 1 ? () => update({ roles: team.roles.filter((_, at) => at !== index) }) : undefined} />)}
    </ol>
    {unused.length > 0 && team.roles.length < TEAM_LIMITS.roles && <div className="ambio-teams__add-roles">
      {unused.map(role => <button key={role.id} type="button" title={role.purpose}
        onClick={() => update({ roles: [...team.roles, { ...role, candidates: [{ ...(team.roles[0]?.candidates[0] ?? team.lead[0]) }] }] })}>
        + {role.name}
      </button>)}
    </div>}

    <details className="ambio-teams__options">
      <DisclosureSummary>Options</DisclosureSummary>
      <div className="ambio-teams__option">
        <div><strong>Tasks at once</strong><small>How many agents the lead can have working at the same time.</small></div>
        <Segmented label="Tasks at once" value={String(team.maxChildren)} onChange={value => update({ maxChildren: Number(value) })}
          options={Array.from({ length: TEAM_LIMITS.maxChildren }, (_, at) => ({ value: String(at + 1), label: String(at + 1) }))} />
      </div>
      <div className="ambio-teams__option">
        <div><strong>Where tasks work</strong><small>A worktree keeps each task&rsquo;s changes apart until you merge them.</small></div>
        <Segmented label="Where tasks work" value={team.isolation} onChange={isolation => update({ isolation })}
          options={[{ value: 'shared', label: 'Lead’s checkout' }, { value: 'worktree', label: 'Own worktree' }]} />
      </div>
    </details>

    {error && <p className="ambio-teams__error" role="alert">{error}</p>}
    <div className="ambio-teams__actions">
      {team.id && <button type="button" className="ambio-settings__button ambio-settings__button--danger" onClick={() => setConfirmDelete(true)}>Delete</button>}
      <span />
      <button type="button" className="ambio-settings__button" onClick={onDone}>Cancel</button>
      <button type="button" className="ambio-settings__button ambio-teams__primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save team'}</button>
    </div>
    {confirmDelete && <ConfirmDialog title={`Delete ${team.name}?`} confirmLabel="Delete team"
      onConfirm={async () => { await window.ambio.removeTeam(team.id); onDone() }} onClose={() => setConfirmDelete(false)}>
      Conversations already started with this team keep going.
    </ConfirmDialog>}
  </section>
}

/** One role: what it is for, the agent that does it, and the backups that take over in order. */
function RoleRow({ name, purpose, members, clients, models, onChange, onRemove }: {
  name: string; purpose: string; members: TeamMember[]; clients: TeamClients
  models: (member: TeamMember) => ModelOption[]; onChange: (members: TeamMember[]) => void; onRemove?: () => void
}) {
  const set = (index: number, member: TeamMember) => onChange(members.map((item, at) => at === index ? member : item))
  return <li className="ambio-teams__role">
    <div className="ambio-teams__role-name">
      <strong>{name}</strong>
      <small>{purpose}</small>
    </div>
    <div className="ambio-teams__agents">
      {members.map((member, index) => <div key={index} className="ambio-teams__agent">
        {index > 0 && <span className="ambio-teams__then">then</span>}
        <AgentPicker member={member} clients={clients} models={models} label={index === 0 ? name : `${name} backup ${index}`} onChange={next => set(index, next)} />
        {index > 0 && <button type="button" className="ambio-teams__icon" aria-label={`Remove ${name} backup ${index}`} title="Remove backup"
          onClick={() => onChange(members.filter((_, at) => at !== index))}>×</button>}
      </div>)}
      {members.length < TEAM_LIMITS.candidates && <button type="button" className="ambio-teams__link" onClick={() => onChange([...members, { ...members.at(-1)! }])}>
        + Backup
      </button>}
    </div>
    {onRemove && <button type="button" className="ambio-teams__icon ambio-teams__remove-role" aria-label={`Remove ${name}`} title={`Remove ${name}`} onClick={onRemove}>×</button>}
  </li>
}

const modelCache = new Map<string, Promise<ModelOption[]>>()
/** Every usable client's models, read once each, so one menu can offer them all. */
function useAllModels(clients: TeamClients): (member: TeamMember) => ModelOption[] {
  const [byClient, setByClient] = useState<Record<string, ModelOption[]>>({})
  useEffect(() => {
    let live = true
    for (const host of clients.hosts.filter(item => item.available)) {
      let request = modelCache.get(host.id)
      if (!request) { request = window.ambio.agentModels(host.id).catch(() => []); modelCache.set(host.id, request) }
      void request.then(items => { if (live) setByClient(current => ({ ...current, [host.id]: items })) })
    }
    return () => { live = false }
  }, [clients.hosts])
  return (member: TeamMember) => {
    if (member.client !== AMBIO_CHAT_CLIENT) return byClient[member.client] ?? []
    const provider = clients.providers.find(item => item.id === member.connection)
    return provider ? chatModels(provider).map(id => ({ id, label: id })) : []
  }
}

const memberKey = (member: TeamMember) => JSON.stringify([member.client, member.connection ?? '', member.model ?? ''])

/** One menu for the agent and its model, grouped by client; thinking beside it when the model has levels. */
function AgentPicker({ member, clients, models, label, onChange }: { member: TeamMember; clients: TeamClients; models: (member: TeamMember) => ModelOption[]; label: string; onChange: (member: TeamMember) => void }) {
  const options: Array<SelectOption> = []
  const add = (base: TeamMember, group: string, list: ModelOption[]) => {
    options.push({ value: memberKey(base), label: 'Default model', group })
    for (const model of list) options.push({ value: memberKey({ ...base, model: model.id }), label: model.label, group })
  }
  for (const host of clients.hosts.filter(item => item.available)) add({ client: host.id }, host.label, models({ client: host.id }))
  for (const provider of clients.providers) add({ client: AMBIO_CHAT_CLIENT, connection: provider.id }, `Ambio chat, ${provider.name}`, chatModels(provider).map(id => ({ id, label: id })))
  const current = memberKey(member)
  if (!options.some(option => option.value === current)) options.push({ value: current, label: member.model ?? 'Default model', group: `${member.client === AMBIO_CHAT_CLIENT ? 'Ambio chat' : clients.clientName(member.client)} (not available)` })
  const model = models(member).find(item => item.id === member.model)
  const client = member.client === AMBIO_CHAT_CLIENT ? `Ambio chat, ${clients.connectionName(member.connection ?? '')}` : clients.clientName(member.client)
  return <>
    <Select label={`Agent for ${label}`} value={current} options={options} className="ambio-teams__picker"
      renderValue={() => <>{client}<small>{model?.label ?? member.model ?? 'default model'}</small></>}
      onChange={value => {
        const [client, connection, chosen] = JSON.parse(value) as [string, string, string]
        onChange({ client, ...(connection ? { connection } : {}), ...(chosen ? { model: chosen } : {}) })
      }} />
    {!!model?.thinkingLevels?.length && <Select label={`Thinking for ${label}`} value={member.thinking ?? ''} className="ambio-teams__thinking"
      options={[{ value: '', label: 'Default thinking' }, ...model.thinkingLevels.map(level => ({ value: level.id, label: level.label }))]}
      renderValue={option => <>{option && option.value ? option.label : 'Thinking'}</>}
      onChange={thinking => { const { thinking: _old, ...rest } = member; onChange(thinking ? { ...rest, thinking } : rest) }} />}
  </>
}

/** A short choice shown all at once: a row of buttons, one pressed. */
function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void }) {
  return <div className="ambio-teams__segmented" role="radiogroup" aria-label={label}>
    {options.map(option => <button key={option.value} type="button" role="radio" aria-checked={option.value === value}
      onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>
}
