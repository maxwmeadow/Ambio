import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import { remarkArchitectureNames, remarkCodeReferences } from '../../shared/agentMessageFormat.ts'
import { rehypeProsePlugins, remarkProsePlugins } from './markdownMath.ts'

const render = (text, plugins = []) => renderToStaticMarkup(createElement(Markdown, {
  remarkPlugins: [...remarkProsePlugins, ...plugins],
  rehypePlugins: rehypeProsePlugins,
  urlTransform: url => url.startsWith('ambio:') ? url : defaultUrlTransform(url),
}, text))

const formulas = html => [...html.matchAll(/<annotation encoding="application\/x-tex">([^]*?)<\/annotation>/g)]
  .map(match => match[1].trim())

test('renders the Big-O reply and each inline and display delimiter as accessible math', () => {
  const html = render([
    String.raw`Turn $O(\text{hash})$ into $O(1)$ and use \(x_{i+1}\).`,
    '$`\\sqrt{\\$4}`$',
    '$$x^2$$',
    '$$\n\\frac{1}{2}\n$$',
    String.raw`\[\sum_i x_i\]`,
    '```math\n\\alpha + \\beta\n```',
  ].join('\n\n'))
  assert.deepEqual(formulas(html), [
    String.raw`O(\text{hash})`, 'O(1)', 'x_{i+1}', String.raw`\sqrt{\$4}`,
    'x^2', String.raw`\frac{1}{2}`, String.raw`\sum_i x_i`, String.raw`\alpha + \beta`,
  ])
  assert.equal((html.match(/class="katex-display"/g) ?? []).length, 4)
  assert.match(html, /<math[ >]/)
})

test('keeps multiline display math inside its Markdown container', () => {
  const html = render([
    '> \\[',
    '> \\begin{aligned}',
    '> x &= 1 \\\\',
    '> y &= 2',
    '> \\end{aligned}',
    '> \\]',
    '',
    '- Time | **space**',
    '',
    '  $$',
    '  O(n)',
    '  $$',
    '',
    '| Time |',
    '| --- |',
    '| $O(1)$ |',
  ].join('\n'))
  assert.deepEqual(formulas(html), ['\\begin{aligned}\nx &amp;= 1 \\\\\ny &amp;= 2\n\\end{aligned}', 'O(n)', 'O(1)'])
  assert.match(html, /<blockquote>[^]*?class="katex-display"[^]*?<\/blockquote>/)
  assert.match(html, /<li>[^]*?<strong>space<\/strong>[^]*?class="katex-display"[^]*?<\/li>/)
  assert.match(html, /<td><span class="katex">/)
})

test('keeps currency, shell variables, links, code and escaped delimiters literal', () => {
  const html = render([
    'Pay $5 to $10.50 or $5–$10. Add $1.50+$.50. Read $PATH/$HOME and ${SHELL}. Then divide $100/2$.',
    String.raw`An escaped \$x\$ and \\(y\\).`,
    'Keep `$x$`, `\\(x\\)` and [the docs](https://example.com/$x$).',
    'Autolinks <https://example.com/$x$> and https://example.com/$y$.',
    '```sh\necho $PATH $HOME \'\\[x\\]\'\n```',
    '$$partial\nThe next line is still prose.',
  ].join('\n\n'))
  assert.deepEqual(formulas(html), ['100/2'])
  assert.match(html, /Pay \$5 to \$10\.50 or \$5–\$10\. Add \$1\.50\+\$\.50\. Read \$PATH\/\$HOME and \$\{SHELL\}\./)
  assert.match(html, /An escaped \$x\$ and \\\(y\\\)\./)
  assert.match(html, /<code>\$x\$<\/code>, <code>\\\(x\\\)<\/code>/)
  assert.equal((html.match(/href="https:\/\/example\.com\/\$x\$"/g) ?? []).length, 2)
  assert.match(html, /href="https:\/\/example\.com\/\$y\$"/)
  assert.match(html, /<pre><code class="language-sh">echo \$PATH \$HOME &#x27;\\\[x\\\]&#x27;/)
  assert.match(html, /\$\$partial\nThe next line is still prose\./)
})

test('keeps project names and file paths inside math out of reference chips', () => {
  const html = render(String.raw`Routing uses a.py. Model $\text{Routing a.py}$.`, [
    remarkArchitectureNames([{ id: 'routing', name: 'Routing', type: 'system' }]),
    remarkCodeReferences(new Set(['a.py'])),
  ])
  assert.equal((html.match(/href="ambio:/g) ?? []).length, 2)
  assert.deepEqual(formulas(html), [String.raw`\text{Routing a.py}`])
})

test('keeps invalid formulas readable and disables trusted LaTeX commands', () => {
  const html = render(String.raw`$\frac{1$ follows \(\href{https://example.com}{label}\).`)
  assert.match(html, /class="katex-error"[^>]*>\\frac\{1<\/span> follows/)
  assert.doesNotMatch(html, /<a\b/)
})

// The dev server loads micromark's development build, which asserts every
// character is read inside an open token; the build these tests import skips
// those checks, so a parser that breaks them passes here and crashes the app.
test('parses without breaking micromark’s development-build checks', () => {
  const samples = [
    'Turn $O(1)$ here', '$', '$$', '$$x$$', '$$\n\\frac{1}{2}\n$$', '\\(x\\)', '\\[a\nb\\]', '$`x`$',
    'Pay $5 to $10.50 and $1.50+$.50.', '> \\[\n> x\n> \\]', '- a\n\n  $$\n  O(n)\n  $$',
  ]
  const script = fileURLToPath(new URL('./markdownMath.devcheck.mjs', import.meta.url))
  const run = spawnSync(process.execPath, ['--conditions=development', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', script, JSON.stringify(samples)], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stdout + run.stderr)
})
