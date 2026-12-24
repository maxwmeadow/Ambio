import { useEffect, useRef, useState } from 'react'
import type { ModelOption } from '../../shared/agentDelivery'
import { refreshAgentModelCatalog, useAgentModelCatalogs } from '../store/agentModelCatalog'
import { updateAgent, useAgentVersions } from '../store/agentVersions'
import { agentName } from '../../shared/agentDelivery'
import { InboxIcon } from './InboxIcon'
import { modelStorageKey, PREFERENCES_CHANGED, savePreferences, thinkingStorageKey } from '../agentPreferences'
import { thinkingKey } from '../../shared/remote/preferences'

/**
 * Which model an agent runs with, chosen where the message is written.
 *
 * An agent Ambio runs offers the models it publishes (electron/agentModels.ts)
 * plus its own default; Ambio chat offers its service's models. The choice is
 * remembered per agent, in the host, so the phone starts from it too
 * (agentPreferences.ts). Agents in other apps pick their model in their app,
 * so nothing is offered for them.
 */

const read = (storageKey: string): string | null => { try { return localStorage.getItem(storageKey) } catch { return null } }
const write = (storageKey: string, value: string) => { try { localStorage.setItem(storageKey, value) } catch { /* kept for this session */ } }
const rememberedModel = (agent: string) => read(modelStorageKey(agent))
const rememberedThinking = (agent: string, model: string) => read(thinkingStorageKey(agent, model))
/** '' is the agent's own default, which the host keeps as no choice. */
function rememberModel(agent: string, model: string) {
  write(modelStorageKey(agent), model)
  savePreferences({ models: { [agent]: model || null } })
}
function rememberThinking(agent: string, model: string, level: string) {
  write(thinkingStorageKey(agent, model), level)
  if (model) savePreferences({ thinking: { [thinkingKey(agent, model)]: level } })
}

export interface AgentModelChoice {
  /** The agent Ambio runs, whose CLI version decides which models it knows. */
  hostId?: string
  options: ModelOption[]
  /** '' is the agent's own default, for an agent Ambio runs. */
  value: string
  /** True when the agent has a default of its own to fall back on. */
  hasDefault: boolean
  /** The agent's models are still being looked up. */
  loading: boolean
  /** Ask an agent Ambio runs for its models again now, past every cache. */
  refresh?: () => void
  refreshing?: boolean
  refreshError?: string
  /** The last refresh asked the agent itself: what is listed is what it offers. */
  refreshed?: boolean
  set: (model: string) => void
  thinking?: string
  thinkingLevels?: Array<{ id: string; label: string }>
  /** The model's own level; without one the agent keeps its setting until a level is chosen. */
  defaultThinking?: string
  setThinking?: (level: string) => void
}

export function useAgentModel({ key, hostId, chatOptions, current, context = '', currentThinking, catalogActive = true }: {
  /** What the choice is remembered under: a host ID, or chat:<service>. */
  key: string
  /** An agent Ambio runs, whose models are looked up. */
  hostId?: string
  /** Ambio chat's models, its service's default first. */
  chatOptions?: ModelOption[]
  /** The model an open conversation last used. */
  current?: string
  context?: string
  currentThinking?: string
  /** Only check Antigravity's catalog while this picker is in use. */
  catalogActive?: boolean
}): AgentModelChoice {
  const [, setVersion] = useState(0)
  // A choice made in another window or on the phone shows here at once.
  useEffect(() => {
    const changed = () => setVersion(version => version + 1)
    window.addEventListener(PREFERENCES_CHANGED, changed)
    return () => window.removeEventListener(PREFERENCES_CHANGED, changed)
  }, [])
  const [choice, setChoice] = useState<{ context: string; value: string }>()
  const [thought, setThought] = useState<{ context: string; value: string }>()
  const identity = `${key}:${context}`
  const antigravity = hostId === 'antigravity-cli'
  const shouldLoad = !!hostId && (!antigravity || catalogActive)
  const catalogs = useAgentModelCatalogs(hostId ? [hostId] : [], shouldLoad)
  const catalog = hostId ? catalogs[hostId] : undefined
  const loading = shouldLoad && typeof window.ambio?.agentModels === 'function' && (!catalog || !!catalog.loading)
  const options = chatOptions ?? catalog?.options ?? []
  const saved = key ? rememberedModel(key) : null
  const normalize = (id: string | null | undefined) => options.find(option => option.id === id || option.aliases?.includes(id ?? ''))?.id
  const explicit = choice?.context === identity ? choice.value : undefined
  const chosen = chatOptions || (antigravity && explicit) ? normalize(explicit) : explicit
  const value = chosen ?? (chatOptions
    ? [current, saved].find(model => model && options.some(option => option.id === model)) ?? options[0]?.id ?? ''
    : normalize(current) ?? normalize(saved) ?? '')
  const selected = options.find(option => option.id === value)
  const thoughtIdentity = `${identity}:${value}`
  const aliasThinking = selected?.thinkingLevels?.find(level => [current, saved].includes(`${selected.id}-${level.id}`))?.id
  const thinking = thought?.context === thoughtIdentity ? thought.value : currentThinking ?? rememberedThinking(key, value) ?? aliasThinking ?? selected?.defaultThinking
  return {
    ...(hostId ? { hostId } : {}), options, value, hasDefault: !chatOptions, loading: !chatOptions && loading,
    ...(hostId && typeof window.ambio?.refreshAgentModels === 'function' ? {
      refresh: () => void refreshAgentModelCatalog(hostId),
      refreshing: catalog?.refreshing,
      refreshError: catalog?.error,
      refreshed: catalog?.refreshed,
    } : {}),
    set: model => { if (key) { rememberModel(key, model); setChoice({ context: identity, value: model }); setVersion(version => version + 1) } },
    thinking: selected?.thinkingLevels?.some(level => level.id === thinking) ? thinking : selected?.defaultThinking,
    thinkingLevels: selected?.thinkingLevels,
    defaultThinking: selected?.defaultThinking,
    setThinking: level => { rememberThinking(key, value, level); setThought({ context: thoughtIdentity, value: level }) },
  }
}

/** A model's ID is worth a line only when it says more than its name ("GPT-6.1 Terra" is `gpt-6.1-terra`). */
export const idSaysMore = (option: ModelOption) => {
  const letters = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')
  return letters(option.id) !== letters(option.label)
}

/** The models offered, with the agent's own default first where it has one. */
export function modelChoices(model: AgentModelChoice): ModelOption[] {
  return [...(model.hasDefault ? [{ id: '', label: 'Default' }] : []), ...model.options]
}

/** The model the agent uses when none is chosen, where it says. */
export const agentDefault = (model: AgentModelChoice) => model.hasDefault ? model.options.find(option => option.isDefault)?.label : undefined

/** The chosen model's name; without a choice, the one the agent uses by default, or Default. */
export function modelLabel(model: AgentModelChoice): string {
  return model.options.find(option => option.id === model.value)?.label ?? agentDefault(model) ?? 'Default'
}

/**
 * The levels offered for the chosen model, the same in the composer and in
 * setup. A model with no default of its own (Claude Code) starts with Default:
 * the agent's own setting, and nothing is sent.
 */
export function thinkingChoices(model: AgentModelChoice): Array<{ id: string; label: string }> {
  const levels = model.thinkingLevels ?? []
  return levels.length && !model.defaultThinking ? [{ id: '', label: 'Default' }, ...levels] : levels
}

/** What the composer says for the level: always one, while the model has levels. */
export function thinkingLabel(model: AgentModelChoice): string | undefined {
  return thinkingChoices(model).find(level => level.id === (model.thinking ?? ''))?.label
}

/**
 * The pieces of the model control, shared by the composer's client and model
 * control (AgentSetupMenu) and setup's (AgentModelPicker), so both read and
 * behave the same: a Model row that opens the model list, the model list, and
 * the Thinking row. Choosing keeps the control open with the new one checked.
 */
export function ModelRow({ model, disabled, onOpen, emptyLabel }: { model: AgentModelChoice; disabled?: boolean; onOpen: () => void; emptyLabel?: string }) {
  const offers = model.loading || model.options.length > 0 || !!model.refresh
  const label = model.loading ? 'Loading models…' : offers ? modelLabel(model) : emptyLabel ?? 'Set by the agent'
  return <button type="button" className="ambio-agent-setup__row" aria-label={`Model: ${model.loading ? 'loading' : label}`}
    disabled={disabled || !offers || model.loading} onClick={onOpen}>
    <span className="ambio-agent-setup__label">Model</span>
    <span className="ambio-agent-setup__value"><strong>{label}</strong>
      {!offers && !emptyLabel && <small>This agent chooses its model in its own app</small>}</span>
    {offers && !model.loading && <InboxIcon name="chevron" size={12} />}
  </button>
}

export function ThinkingRow({ model, disabled }: { model: AgentModelChoice; disabled?: boolean }) {
  const levels = thinkingChoices(model)
  if (!levels.length) return null
  return <div className="ambio-agent-setup__thinking" role="group" aria-label="Thinking">
    <span className="ambio-agent-setup__label">Thinking</span>
    <div className="ambio-agent-setup__levels">
      {levels.map(level => <button key={level.id || 'default'} type="button" role="menuitemradio" aria-checked={(model.thinking ?? '') === level.id} aria-label={`Thinking: ${level.label}`}
        disabled={disabled} onClick={() => model.setThinking?.(level.id)}>{level.label}</button>)}
    </div>
  </div>
}

/** New models often need a newer CLI, so the list says which version it came from and offers the update. */
function ModelVersion({ hostId }: { hostId: string }) {
  const version = useAgentVersions()[hostId]
  if (!version?.behind && !version?.updating) return null
  const name = agentName(hostId)
  return <div className="ambio-agent-setup__version" role="status">
    <span>{version.updating ? `Updating ${name}${version.latest ? ` to ${version.latest}` : ''}…`
      : version.updateError ?? `${name} ${version.latest} is out. You have ${version.installed}, so its newest models may be missing here.`}</span>
    {!version.updating && version.updater === 'ambio' && <button type="button" onClick={() => void updateAgent(hostId)}>{version.updateError ? 'Try again' : 'Update'}</button>}
    {!version.updating && version.command && <code>{version.command}</code>}
  </div>
}

export function ModelList({ model, disabled }: { model: AgentModelChoice; disabled?: boolean }) {
  return <>{model.hostId && <ModelVersion hostId={model.hostId} />}<div className="ambio-agent-menu__list ambio-agent-setup__list" role="menu" aria-label="Model">
    {modelChoices(model).map(option => <button key={option.id || 'default'} type="button" role="menuitemradio" aria-checked={model.value === option.id} aria-label={option.label}
      autoFocus={model.value === option.id} disabled={disabled} onClick={() => model.set(option.id)}>
      <strong>{option.label}</strong>{option.id && (option.detail ?? idSaysMore(option)) && <small>{option.detail ?? option.id}</small>}{!option.id && <small>{agentDefault(model) ? `${agentDefault(model)} right now` : 'Whatever the agent is set to use'}</small>}
      {model.value === option.id && <InboxIcon name="check" size={13} />}
    </button>)}
  </div>
    {model.refresh && <button type="button" className="ambio-agent-setup__refresh" onClick={model.refresh} disabled={model.refreshing}>
      {model.refreshing ? 'Refreshing models…' : 'Refresh models'}
    </button>}
    {model.refreshError && <p className="ambio-agent-setup__error" role="alert">{model.refreshError}</p>}
    {model.refreshed && !model.refreshing && !model.refreshError && <p className="ambio-agent-setup__refreshed" role="status">This is the list the agent offers right now.</p>}
  </>
}

/** The way back from a list to the control's rows. */
export function SetupBack({ label, onBack }: { label: string; onBack: () => void }) {
  return <button type="button" className="ambio-agent-setup__back" onClick={onBack}><InboxIcon name="chevron" size={12} />{label}</button>
}

/**
 * Setup's model control: the composer's control without its Client row (setup
 * chooses the client with its own buttons). Closed, it names the model and
 * thinking level; open, it shows the Model and Thinking rows, and the Model row
 * opens the model list in place. Nothing for an agent that offers no models.
 */
export function AgentModelPicker({ model, disabled }: { model: AgentModelChoice; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'main' | 'models'>('main')
  const anchor = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => { if (!anchor.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  if (!model.loading && !model.options.length && !model.refresh) return null
  const chosen = model.loading ? 'Loading models…' : model.value || agentDefault(model) ? modelLabel(model) : 'Default model'
  const thinking = model.loading ? undefined : thinkingLabel(model)
  const close = () => { setOpen(false); setView('main') }
  return <div ref={anchor} className="ambio-agent-setup ambio-agent-setup--field" onKeyDown={event => {
    if (event.key !== 'Escape' || !open) return
    event.preventDefault(); event.stopPropagation(); event.nativeEvent.stopImmediatePropagation()
    if (view === 'main') close(); else setView('main')
  }}>
    <button type="button" className="ambio-agent-setup__trigger" disabled={disabled || model.loading} aria-haspopup="dialog" aria-expanded={open}
      aria-label={`Model and thinking: ${chosen}${thinking ? `, ${thinking} thinking` : ''}`} onClick={() => { if (open) close(); else { setView('main'); setOpen(true) } }}>
      <span className="ambio-agent-setup__primary">{chosen}</span>
      {thinking && <span className="ambio-agent-setup__secondary">{thinking}</span>}
      <InboxIcon name="chevron" size={11} />
    </button>
    {open && <div className="ambio-agent-setup__panel" role="dialog" aria-label="Model and thinking">
      {view === 'main' && <div className="ambio-agent-setup__rows">
        <ModelRow model={model} onOpen={() => setView('models')} />
        <ThinkingRow model={model} />
      </div>}
      {view === 'models' && <><SetupBack label="Model" onBack={() => setView('main')} /><ModelList model={model} /></>}
    </div>}
  </div>
}
