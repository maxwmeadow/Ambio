import assert from 'node:assert/strict'
import test from 'node:test'
import { documentImagePath, isSafeHref, parseInline, parseMarkdown } from './markdown.ts'

const text = nodes => nodes.map(function flatten(node) {
  if (node.kind === 'text' || node.kind === 'code') return node.value
  return node.children ? node.children.map(flatten).join('') : ''
}).join('')

test('headings carry their level and their text', () => {
  const [block] = parseMarkdown('### Capture Guide')
  assert.equal(block.kind, 'heading')
  assert.equal(block.level, 3)
  assert.equal(text(block.children), 'Capture Guide')
})

test('a fenced block keeps its language and its exact body', () => {
  const [block] = parseMarkdown('```python\nx = 1\n\ny = 2\n```')
  assert.equal(block.kind, 'codeblock')
  assert.equal(block.language, 'python')
  assert.equal(block.value, 'x = 1\n\ny = 2')
})

// Everything inside a fence is literal, or documentation about markdown
// silently reformats itself.
test('markdown syntax inside a fence is not interpreted', () => {
  const [block] = parseMarkdown('```\n# not a heading\n- not a list\n```')
  assert.equal(block.kind, 'codeblock')
  assert.equal(block.value, '# not a heading\n- not a list')
})

test('bullet and ordered lists are distinguished', () => {
  const [bullets] = parseMarkdown('- one\n- two')
  assert.equal(bullets.kind, 'list')
  assert.equal(bullets.ordered, false)
  assert.deepEqual(bullets.items.map(text), ['one', 'two'])

  const [ordered] = parseMarkdown('1. first\n2. second')
  assert.equal(ordered.ordered, true)
  assert.deepEqual(ordered.items.map(text), ['first', 'second'])
})

test('paragraph lines join instead of becoming separate blocks', () => {
  const blocks = parseMarkdown('one line\nsecond line\n\nnew paragraph')
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].kind, 'paragraph')
  assert.equal(text(blocks[1].children), 'new paragraph')
})

test('a blockquote parses its contents as markdown', () => {
  const [quote] = parseMarkdown('> ## inside\n> text')
  assert.equal(quote.kind, 'quote')
  assert.equal(quote.children[0].kind, 'heading')
})

test('a table needs its divider row to be a table', () => {
  const [table] = parseMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |')
  assert.equal(table.kind, 'table')
  assert.deepEqual(table.header.map(text), ['a', 'b'])
  assert.deepEqual(table.rows[0].map(text), ['1', '2'])

  const [notTable] = parseMarkdown('| a | b |\njust text')
  assert.equal(notTable.kind, 'paragraph')
})

test('rules are recognised in every common spelling', () => {
  for (const source of ['---', '***', '___', '- - -']) {
    assert.equal(parseMarkdown(source)[0].kind, 'rule', source)
  }
})

// ── Inline ──────────────────────────────────────────────────────────────────

test('code spans win over every other marker', () => {
  const nodes = parseInline('use `**not bold**` here')
  assert.equal(nodes[1].kind, 'code')
  assert.equal(nodes[1].value, '**not bold**')
})

test('bold, italic and strikethrough nest', () => {
  const [strong] = parseInline('**bold _and italic_**')
  assert.equal(strong.kind, 'strong')
  assert.ok(strong.children.some(child => child.kind === 'em'))
  assert.equal(parseInline('~~gone~~')[0].kind, 'strike')
})

test('links keep their href and their label', () => {
  const [link] = parseInline('[Ambio](https://example.com)')
  assert.equal(link.kind, 'link')
  assert.equal(link.href, 'https://example.com')
  assert.equal(text(link.children), 'Ambio')
})

test('images keep their alt text and source', () => {
  const nodes = parseInline('![a diagram](./docs/x.png "title")')
  assert.deepEqual(nodes, [{ kind: 'image', alt: 'a diagram', src: './docs/x.png' }])
})

test('document images resolve inside the project and nowhere else', () => {
  const root = 'C:\\repo'
  assert.equal(documentImagePath(root, 'README.md', 'docs/arch.png'), 'C:\\repo/docs/arch.png')
  assert.equal(documentImagePath(root, 'docs\\guide.md', './img/a%20b.png?raw=true'), 'C:\\repo/docs/img/a b.png')
  assert.equal(documentImagePath(root, 'docs/guide.md', '../logo.svg'), 'C:\\repo/logo.svg')
  assert.equal(documentImagePath(root, 'docs/guide.md', '/assets/x.png'), 'C:\\repo/assets/x.png')
  assert.equal(documentImagePath(root, 'README.md', '../outside.png'), null)
  assert.equal(documentImagePath(root, 'README.md', 'https://img.shields.io/badge.svg'), null)
  assert.equal(documentImagePath(root, 'README.md', 'C:/elsewhere/x.png'), null)
  assert.equal(documentImagePath(root, 'README.md', '//cdn.example.com/x.png'), null)
})

// A README is untrusted repository content rendered inside Electron.
test('only http, https and anchors are followable', () => {
  assert.equal(isSafeHref('https://example.com'), true)
  assert.equal(isSafeHref('http://example.com'), true)
  assert.equal(isSafeHref('#section'), true)
  assert.equal(isSafeHref('javascript:alert(1)'), false)
  assert.equal(isSafeHref('file:///etc/passwd'), false)
  assert.equal(isSafeHref('  JavaScript:alert(1)'), false)
})

test('unmatched markers survive as literal text', () => {
  assert.equal(text(parseInline('2 * 3 * 4')), '2 * 3 * 4')
  assert.equal(text(parseInline('a_b_c_d')).length > 0, true)
})

test('an empty document produces no blocks and does not hang', () => {
  assert.deepEqual(parseMarkdown(''), [])
  assert.deepEqual(parseMarkdown('\n\n   \n'), [])
})

test('an HTML comment is left out, and the text around it stays', () => {
  const blocks = parseMarkdown([
    '# Rules',
    '<!-- ambio:draw-first:v1 sha256=abc -->',
    '## Draw first',
    'Read the code.',
    '<!-- /ambio:draw-first -->',
    '',
    '<!--',
    'a note to maintainers',
    '',
    'over a blank line',
    '--> and then prose',
    '',
    'Before <!-- aside --> after.',
  ].join('\n'))
  assert.deepEqual(blocks.map(block => block.kind), ['heading', 'heading', 'paragraph', 'paragraph', 'paragraph'])
  assert.equal(text(blocks[2].children), 'Read the code.')
  assert.equal(text(blocks[3].children), ' and then prose')
  assert.equal(text(blocks[4].children), 'Before  after.')
  assert.deepEqual(parseMarkdown('<!-- only a comment -->'), [])
  assert.deepEqual(parseMarkdown('text\n<!-- trailing -->').map(block => text(block.children)), ['text'])
})

test('a comment inside code, or one that never closes, is text', () => {
  const fenced = parseMarkdown('```html\n<!-- kept -->\n```')
  assert.deepEqual(fenced, [{ kind: 'codeblock', language: 'html', value: '<!-- kept -->' }])
  assert.deepEqual(parseInline('use `<!-- x -->` here'), [
    { kind: 'text', value: 'use ' }, { kind: 'code', value: '<!-- x -->' }, { kind: 'text', value: ' here' },
  ])
  const open = parseMarkdown('<!-- never closed\n\nStill here.')
  assert.deepEqual(open.map(block => text(block.children)), ['<!-- never closed', 'Still here.'])
})
