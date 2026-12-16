import assert from 'node:assert/strict'
import test from 'node:test'
import { addressToUrl, isBrowsableUrl, isLocalUrl, webLinksIn } from './browser.ts'

test('the address bar loads URLs, local dev servers and host names, and searches the rest', () => {
  assert.equal(addressToUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1')
  assert.equal(addressToUrl('  http://example.com  '), 'http://example.com/')
  assert.equal(addressToUrl('example.com'), 'https://example.com/')
  assert.equal(addressToUrl('docs.example.co.uk/path#top'), 'https://docs.example.co.uk/path#top')
  assert.equal(addressToUrl('localhost:5173'), 'http://localhost:5173/')
  assert.equal(addressToUrl('localhost'), 'http://localhost/')
  assert.equal(addressToUrl('127.0.0.1:8080/api'), 'http://127.0.0.1:8080/api')
  assert.equal(addressToUrl('app.localhost:3000'), 'http://app.localhost:3000/')
  assert.equal(addressToUrl('192.168.1.20:3000'), 'http://192.168.1.20:3000/')
  assert.equal(addressToUrl('5173'), 'http://localhost:5173/')
  assert.equal(addressToUrl('about:blank'), 'about:blank')
  assert.equal(addressToUrl('react flow edges'), 'https://www.google.com/search?q=react%20flow%20edges')
  assert.equal(addressToUrl('1.5'), 'https://www.google.com/search?q=1.5')
  assert.equal(addressToUrl('99999'), 'https://www.google.com/search?q=99999')
  assert.equal(addressToUrl('   '), null)
})

test('only web pages are browsable', () => {
  // Other schemes typed into the address bar become a search, never a load.
  assert.match(addressToUrl('javascript:alert(1)'), /^https:\/\/www\.google\.com\/search/)
  assert.match(addressToUrl('file:///C:/secrets.txt'), /^https:\/\/www\.google\.com\/search/)
  assert.equal(isBrowsableUrl('https://example.com'), true)
  assert.equal(isBrowsableUrl('http://localhost:3000'), true)
  assert.equal(isBrowsableUrl('about:blank'), true)
  assert.equal(isBrowsableUrl('file:///C:/Windows'), false)
  assert.equal(isBrowsableUrl('javascript:alert(1)'), false)
  assert.equal(isBrowsableUrl('not a url'), false)
})

test('local pages open in the panel; the rest of the web goes to the default browser', () => {
  for (const url of ['http://localhost:5173/', 'https://localhost', 'http://127.0.0.1:8080/x', 'http://[::1]:3000/', 'http://0.0.0.0:4000',
    'http://app.localhost:3000', 'http://printer.local', 'https://api.test/', 'http://192.168.1.20:3000', 'http://10.0.0.5', 'http://172.20.1.1']) {
    assert.equal(isLocalUrl(url), true, url)
  }
  for (const url of ['https://example.com', 'https://localhost.example.com', 'http://172.32.0.1', 'http://11.0.0.1', 'file:///C:/x', 'javascript:alert(1)', 'nonsense']) {
    assert.equal(isLocalUrl(url), false, url)
  }
})

test('the terminal finds the addresses dev servers print', () => {
  assert.deepEqual(webLinksIn('  ➜  Local:   http://localhost:5173/'), [{ url: 'http://localhost:5173/', start: 14, end: 36 }])
  assert.deepEqual(webLinksIn('Ready on http://127.0.0.1:3000.').map(link => link.url), ['http://127.0.0.1:3000'])
  assert.deepEqual(webLinksIn('(see https://example.com/docs)').map(link => link.url), ['https://example.com/docs'])
  assert.deepEqual(webLinksIn('https://en.wikipedia.org/wiki/Foo_(bar), next').map(link => link.url), ['https://en.wikipedia.org/wiki/Foo_(bar)'])
  assert.deepEqual(webLinksIn('a http://a.test b https://b.test/x?y=1').map(link => link.url), ['http://a.test', 'https://b.test/x?y=1'])
  assert.deepEqual(webLinksIn('no links here, not even ftp://x'), [])
})
