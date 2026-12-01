import { useEffect, useMemo, useState } from 'react'
import type { DeliveryHost, ModelOption } from '../../shared/agentDelivery'
import { chatModels, type ChatProvider } from '../../shared/agentChat'
import {
  AMBIO_CHAT_CLIENT, DEFAULT_ROLES, TEAM_LIMITS, memberWords, newTeam, roleSlug,
  type AgentTeam, type TeamMember, type TeamRole, type TeamSession,
} from '../../shared/agentTeams'
import { CHAT_PROVIDERS_CHANGED } from './AgentChatPanel'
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

/** Settings → Teams: a lead that plans and agents it hands work to, each with backups. */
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
  if (editing) return <TeamEditor team={editing} clients={clients} onDone={() => setEditing(null)} />
  return <section className="ambio-teams" aria-label="Teams">
    <p className="ambio-settings__text">
      A team is a lead agent that plans and hands work to other agents, each with backups for when one runs out of usage.
      Choose a team in the message box&rsquo;s agent menu to start a conversation with it.
    </p>
    {teams.length > 0 && <ul className="ambio-teams__list">
      {teams.map(team => <li key={team.id}>
        <div><strong>{team.name}</strong><small>{teamSummary(team, clients)}</small></div>
        <button type="button" className="ambio-settings__button" onClick={() => setEditing(structuredClone(team))}>Edit</button>
      </li>)}
    </ul>}
    <button type="button" className="ambio-settings__button" disabled={!start}
      title={start ? undefined : 'Set up an agent or an Ambio chat connection first.'}
      onClick={() => { if (start) setEditing(newTeam('', Date.now(), start)) }}>New team</button>
  </section>
}

function TeamEditor({ team: initial, clients, onDone }: { team: AgentTeam; clients: TeamClients; onDone: () => void }) {
  const [team, setTeam] = useState(initial)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const update = (patch: Partial<AgentTeam>) => { setTeam(current => ({ ...current, ...patch })); setError('') }
  const setRole = (index: number, patch: Partial<TeamRole>) => update({ roles: team.roles.map((role, at) => at === index ? { ...role, ...patch } : role) })
  const unusedRole = DEFAULT_ROLES.find(role => !team.roles.some(item => item.id === role.id))
  const addRole = () => {
    const base = unusedRole ?? { id: '', name: '', purpose: '' }
    let id = base.id || `role-${team.roles.length + 1}`
    while (team.roles.some(role => role.id === id)) id = `${id}-2`
    update({ roles: [...team.roles, { ...base, id, candidates: [{ ...(team.roles[0]?.candidates[0] ?? team.lead[0]) }] }] })
  }
  const save = async () => {
    setSaving(true)
    try { await window.ambio.saveTeam(team); onDone() } catch (failure) { setError(cleanError(failure)) } finally { setSaving(false) }
  }
  const remove = async () => {
    if (!window.confirm(`Delete the team ${team.name || 'without a name'}? Conversations already started with it keep going.`)) return
    await window.ambio.removeTeam(team.id); onDone()
  }
  return <section className="ambio-teams__editor" aria-label={team.id ? `Edit ${team.name}` : 'New team'}>
    <label className="ambio-teams__field"><span>Name</span>
      <input value={team.name} maxLength={TEAM_LIMITS.name} placeholder="Opus plans, Gemini builds" autoFocus onChange={event => update({ name: event.target.value })} />
    </label>

    <fieldset className="ambio-teams__group">
      <legend>Lead</legend>
      <small>Talks with you, plans and hands out work. A backup takes over the conversation if the lead runs out of usage.</small>
      <MemberList members={team.lead} clients={clients} label="lead" onChange={lead => update({ lead })} />
    </fieldset>

    {team.roles.map((role, index) => <fieldset key={index} className="ambio-teams__group">
      <legend>{role.name || 'New role'}</legend>
      <div className="ambio-teams__role-head">
        <label className="ambio-teams__field"><span>Role</span>
          <input value={role.name} maxLength={40} placeholder="Executor" onChange={event => {
            const name = event.target.value
            // A role keeps the id the lead knows it by once saved; a new one follows its name.
            setRole(index, { name, ...(initial.roles.some(item => item.id === role.id) ? {} : { id: roleSlug(name) }) })
          }} />
        </label>
        <button type="button" className="ambio-settings__button" disabled={team.roles.length < 2} onClick={() => update({ roles: team.roles.filter((_, at) => at !== index) })}>Remove role</button>
      </div>
      <label className="ambio-teams__field"><span>When the lead uses it</span>
        <input value={role.purpose} maxLength={TEAM_LIMITS.purpose} placeholder="Carries out a well-defined change." onChange={event => setRole(index, { purpose: event.target.value })} />
      </label>
      <MemberList members={role.candidates} clients={clients} label={role.name || 'role'} onChange={candidates => setRole(index, { candidates })} />
    </fieldset>)}
    {team.roles.length < TEAM_LIMITS.roles && <button type="button" className="ambio-settings__button" onClick={addRole}>Add {unusedRole ? unusedRole.name.toLowerCase() : 'a role'}</button>}

    <div className="ambio-settings__row">
      <div><strong>Tasks at once</strong><small>How many agents the lead can have working at the same time.</small></div>
      <select value={team.maxChildren} aria-label="Tasks at once" onChange={event => update({ maxChildren: Number(event.target.value) })}>
        {Array.from({ length: TEAM_LIMITS.maxChildren }, (_, at) => at + 1).map(count => <option key={count} value={count}>{count}</option>)}
      </select>
    </div>
    <div className="ambio-settings__row">
      <div><strong>Where tasks work</strong><small>In the lead&rsquo;s checkout, or each in a worktree of its own that you merge yourself.</small></div>
      <select value={team.isolation} aria-label="Where tasks work" onChange={event => update({ isolation: event.target.value as AgentTeam['isolation'] })}>
        <option value="shared">The lead&rsquo;s checkout</option>
        <option value="worktree">A worktree per task</option>
      </select>
    </div>

    {error && <p className="ambio-teams__error" role="alert">{error}</p>}
    <div className="ambio-teams__actions">
      {team.id && <button type="button" className="ambio-settings__button ambio-teams__delete" onClick={() => void remove()}>Delete team</button>}
      <span />
      <button type="button" className="ambio-settings__button" onClick={onDone}>Cancel</button>
      <button type="button" className="ambio-settings__button ambio-teams__save" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save team'}</button>
    </div>
  </section>
}

/** A lead or role's agents in order: the first that can run does, the next takes over when it runs out. */
function MemberList({ members, clients, label, onChange }: { members: TeamMember[]; clients: TeamClients; label: string; onChange: (members: TeamMember[]) => void }) {
  const set = (index: number, member: TeamMember) => onChange(members.map((item, at) => at === index ? member : item))
  const move = (index: number) => { const next = [...members]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; onChange(next) }
  return <ol className="ambio-teams__members">
    {members.map((member, index) => <li key={index}>
      <span className="ambio-teams__order">{index === 0 ? 'First' : `Backup ${index}`}</span>
      <MemberPicker member={member} clients={clients} label={`${label} ${index === 0 ? '' : `backup ${index}`}`.trim()} onChange={next => set(index, next)} />
      <span className="ambio-teams__member-actions">
        {index > 0 && <button type="button" aria-label={`Move ${label} backup ${index} up`} title="Move up" onClick={() => move(index)}>↑</button>}
        {members.length > 1 && <button type="button" aria-label={`Remove ${label} ${index === 0 ? 'first choice' : `backup ${index}`}`} title="Remove" onClick={() => onChange(members.filter((_, at) => at !== index))}>×</button>}
      </span>
    </li>)}
    {members.length < TEAM_LIMITS.candidates && <li><button type="button" className="ambio-teams__add" onClick={() => onChange([...members, { ...members.at(-1)! }])}>Add a backup</button></li>}
  </ol>
}

const modelCache = new Map<string, Promise<ModelOption[]>>()
function useModels(member: TeamMember, providers: ChatProvider[]): ModelOption[] {
  const [models, setModels] = useState<ModelOption[]>([])
  const provider = member.client === AMBIO_CHAT_CLIENT ? providers.find(item => item.id === member.connection) : undefined
  useEffect(() => {
    if (member.client === AMBIO_CHAT_CLIENT) { setModels(provider ? chatModels(provider).map(id => ({ id, label: id })) : []); return }
    let live = true
    let request = modelCache.get(member.client)
    if (!request) { request = window.ambio.agentModels(member.client).catch(() => []); modelCache.set(member.client, request) }
    void request.then(items => { if (live) setModels(items) })
    return () => { live = false }
  }, [member.client, provider])
  return models
}

function MemberPicker({ member, clients, label, onChange }: { member: TeamMember; clients: TeamClients; label: string; onChange: (member: TeamMember) => void }) {
  const models = useModels(member, clients.providers)
  const value = member.client === AMBIO_CHAT_CLIENT ? `${AMBIO_CHAT_CLIENT}:${member.connection ?? ''}` : member.client
  const model = models.find(item => item.id === member.model)
  const known = !member.model || !!model || models.length === 0
  return <span className="ambio-teams__picker">
    <select value={value} aria-label={`Agent for ${label}`} onChange={event => {
      const next = event.target.value
      onChange(next.startsWith(`${AMBIO_CHAT_CLIENT}:`) ? { client: AMBIO_CHAT_CLIENT, connection: next.slice(AMBIO_CHAT_CLIENT.length + 1) } : { client: next })
    }}>
      {clients.hosts.map(host => <option key={host.id} value={host.id}>{host.label}{host.available ? '' : ' (not found)'}</option>)}
      {clients.providers.map(provider => <option key={provider.id} value={`${AMBIO_CHAT_CLIENT}:${provider.id}`}>Ambio chat ({provider.name})</option>)}
      {!clients.hosts.some(host => host.id === member.client) && member.client !== AMBIO_CHAT_CLIENT && <option value={member.client}>{member.client} (not found)</option>}
      {member.client === AMBIO_CHAT_CLIENT && !clients.providers.some(provider => provider.id === member.connection) && <option value={value}>Ambio chat (removed connection)</option>}
    </select>
    <select value={member.model ?? ''} aria-label={`Model for ${label}`} onChange={event => {
      const { model: _model, thinking: _thinking, ...rest } = member
      onChange(event.target.value ? { ...rest, model: event.target.value } : rest)
    }}>
      <option value="">Default model</option>
      {models.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      {!known && <option value={member.model}>{member.model}</option>}
    </select>
    {!!model?.thinkingLevels?.length && <select value={member.thinking ?? ''} aria-label={`Thinking for ${label}`} onChange={event => {
      const { thinking: _thinking, ...rest } = member
      onChange(event.target.value ? { ...rest, thinking: event.target.value } : rest)
    }}>
      <option value="">Default thinking</option>
      {model.thinkingLevels.map(level => <option key={level.id} value={level.id}>{level.label}</option>)}
    </select>}
  </span>
}
