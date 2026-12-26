import assert from 'node:assert/strict'
import test from 'node:test'
import { useSheetStore, loadEarlierInbox, refreshInbox, showInboxThreads, handleSheetPatch } from './sheetStore.ts'

const response = messages => new Response(JSON.stringify({ messages, nextCursor: '' }), { status: 200 })
test('history recovers replies and ignores stale responses across project switches', async () => {
  const original = globalThis.fetch
  let release
  globalThis.fetch = () => new Promise(resolve => { release = resolve })
  try {
    useSheetStore.setState({ workspaceId: 'a', messages: [] })
    const old = refreshInbox('a')
    useSheetStore.setState({ workspaceId: 'b', messages: [] })
    release(response([{ id: 'private', workspaceId: 'a', createdAt: 1 }]))
    await old
    assert.deepEqual(useSheetStore.getState().messages, [])
    globalThis.fetch = async () => response([{ id: 'reply', workspaceId: 'b', createdAt: 2, status: 'answered', reply: { body: 'saved reply' } }])
    await refreshInbox('b')
    assert.equal(useSheetStore.getState().messages[0].reply.body, 'saved reply')
    let calls = 0
    globalThis.fetch = async () => { calls++; return response([]) }
    handleSheetPatch({ type: 'canvas:message', payload: { id: 'foreign', workspaceId: 'a' } })
    assert.equal(calls, 0)
    assert.equal(useSheetStore.getState().messages.length, 1)
  } finally { globalThis.fetch = original; useSheetStore.setState({ workspaceId: null, messages: [] }) }
})
test('overlapping history requests share one fetch rather than starving slow responses', async () => {
  const original = globalThis.fetch
  const releases = []
  globalThis.fetch = () => new Promise(resolve => releases.push(resolve))
  try {
    useSheetStore.setState({ workspaceId: 'a', messages: [] })
    const first = refreshInbox('a'), second = refreshInbox('a')
    assert.equal(first, second)
    assert.equal(releases.length, 1)
    releases[0](response([{ id: 'm', workspaceId: 'a', createdAt: 1, status: 'answered' }]))
    await second
    await first
    assert.equal(useSheetStore.getState().messages[0].status, 'answered')
  } finally { globalThis.fetch = original; useSheetStore.setState({ workspaceId: null, messages: [] }) }
})

// A project of two conversations: a busy one that fills every newest page, and a quiet one.
const project = () => {
  const turn = (threadId, n, createdAt) => ({ id: `${threadId}-${String(n).padStart(3, '0')}`, workspaceId: 'a', threadId, note: `${threadId} ${n}`, createdAt, status: 'answered' })
  const messages = [turn('quiet', 0, 1), ...Array.from({ length: 130 }, (_, n) => turn('busy', n, 10 + n))]
  const urls = []
  const read = async url => {
    urls.push(url)
    const query = new URL(url).searchParams, thread = query.get('thread'), before = query.get('before'), limit = Number(query.get('limit')) || 50
    let all = messages.filter(message => !thread || message.threadId === thread).reverse()
    if (before) all = all.slice(all.findIndex(message => message.id === before) + 1)
    const page = all.slice(0, limit)
    const conversations = ['busy', 'quiet'].map(id => {
      const own = messages.filter(message => message.threadId === id)
      return { id, note: own[0].note, turns: own.length, startedAt: own[0].createdAt, lastAt: own.at(-1).createdAt, lastId: own.at(-1).id, status: 'answered' }
    })
    return new Response(JSON.stringify({ messages: page, nextCursor: page.length === limit ? page.at(-1).id : '', availableCount: 0, ...(thread || before ? {} : { conversations }) }))
  }
  return { messages, urls, read, turn }
}
const loaded = thread => useSheetStore.getState().messages.filter(message => message.threadId === thread)
const withProject = async run => {
  const original = globalThis.fetch, fixture = project()
  globalThis.fetch = fixture.read
  try {
    useSheetStore.setState({ workspaceId: 'a', messages: [], inboxConversations: [] })
    await run(fixture)
  } finally { globalThis.fetch = original; showInboxThreads('', []); useSheetStore.setState({ workspaceId: null, messages: [], inboxConversations: [] }) }
}
const settled = () => new Promise(resolve => setTimeout(resolve, 20))

test('the list of conversations does not depend on which messages are read', () => withProject(async () => {
  await refreshInbox('a')
  assert.equal(loaded('quiet').length, 0)
  const list = useSheetStore.getState().inboxConversations
  assert.deepEqual(list.map(item => [item.id, item.title, item.startedAt, item.turns]), [['busy', 'busy 0', 10, 130], ['quiet', 'quiet 0', 1, 1]])
  showInboxThreads('a', [{ id: 'busy' }])
  await settled()
  await loadEarlierInbox('a', 'busy')
  assert.equal(loaded('busy').length, 100)
  assert.equal(loaded('quiet').length, 0, 'only the open conversation is read')
  assert.deepEqual(useSheetStore.getState().inboxConversations, list)
}))

test('a conversation on screen keeps what was read of it, sees late replies, and has no gaps', () => withProject(async ({ messages, turn, urls }) => {
  await refreshInbox('a')
  showInboxThreads('a', [{ id: 'busy' }])
  await settled()
  await loadEarlierInbox('a', 'busy')
  // More than a page arrives while the window is not listening, and an old turn is answered.
  for (let n = 130; n < 260; n++) messages.push(turn('busy', n, 10 + n))
  messages.find(message => message.id === 'busy-040').reply = { body: 'Late reply', createdAt: 999 }
  await refreshInbox('a')
  assert.deepEqual(loaded('busy').map(message => message.id), messages.filter(message => message.threadId === 'busy').slice(-loaded('busy').length).map(message => message.id))
  assert.ok(loaded('busy').length >= 230)
  assert.equal(loaded('busy').find(message => message.id === 'busy-040').reply.body, 'Late reply')
  // Once it is off screen only the newest page stays, and refreshing reads one page again.
  showInboxThreads('a', [{ id: 'quiet' }])
  await settled()
  assert.equal(loaded('busy').length, 50)
  assert.equal(loaded('quiet').length, 1)
  showInboxThreads('a', [])
  urls.length = 0
  await refreshInbox('a')
  assert.equal(urls.length, 1)
}))

test('a conversation opened at a match is read to its first message', () => withProject(async () => {
  await refreshInbox('a')
  showInboxThreads('a', [{ id: 'busy', whole: true }])
  await settled()
  assert.equal(loaded('busy').length, 130)
}))

test('a page read before a deletion does not bring the conversation back', () => withProject(async ({ read }) => {
  await refreshInbox('a')
  let release
  globalThis.fetch = async url => { await new Promise(resolve => { release = resolve }); return read(url) }
  const earlier = loadEarlierInbox('a', 'busy')
  handleSheetPatch({ type: 'canvas:conversation-deleted', payload: { workspaceId: 'a', threadId: 'busy' } })
  release()
  await earlier
  assert.equal(loaded('busy').length, 0)
  assert.deepEqual(useSheetStore.getState().inboxConversations.map(item => item.id), ['quiet'])
}))

test('resolved sheet events remove active overlays but preserve recoverable sheet history', () => {
  const sheet = { id: 'design', workspaceId: 'a', revision: 3, name: 'Design' }
  const layer = { sheet, elements: [], annotations: [], planned: [], plannedEdges: [], layouts: [] }
  useSheetStore.setState({ workspaceId: 'a', sheets: [sheet], activeSheetId: sheet.id, visibleSheetIds: [sheet.id], layersById: { [sheet.id]: layer } })
  try {
    handleSheetPatch({ type: 'sheet:upserted', payload: { ...sheet, resolvedAt: 42 } })
    const state = useSheetStore.getState()
    assert.equal(state.activeSheetId, null)
    assert.deepEqual(state.visibleSheetIds, [])
    assert.deepEqual(state.layersById, {})
    assert.equal(state.sheets[0].resolvedAt, 42)
    handleSheetPatch({ type: 'sheet:upserted', payload: sheet })
    assert.equal(useSheetStore.getState().sheets[0].resolvedAt, 42, 'late same-revision event cannot resurrect an archive')
    handleSheetPatch({ type: 'sheet:upserted', payload: { ...sheet, revision: 4 } })
    assert.equal(useSheetStore.getState().sheets[0].resolvedAt, undefined)
    handleSheetPatch({ type: 'sheet:upserted', payload: { ...sheet, resolvedAt: 42 } })
    assert.equal(useSheetStore.getState().sheets[0].revision, 4, 'late resolution must not hide restored revision')
  } finally { useSheetStore.setState({ workspaceId: null, sheets: [], layersById: {}, visibleSheetIds: [], activeSheetId: null }) }
})
