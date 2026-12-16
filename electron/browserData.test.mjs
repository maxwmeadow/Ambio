import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { BrowserData, stepZoom, uniqueDownloadPath } from './browserData.ts'

const day = 86_400_000

function data(now = { value: 100 * day }) {
  const folder = mkdtempSync(path.join(tmpdir(), 'ambio-browser-data-'))
  const file = path.join(folder, 'browser.json')
  return { store: new BrowserData(file, () => now.value), file, now, done: () => rmSync(folder, { recursive: true, force: true }) }
}

test('address suggestions put addresses that start with the text first, then title words', () => {
  const { store, done } = data()
  store.visit('https://react.dev/learn', 'Quick Start - React')
  store.visit('https://github.com/xyflow/xyflow', 'React Flow on GitHub')
  store.visit('http://localhost:5173/', 'Ambio dev')
  store.visit('https://example.com/docs/reactivity', 'Docs')
  assert.deepEqual(store.suggest('rea').map(item => item.url),
    ['https://react.dev/learn', 'https://github.com/xyflow/xyflow', 'https://example.com/docs/reactivity'])
  assert.deepEqual(store.suggest('local').map(item => item.url), ['http://localhost:5173/'])
  assert.deepEqual(store.suggest('nothing'), [])
  done()
})

test('pages visited often and recently rank higher, and empty text lists recent pages', () => {
  const { store, now, done } = data()
  store.visit('https://docs.one.test/', 'One')
  now.value += 30 * day
  store.visit('https://docs.two.test/', 'Two')
  assert.equal(store.suggest('docs')[0].url, 'https://docs.two.test/')
  for (let i = 0; i < 20; i++) store.visit('https://docs.one.test/', 'One')
  assert.equal(store.suggest('docs')[0].url, 'https://docs.one.test/')
  assert.equal(store.suggest('', 1).length, 1)
  store.title('https://docs.two.test/', 'Two, renamed')
  assert.equal(store.suggest('renamed')[0].title, 'Two, renamed')
  store.visit('file:///C:/secret.txt', 'never kept')
  assert.equal(store.suggest('secret').length, 0)
  done()
})

test('history and zoom survive a restart and clear together', () => {
  const { store, file, done } = data()
  store.visit('https://example.com/a', 'A')
  store.setZoom('https://example.com/a', 1.25)
  store.setZoom('http://localhost:3000/', 0.9)
  store.flush()
  const again = new BrowserData(file)
  assert.equal(again.zoomFor('https://example.com/other'), 1.25)
  assert.equal(again.zoomFor('http://localhost:3000/x'), 0.9)
  assert.equal(again.zoomFor('http://localhost:4000/'), 1)
  assert.equal(again.suggest('example')[0].title, 'A')
  again.clear(); again.flush()
  const cleared = new BrowserData(file)
  assert.equal(cleared.suggest('').length, 0)
  assert.equal(cleared.zoomFor('https://example.com/'), 1)
  done()
})

test('zoom steps like a browser and stops at its limits', () => {
  assert.equal(stepZoom(1, 'in'), 1.1)
  assert.equal(stepZoom(1.1, 'out'), 1)
  assert.equal(stepZoom(1, 'out'), 0.9)
  assert.equal(stepZoom(1.05, 'in'), 1.1)
  assert.equal(stepZoom(5, 'in'), 5)
  assert.equal(stepZoom(0.25, 'out'), 0.25)
  assert.equal(stepZoom(2.5, 'reset'), 1)
})

test('downloads never overwrite a file and keep to the Downloads folder', () => {
  const taken = new Set([path.join('D', 'report.pdf'), path.join('D', 'report (1).pdf')])
  const exists = file => taken.has(file)
  assert.equal(uniqueDownloadPath('D', 'report.pdf', exists), path.join('D', 'report (2).pdf'))
  assert.equal(uniqueDownloadPath('D', 'notes.txt', exists), path.join('D', 'notes.txt'))
  assert.equal(uniqueDownloadPath('D', '../../escape.sh', exists), path.join('D', 'escape.sh'))
  assert.equal(uniqueDownloadPath('D', 'a<b>:c?.zip', exists), path.join('D', 'a_b__c_.zip'))
  assert.equal(uniqueDownloadPath('D', '', exists), path.join('D', 'download'))
})
