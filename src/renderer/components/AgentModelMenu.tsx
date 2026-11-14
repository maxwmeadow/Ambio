import { useEffect, useRef, useState } from 'react'
import type { ModelOption } from '../../shared/agentDelivery'
import { InboxIcon } from './InboxIcon'

/**
 * Which model an agent runs with, chosen where the message is written.
 *
 * An agent Ambio runs offers the models it publishes (electron/agentModels.ts)
 * plus its own default; Ambio chat offers its service's models. The choice is
 * remembered per agent. Agents in other apps pick their model in their app,
 * so nothing is offered for them.
 */

const remembered = (key: string): string | null => { try { return localStorage.getItem(`ambio:model:${key}`) } catch { return null } }
const remember = (key: string, model: string) => { try { localStorage.setItem(`ambio:model:${key}`, model) } catch { /* kept for this session */ } }

const lists = new Map<string, Promise<ModelOption[]>>()
function hostModels(hostId: string): Promise<ModelOption[]> {
  if (hostId === 'antigravity-cli' && window.ambio?.agentModels) return window.ambio.agentModels(hostId)
  let list = lists.get(hostId)
  if (!list) {
    list = window.ambio?.agentModels ? window.ambio.agentModels(hostId).catch(() => []) : Promise.resolve([])
    lists.set(hostId, list)
    void list.then(found => { if (!found.length) lists.delete(hostId) })
  }
  return list
}

export interface AgentModelChoice {
  options: ModelOption[]
  /** '' is the agent's own default, for an agent Ambio runs. */
  value: string
  /** True when the agent has a default of its own to fall back on. */
  hasDefault: boolean
  /** The agent's models are still being looked up. */
  loading: boolean
  refresh?: () => void
  refreshing?: boolean
  refreshError?: string
  set: (model: string) => void
  thinking?: string
  thinkingLevels?: Array<{ id: string; label: string }>
  /** The model's own level; without one the agent keeps its setting until a level is chosen. */
  defaultThinking?: string
  setThinking?: (level: string) => void
}

function catalogError(error: unknown): string {
  const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : ''
  return message || 'Could not refresh Antigravity models.'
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
  const [found, setFound] = useState<ModelOption[]>([])
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  const [, setVersion] = useState(0)
  const [choice, setChoice] = useState<{ context: string; value: string }>()
  const [thought, setThought] = useState<{ context: string; value: string }>()
  const identity = `${key}:${context}`
  const antigravity = hostId === 'antigravity-cli'
  const shouldLoad = !!hostId && (!antigravity || catalogActive)
  useEffect(() => {
    setFound([])
    setLoading(shouldLoad)
    setRefreshError('')
    if (!hostId || !shouldLoad) return
    let active = true
    let requested = 0
    const load = () => {
      const request = ++requested
      void hostModels(hostId).then(list => {
        if (active && request === requested) { setFound(list); setLoading(false); setRefreshError('') }
      }, error => {
        if (active && request === requested) { setLoading(false); setRefreshError(catalogError(error)) }
      })
    }
    const unsubscribe = antigravity ? window.ambio?.onAntigravityCatalogChanged?.(load) : undefined
    // Main checks the age before starting any process. The shorter interval
    // accounts for time spent fetching and lets a failed cold lookup retry.
    const timer = antigravity ? setInterval(load, 60_000) : undefined
    load()
    return () => { active = false; clearInterval(timer); unsubscribe?.() }
  }, [hostId, antigravity, shouldLoad])
  const refresh = async () => {
    setRefreshing(true)
    setRefreshError('')
    try { await window.ambio.refreshAntigravityModels() }
    catch (error) { setRefreshError(catalogError(error)) }
    finally { setRefreshing(false) }
  }
  const options = chatOptions ?? found
  const saved = key ? remembered(key) : null
  const normalize = (id: string | null | undefined) => options.find(option => option.id === id || option.aliases?.includes(id ?? ''))?.id
  const value = choice?.context === identity && (!antigravity || !choice.value || normalize(choice.value)) ? choice.value : chatOptions
    ? [current, saved].find(model => model && options.some(option => option.id === model)) ?? options[0]?.id ?? ''
    : normalize(current) ?? normalize(saved) ?? ''
  const selected = options.find(option => option.id === value)
  const thoughtIdentity = `${identity}:${value}`
  const aliasThinking = selected?.thinkingLevels?.find(level => [current, saved].includes(`${selected.id}-${level.id}`))?.id
  const thinking = thought?.context === thoughtIdentity ? thought.value : currentThinking ?? remembered(`${key}:thinking:${value}`) ?? aliasThinking ?? selected?.defaultThinking
  return {
    options, value, hasDefault: !chatOptions, loading: !chatOptions && loading,
    ...(antigravity ? { refresh, refreshing, refreshError } : {}),
    set: model => { if (key) { remember(key, model); setChoice({ context: identity, value: model }); setVersion(version => version + 1) } },
    thinking: selected?.thinkingLevels?.some(level => level.id === thinking) ? thinking : selected?.defaultThinking,
    thinkingLevels: selected?.thinkingLevels,
    defaultThinking: selected?.defaultThinking,
    setThinking: level => { remember(`${key}:thinking:${value}`, level); setThought({ context: thoughtIdentity, value: level }) },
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

/** The chosen model's name, or Default. */
export function modelLabel(model: AgentModelChoice): string {
  return model.options.find(option => option.id === model.value)?.label ?? 'Default'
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
export function ModelRow({ model, disabled, onOpen }: { model: AgentModelChoice; disabled?: boolean; onOpen: () => void }) {
  const offers = model.loading || model.options.length > 0 || !!model.refresh
  return <button type="button" className="ambio-agent-setup__row" aria-label={`Model: ${model.loading ? 'loading' : offers ? modelLabel(model) : 'set by the agent'}`}
    disabled={disabled || !offers || model.loading} onClick={onOpen}>
    <span className="ambio-agent-setup__label">Model</span>
    <span className="ambio-agent-setup__value"><strong>{model.loading ? 'Loading models…' : offers ? modelLabel(model) : 'Set by the agent'}</strong>
      {!model.loading && !offers && <small>This agent chooses its model in its own app</small>}</span>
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

export function ModelList({ model }: { model: AgentModelChoice }) {
  return <><div className="ambio-agent-menu__list ambio-agent-setup__list" role="menu" aria-label="Model">
    {modelChoices(model).map(option => <button key={option.id || 'default'} type="button" role="menuitemradio" aria-checked={model.value === option.id} aria-label={option.label}
      autoFocus={model.value === option.id} onClick={() => model.set(option.id)}>
      <strong>{option.label}</strong>{option.id && idSaysMore(option) && <small>{option.id}</small>}{!option.id && <small>Whatever the agent is set to use</small>}
      {model.value === option.id && <InboxIcon name="check" size={13} />}
    </button>)}
  </div>
    {model.refresh && <button type="button" className="ambio-agent-setup__refresh" onClick={model.refresh} disabled={model.refreshing}>
      {model.refreshing ? 'Refreshing models…' : 'Refresh models'}
    </button>}
    {model.refreshError && <p className="ambio-agent-setup__error" role="alert">{model.refreshError}</p>}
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
  const chosen = model.loading ? 'Loading models…' : model.value ? modelLabel(model) : 'Default model'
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
