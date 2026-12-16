import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import { documentRehypePlugins, documentRemarkPlugins, documentTarget, headingSlug, isWebHref, lineFragment } from './markdown.ts'

// The pipeline as the reader runs it, without the reader's own components:
// what reaches React after parsing, HTML and the allowlist.
const render = text => renderToStaticMarkup(createElement(Markdown, {
  remarkPlugins: documentRemarkPlugins,
  rehypePlugins: documentRehypePlugins,
}, text))

test('nested lists, task lists and numbered lists that start late', () => {
  const html = render('- one\n  - inner\n- [x] done\n- [ ] open\n\n3. three\n4. four')
  assert.match(html, /<li>one\n?<ul>\n?<li>inner<\/li>/)
  assert.match(html, /<input type="checkbox" disabled="" checked=""\/> ?done/)
  assert.match(html, /<ol start="3">/)
})

test('code blocks inside list items stay code', () => {
  const html = render('1. Install:\n\n   ```sh\n   npm install\n   ```')
  assert.match(html, /<li>[\s\S]*<pre><code class="language-sh">npm install\n<\/code><\/pre>/)
})

test('reference links, autolinks and bare URLs are links', () => {
  const html = render('See [the guide][g], <https://a.example> and https://b.example.\n\n[g]: docs/GUIDE.md')
  assert.match(html, /<a href="docs\/GUIDE.md">the guide<\/a>/)
  assert.match(html, /<a href="https:\/\/a.example">/)
  assert.match(html, /<a href="https:\/\/b.example">/)
})

test('hard breaks, setext headings, indented code, escapes and table alignment', () => {
  const html = render('Title\n=====\n\nline one  \nline two\\\nline three\n\n    indented code\n\n\\*not emphasis\\*\n\n| a | b |\n|:-:|--:|\n| 1 | 2 |')
  assert.match(html, /<h1 id="user-content-title">Title<\/h1>/)
  assert.equal(html.match(/<br\/>/g)?.length, 2)
  assert.match(html, /<pre><code>indented code\n<\/code><\/pre>/)
  assert.match(html, /\*not emphasis\*/)
  assert.match(html, /<th style="text-align:center">a<\/th>/)
  assert.match(html, /<td style="text-align:right">2<\/td>/)
})

test('a badge inside a link keeps both', () => {
  const html = render('[![build](https://img.example/badge.svg)](https://ci.example)')
  assert.match(html, /<a href="https:\/\/ci.example"><img src="https:\/\/img.example\/badge.svg" alt="build"\/><\/a>/)
})

test('README HTML renders: centred logos, details, kbd, sub and sup', () => {
  const html = render([
    '<p align="center">',
    '  <img src="docs/logo.png" width="120" alt="Logo">',
    '</p>',
    '',
    '<details>',
    '<summary>More</summary>',
    '',
    'Hidden **markdown** inside.',
    '',
    '</details>',
    '',
    'Press <kbd>Ctrl</kbd>+<kbd>C</kbd>, H<sub>2</sub>O, x<sup>2</sup><br>next',
  ].join('\n'))
  assert.match(html, /<p align="center">\s*<img src="docs\/logo.png" alt="Logo" width="120"\/>\s*<\/p>/)
  assert.match(html, /<details>\s*<summary>More<\/summary>\s*<p>Hidden <strong>markdown<\/strong> inside.<\/p>\s*<\/details>/)
  assert.match(html, /<kbd>Ctrl<\/kbd>\+<kbd>C<\/kbd>, H<sub>2<\/sub>O, x<sup>2<\/sup><br\/>next/)
})

// A README is untrusted repository content rendered inside Electron.
test('scripts, handlers, styles, frames and comments never reach the page', () => {
  const html = render([
    '<script>alert(1)</script>',
    '<img src="x.png" onerror="alert(2)" style="position:fixed">',
    '<iframe src="https://evil.example"></iframe>',
    '<a href="javascript:alert(3)">click</a>',
    '<div onclick="alert(4)"><custom-tag>kept words</custom-tag></div>',
    '<!-- agent rules -->',
    '<form><input type="text" value="x"><button>go</button></form>',
  ].join('\n\n'))
  assert.doesNotMatch(html, /script|onerror|onclick|style=|iframe|javascript:|agent rules|<form|type="text"|<button|custom-tag/i)
  assert.match(html, /<img src="x.png"\/>/)
  assert.match(html, /<div>kept words<\/div>/)
})

test('ids from a document are prefixed so they cannot clash with the app', () => {
  const html = render('<a name="top"></a>\n\n<h2 id="install">Install</h2>\n\n## Setup & Run\n\n## Setup & Run')
  assert.match(html, /<a id="user-content-top">/)
  assert.match(html, /<h2 id="user-content-install">/)
  assert.match(html, /<h2 id="user-content-setup--run">/)
  assert.match(html, /<h2 id="user-content-setup--run-1">/)
})

test('footnotes link both ways', () => {
  const html = render('Claim.[^1]\n\n[^1]: Source.')
  assert.match(html, /<sup><a href="#user-content-fn-1" id="user-content-fnref-1"[^>]*>1<\/a><\/sup>/)
  assert.match(html, /<li id="user-content-fn-1">/)
  assert.match(html, /<section[^>]*data-footnotes/)
})

test('GitHub alerts become callouts and plain quotes stay quotes', () => {
  const html = render('> [!WARNING]\n> Back up first.\n\n> Just a quote.')
  assert.match(html, /<blockquote data-alert="warning">\s*<p>Back up first.<\/p>\s*<\/blockquote>/)
  assert.match(html, /<blockquote>\s*<p>Just a quote.<\/p>/)
})

test('emoji shortcodes become emoji, emoticons stay as written', () => {
  const html = render('Ship it :rocket: :-)')
  assert.match(html, /Ship it 🚀 :-\)/)
})

test('math renders through KaTeX', () => {
  assert.match(render('Energy: $E = mc^2$'), /class="katex"/)
})

test('heading anchors follow GitHub', () => {
  assert.equal(headingSlug('Getting Started!'), 'getting-started')
  assert.equal(headingSlug('API: v2.0 (beta)'), 'api-v20-beta')
  assert.equal(headingSlug('Ünïcode héading'), 'ünïcode-héading')
})

test('document links resolve inside the project and nowhere else', () => {
  const root = 'C:\\repo'
  assert.deepEqual(documentTarget(root, 'README.md', 'docs/arch.png'), { relPath: 'docs/arch.png', absolute: 'C:\\repo/docs/arch.png', fragment: '' })
  assert.deepEqual(documentTarget(root, 'docs\\guide.md', './img/a%20b.png?raw=true'), { relPath: 'docs/img/a b.png', absolute: 'C:\\repo/docs/img/a b.png', fragment: '' })
  assert.equal(documentTarget(root, 'docs/guide.md', '../src/app.ts#L10-L20').relPath, 'src/app.ts')
  assert.equal(documentTarget(root, 'docs/guide.md', '../src/app.ts#L10-L20').fragment, 'L10-L20')
  assert.equal(documentTarget(root, 'docs/guide.md', '/CONTRIBUTING.md#setup').relPath, 'CONTRIBUTING.md')
  assert.equal(documentTarget(root, 'README.md', '#install'), null)
  assert.equal(documentTarget(root, 'README.md', '../outside.png'), null)
  assert.equal(documentTarget(root, 'README.md', 'https://img.shields.io/badge.svg'), null)
  assert.equal(documentTarget(root, 'README.md', 'mailto:a@b.example'), null)
  assert.equal(documentTarget(root, 'README.md', 'C:/elsewhere/x.png'), null)
  assert.equal(documentTarget(root, 'README.md', '//cdn.example.com/x.png'), null)
})

test('GitHub line anchors become lines', () => {
  assert.deepEqual(lineFragment('L12'), { line: 12, endLine: undefined })
  assert.deepEqual(lineFragment('L12-L20'), { line: 12, endLine: 20 })
  assert.equal(lineFragment('setup'), null)
})

test('only web and mail links leave Ambio', () => {
  assert.equal(isWebHref('https://example.com'), true)
  assert.equal(isWebHref('mailto:a@b.example'), true)
  assert.equal(isWebHref('docs/x.md'), false)
  assert.equal(isWebHref('javascript:alert(1)'), false)
})
