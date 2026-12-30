import assert from 'node:assert/strict'
import test from 'node:test'
import { markWords, newsItem, projectMarks, systemNotice } from './projectNews.ts'

const summary = { id: 'chat:c1', workspaceId: 'radial', title: 'Mine ore', client: 'codex', status: 'idle', createdAt: 0, updatedAt: 0 }

test('news names the conversation as the desktop does, and says what happened', () => {
  const item = more => newsItem({ id: 't', at: 5, kind: 'finished', summary, ...more }, 'Radial')
  assert.deepEqual(item({ answer: 'All **done**.' }), { id: 't', at: 5, kind: 'finished', workspaceId: 'radial', project: 'Radial', threadId: 'c1', title: 'Mine ore', agent: 'codex', text: 'Codex finished.', reply: 'All done.' })
  assert.equal(item({}).reply, undefined)
  assert.equal(item({ kind: 'failed' }).text, 'Codex couldn’t finish.')
  assert.equal(item({ kind: 'failed', failure: { class: 'usage_limit', message: '', retryable: true } }).text, 'Codex ran out of usage.')
  assert.equal(item({ kind: 'waiting', request: { kind: 'permission', title: 'Run npm test' } }).text, 'Codex needs your approval: Run npm test')
})

test('each other project counts its conversations, and the open one tells its own', () => {
  const at = (workspaceId, threadId, id = threadId) => ({ workspaceId, threadId, id })
  const marks = projectMarks([at('a', '1'), at('a', '1', 'second'), at('open', '9')], [at('a', '2'), at('b', '3')], 'open')
  assert.deepEqual([...marks], [['a', { waiting: 1, ended: 1 }], ['b', { waiting: 0, ended: 1 }]])
  assert.equal(markWords(marks.get('a')), '1 needs you, 1 finished')
  assert.equal(markWords({ waiting: 2, ended: 0 }), '2 need you')
})

test('a system notification says who and what, then the conversation, then its words', () => {
  const notice = (more, open = 'radial') => systemNotice(newsItem({ id: 't', at: 5, kind: 'finished', summary: { ...summary, client: 'antigravity-cli' }, ...more }, 'Project Radial'), open)
  const reply = 'Merged `feature/wildlife` (`04954be`), added the **five** new wild animal species and their carcasses, generated the placeholder sprite sheets and prepared the next batch for review.\n\nMore.'
  assert.deepEqual(notice({ answer: reply }), {
    title: 'Antigravity finished', tag: 'project-news:radial:c1', workspaceId: 'radial', threadId: 'c1',
    body: 'Mine ore\nMerged feature/wildlife (04954be), added the five new wild animal species and their carcasses, generated the placeholder sprite sheets and…',
  })
  assert.equal(notice({}).body, 'Mine ore')
  assert.equal(notice({}, 'other').body, 'Project Radial: Mine ore')
  assert.equal(notice({ kind: 'failed' }).title, 'Antigravity couldn’t finish')
  const asks = notice({ kind: 'waiting', request: { kind: 'permission', title: 'Run npm test' } })
  assert.deepEqual([asks.title, asks.body], ['Antigravity needs your approval', 'Mine ore\nRun npm test'])
  assert.deepEqual([notice({ kind: 'waiting', request: { kind: 'question', title: '' } }).title], ['Antigravity has a question'])
})
