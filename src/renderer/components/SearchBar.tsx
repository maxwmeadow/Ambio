import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isDocumentationFile } from '../../shared/fileKinds'
import { filesByStructure } from '../canvas/fileStructure'
import { createPortal } from 'react-dom'
import { openFileCode } from '../canvas/openFileCode'
import { useIsFileOnMap, useShowOnMap } from '../canvas/useShowOnMap'
import { useGraphStore } from '../store/graphStore'
import { searchSymbols } from '../canvas/symbolSearch'
import { markedText, type ConversationHit } from '../../shared/conversationSearch'
import { requestOpenRecent } from '../app/commands'
import { TurnLogo } from './AgentTurn'
import {
  buildSearchResults, conversationHitResults, SEARCH_GROUP_LABELS, searchResultAside,
  type SearchInvestigation, type SearchNote, type SearchPlanned, type SearchResult, type SymbolMatch,
} from '../canvas/searchResults'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { fetchSheetLayer, useSheetStore } from '../store/sheetStore'
import { useConversationPreferences } from '../store/conversationPreferences'
import { conversations as threadsOf, listedConversations, turnRequest } from './inboxModel'
import { apiGetInvestigation, apiListInvestigations } from '../canvas/arcdApi'
import type { InvestigationDoc } from '../store/graphStore'
import { PROJECT_SEARCH_LABEL } from '../../shared/appMenu'
import { CHAT_DELIVERY } from '../../shared/agentDelivery'
import { AMBIO_CHAT_CLIENT } from '../../shared/agentTeams'
import { TOUR_STOPS, TUTORIAL_PROJECT_ID, TUTORIAL_SEARCH } from '../../shared/tutorial'
import { useTutorialStore } from '../store/tutorialStore'

const NO_HITS: ConversationHit[] = []

interface SearchBarProps {
  onClose: () => void
}

const HighlightedMatch = ({ query, text }: { query: string; text: string }) =>
  <>{markedText(text, query).map((piece, index) => piece.hit ? <mark key={index}>{piece.text}</mark> : piece.text)}</>

/**
 * ⌘K: find anything Ambio keeps - systems, infrastructure, files, functions
 * and classes from archd's index, sheets, what is drawn on them, sticky notes,
 * agent conversations and saved investigations - and go to it. A symbol frames
 * its file and opens the source at its lines; a sheet opens; a drawn item or
 * note opens its sheet and is shown; a conversation opens in the agent panel
 * at the words that matched; an investigation starts its replay. It can also
 * look through the conversations of every project.
 */
export function SearchBar({ onClose }: SearchBarProps) {
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const [symbols, setSymbols] = useState<SymbolMatch[]>([])
  // Every project's conversations instead of this project; and their names.
  const [everywhere, setEverywhere] = useState(false)
  const [projects, setProjects] = useState<Map<string, string>>(new Map())
  const [found, setFound] = useState<{ query: string; everywhere: boolean; hits: ConversationHit[] } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const activeResultRef = useRef<HTMLButtonElement>(null)
  const showOnMap = useShowOnMap(false)
  const isFileOnMap = useIsFileOnMap()
  // Structure only: an agent's saves do not rebuild the results (filesByStructure).
  const files = useGraphStore(s => filesByStructure(s.files))
  const systems = useGraphStore(s => s.systems)
  const infraNodes = useGraphStore(s => s.infraNodes)
  const workspaceId = useGraphStore(s => s.currentProject?.id ?? '')
  const guided = useTutorialStore(s => s.open && TOUR_STOPS[s.stop].id === 'find') && workspaceId === TUTORIAL_PROJECT_ID
  const startReplay = useGraphStore(s => s.startReplay)
  const allSheets = useSheetStore(s => s.sheets)
  const floorNotes = useSheetStore(s => s.floorNotes)
  const messages = useSheetStore(s => s.messages)
  const conversations = useSheetStore(s => s.inboxConversations)
  const sheets = useMemo(() => allSheets.filter(sheet => !sheet.resolvedAt), [allSheets])
  // What is on each sheet and saved investigations are not kept in the
  // stores; read them once when the window opens.
  const [onSheets, setOnSheets] = useState<{ planned: SearchPlanned[]; notes: SearchNote[] }>({ planned: [], notes: [] })
  const [investigations, setInvestigations] = useState<SearchInvestigation[]>([])
  const sheetIds = sheets.map(sheet => sheet.id).join('|')
  useEffect(() => {
    if (!workspaceId) return
    let active = true
    const named = new Map(sheets.map(sheet => [sheet.id, sheet.name]))
    void Promise.all(sheets.map(sheet => fetchSheetLayer(workspaceId, sheet.id).catch(() => null))).then(layers => {
      if (!active) return
      const planned: SearchPlanned[] = [], notes: SearchNote[] = []
      for (const layer of layers) {
        if (!layer) continue
        const sheetName = named.get(layer.sheet.id) ?? layer.sheet.name
        for (const node of layer.planned) planned.push({ id: node.id, sheetId: layer.sheet.id, sheetName, name: node.name, kind: node.kind })
        for (const note of layer.annotations) if (note.kind === 'note') notes.push({ id: note.id, sheetId: layer.sheet.id, sheetName, body: note.body })
      }
      setOnSheets({ planned, notes })
    })
    apiListInvestigations(workspaceId)
      .then(list => { if (active) setInvestigations(list.investigations.filter(item => item.status !== 'recording').map(item => ({ id: item.id, name: item.name, createdAt: item.createdAt }))) })
      .catch(() => {})
    return () => { active = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, sheetIds])
  const notes = useMemo<SearchNote[]>(() => [
    ...floorNotes.filter(note => note.kind === 'note').map(note => ({ id: note.id, sheetId: null, sheetName: null, body: note.body })),
    ...onSheets.notes,
  ], [floorNotes, onSheets.notes])
  // A conversation is found by what the person asked and what the agent said.
  const conversationIndex = useMemo(() => {
    const threads = threadsOf(messages.filter(message => message.workspaceId === workspaceId))
    const counts = new Map(conversations.map(item => [item.id, item.turns])), loaded = new Map(threads.map(thread => [thread.id, thread.turns]))
    return listedConversations(conversations, threads).map(({ id, title }) => {
      const turns = loaded.get(id) ?? []
      return { id, title, turns: Math.max(counts.get(id) ?? 0, turns.length), said: turns.flatMap(turn => [turnRequest(turn).text, ...(turn.reply?.body ? [turn.reply.body] : [])]) }
    })
  }, [messages, conversations, workspaceId])

  // Symbols live in archd, not the store: ask after a short pause in typing.
  useEffect(() => {
    const q = query.trim()
    if (!q || !workspaceId) { setSymbols([]); return }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      searchSymbols(workspaceId, q, controller.signal)
        .then(setSymbols)
        .catch(() => { if (!controller.signal.aborted) setSymbols([]) })
    }, 120)
    return () => { clearTimeout(timer); controller.abort() }
  }, [query, workspaceId])

  // What was said in conversations is in the host's index, which holds far more than this window has loaded.
  const indexed = !!window.ambio?.searchConversations && !guided
  useEffect(() => {
    if (indexed) void window.ambio.listRecentProjects().then(list => setProjects(new Map(list.map(project => [project.id, project.name]))), () => {})
  }, [indexed])
  useEffect(() => {
    const q = query.trim()
    if (!q || !indexed || !workspaceId) { setFound(null); return }
    let active = true
    const timer = setTimeout(() => {
      const ids = everywhere ? [...projects.keys()].filter(id => id !== TUTORIAL_PROJECT_ID) : [workspaceId]
      window.ambio.searchConversations(ids, q, everywhere ? 40 : 8)
        .catch(() => [])
        .then(hits => { if (active) setFound({ query: q, everywhere, hits }) })
    }, 80)
    return () => { active = false; clearTimeout(timer) }
  }, [query, indexed, workspaceId, everywhere, projects])

  const hits = found?.everywhere === everywhere ? found.hits : NO_HITS
  const results = useMemo(
    () => everywhere ? conversationHitResults(query.trim() ? hits : NO_HITS) : buildSearchResults({
      query, systems, infraNodes, files, symbols,
      sheets, planned: onSheets.planned, notes, conversations: conversationIndex, investigations,
      ...(indexed ? { hits } : {}),
    }),
    [everywhere, indexed, hits, query, systems, infraNodes, files, symbols, sheets, onSheets.planned, notes, conversationIndex, investigations],
  )

  const browsing = !query.trim()
  // Nothing is "no matches" until the index has answered for these words.
  const searching = indexed && !browsing && (found?.query !== query.trim() || found.everywhere !== everywhere)
  const showEverywhere = (on: boolean) => { setEverywhere(on); setActiveIdx(0); inputRef.current?.focus() }
  const taskMatches = query.trim().toLowerCase() === TUTORIAL_SEARCH.query.toLowerCase()
  const canOpen = useCallback((result: SearchResult) => !guided || (result.kind === 'symbol'
    && result.symbol.name === TUTORIAL_SEARCH.query
    && files.some(file => file.id === result.symbol.fileId && file.relPath === TUTORIAL_SEARCH.file)), [guided, files])
  const selectedIdx = guided ? results.findIndex(canOpen) : activeIdx

  const systemNames = useMemo(
    () => new Map(systems.map(system => [system.id, system.name])),
    [systems],
  )

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    setActiveIdx(0)
  }, [query])

  useEffect(() => {
    activeResultRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selectedIdx])

  const navigate = useCallback((result: SearchResult) => {
    if (!canOpen(result)) return
    onClose()
    const editor = useSourcePreviewStore.getState()
    const sheetsNow = useSheetStore.getState()
    switch (result.kind) {
      case 'sheet':
        editor.hide()
        void sheetsNow.openSheet(workspaceId, result.sheetId, { exclusive: true })
        return
      case 'planned':
      case 'note':
        // Its surface first, then the canvas can find and frame it.
        if (sheetsNow.activeSheetId !== result.sheetId) void sheetsNow.openSheet(workspaceId, result.sheetId, result.sheetId ? { exclusive: true } : undefined)
        showOnMap(result.nodeId)
        return
      case 'conversation':
        useConversationPreferences.setState({ requested: {
          workspaceId: result.hit?.workspaceId ?? workspaceId, threadId: result.threadId,
          ...(result.hit?.turnId ? { match: { query: query.trim(), turnId: result.hit.turnId, part: result.hit.part } } : {}),
        } })
        if (result.hit && result.hit.workspaceId !== workspaceId) requestOpenRecent(result.hit.workspaceId)
        return
      case 'investigation':
        void apiGetInvestigation(workspaceId, result.investigationId).then(doc => {
          if (useGraphStore.getState().currentProject?.id !== workspaceId) return
          editor.hide()
          startReplay(doc as InvestigationDoc)
        }).catch(() => {})
        return
      case 'file':
        if (isDocumentationFile(result.file)) {
          if (editor.visible) openFileCode(workspaceId, result.file)
          else useGraphStore.getState().openDocument(result.file.id)
          return
        }
        if (!isFileOnMap(result.file)) {
          openFileCode(workspaceId, result.file)
          return
        }
        break
    }
    showOnMap(result.nodeId)
    if (result.kind === 'symbol') {
      const { fileId, name, kind, lineStart, lineEnd } = result.symbol
      editor.open({ fileId, workspaceId, name, kind, lineStart, lineEnd })
    }
  }, [showOnMap, isFileOnMap, onClose, workspaceId, startReplay, canOpen, query])

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!guided && results.length > 0) setActiveIdx(index => Math.min(index + 1, results.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!guided && results.length > 0) setActiveIdx(index => Math.max(index - 1, 0))
    } else if (event.key === 'Enter' && results[selectedIdx]) {
      event.preventDefault()
      navigate(results[selectedIdx])
    } else if (event.key === 'Escape') {
      onClose()
    }
  }

  const scopeLink = <button type="button" className="ambio-search-scope" onClick={() => showEverywhere(!everywhere)}>
    {everywhere ? 'Search this project only' : 'Search all projects'}
  </button>

  return createPortal(
    <div
      className="ambio-search-backdrop nodrag nopan nowheel"
      role="presentation"
      data-tour-practice={guided || undefined}
      onPointerDown={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) onClose()
      }}
      onWheel={event => event.stopPropagation()}
    >
      <section className="ambio-search-window" role="dialog" aria-modal={!guided || undefined}
        aria-label={everywhere ? 'Search all projects' : PROJECT_SEARCH_LABEL} data-tutorial-target="search-window">
        <header className="ambio-search-header">
          <h2>{everywhere ? 'Search all projects' : PROJECT_SEARCH_LABEL}</h2>
          <button type="button" className="ambio-search-close" onClick={onClose} aria-label="Close search">×</button>
        </header>

        <div className="ambio-search-query">
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="8"/>
            <path d="M21 21l-4.35-4.35"/>
          </svg>
          <input
            ref={inputRef}
            aria-activedescendant={results[selectedIdx] ? `ambio-search-result-${results[selectedIdx].id}` : undefined}
            aria-controls="ambio-search-results"
            aria-label={everywhere ? 'Search all projects' : PROJECT_SEARCH_LABEL}
            autoComplete="off"
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={guided ? `Type ${TUTORIAL_SEARCH.query}` : everywhere ? 'Search conversations…' : 'Search systems, files, functions, sheets, notes, conversations…'}
          />
        </div>

        {guided && !browsing && !taskMatches && selectedIdx < 0 && <p className="ambio-search-tour-hint" role="status">Search for {TUTORIAL_SEARCH.query} to continue this exercise.</p>}
        <div className="ambio-search-body">
          {results.length > 0 && (
            <>
              <div className="ambio-search-results" id="ambio-search-results" role="listbox" aria-label="Search results">
                {results.map((result, index) => {
                  const active = index === selectedIdx
                  const systemName = result.kind === 'file' && result.file.systemId ? systemNames.get(result.file.systemId) : null
                  const aside = searchResultAside(result)
                  const project = everywhere && result.kind === 'conversation' && result.hit ? projects.get(result.hit.workspaceId) : null
                  return (
                    <React.Fragment key={result.id}>
                      {(index === 0 || results[index - 1].kind !== result.kind) && (
                        <div className="ambio-search-group" role="presentation">{SEARCH_GROUP_LABELS[result.kind]}</div>
                      )}
                      <button
                        ref={active ? activeResultRef : undefined}
                        id={`ambio-search-result-${result.id}`}
                        type="button"
                        className="ambio-search-result"
                        data-kind={result.kind}
                        aria-selected={active}
                        role="option"
                        disabled={!canOpen(result)}
                        onClick={() => navigate(result)}
                        onMouseEnter={() => setActiveIdx(index)}
                      >
                        {result.kind === 'conversation' && result.hit
                          ? <TurnLogo clientId={result.hit.client === CHAT_DELIVERY ? AMBIO_CHAT_CLIENT : result.hit.client} className="ambio-search-result__logo" />
                          : <span className="ambio-search-result__icon" aria-hidden="true" />}
                        <span className="ambio-search-result__copy">
                          <strong><HighlightedMatch query={query} text={result.title} /></strong>
                          {result.detail && <span><HighlightedMatch query={query} text={result.detail} /></span>}
                        </span>
                        {(systemName || project || aside) && <span className="ambio-search-result__aside">
                          {(systemName || project) && <b>{systemName || project}</b>}{aside && <span>{aside}</span>}
                        </span>}
                      </button>
                    </React.Fragment>
                  )
                })}
                {indexed && !browsing && scopeLink}
              </div>
            </>
          )}

          {!browsing && !searching && results.length === 0 && (
            <div className="ambio-search-empty">
              <strong>No matches</strong>
              {indexed && scopeLink}
            </div>
          )}
        </div>
      </section>
    </div>,
    document.body,
  )
}
