import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BrowserPages } from './browserPages.ts'

test('an HTML file gets its folder\'s address, which serves only that folder', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-pages-'))
  const folder = path.join(root, 'out')
  fs.mkdirSync(path.join(folder, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'chart.html'), '<script src="assets/app.js"></script>')
  fs.writeFileSync(path.join(folder, 'assets', 'app.js'), 'run()')
  fs.writeFileSync(path.join(root, 'secret.txt'), 'no')
  const pages = new BrowserPages()
  const address = pages.address(path.join(folder, 'chart.html'))
  assert.match(address, /^ambio-page:\/\/[0-9a-f]{24}\/chart\.html$/)
  assert.equal(pages.address(path.join(folder, 'chart.html')), address, 'one address per folder')
  const base = address.replace(/chart\.html$/, '')

  const page = pages.respond(address)
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8')
  const script = pages.respond(`${base}assets/app.js`)
  assert.equal(await script.text(), 'run()')
  assert.equal(script.headers.get('content-type'), 'text/javascript; charset=utf-8')

  assert.equal(pages.respond(`${base}..%2Fsecret.txt`).status, 403)
  assert.equal(pages.respond(`${base}assets/..%2F..%2Fsecret.txt`).status, 403)
  assert.equal(pages.respond(`${base}missing.css`).status, 404)
  assert.equal(pages.respond('ambio-page://000000000000000000000000/chart.html').status, 404)
  assert.throws(() => pages.address(path.join(root, 'secret.txt')), /Only \.html files/)
  assert.throws(() => pages.address(path.join(folder, 'gone.html')), /not on this computer/)
  fs.rmSync(root, { recursive: true, force: true })
})
