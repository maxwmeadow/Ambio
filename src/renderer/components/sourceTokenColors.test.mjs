import assert from 'node:assert/strict'
import test from 'node:test'
import { SOURCE_EXTENSIONS } from '../../shared/fileKinds.ts'
import { MAX_HIGHLIGHT_LENGTH, sourceGrammarFor } from './sourceHighlighting.ts'
import { tokenizeSourceColors } from './sourceTokenColors.ts'

const samples = {
  typescript: 'export function run(input: string): string { return input }',
  tsx: 'export const Button = () => <button>{42}</button>',
  javascript: 'export function run(input) { return input }',
  jsx: 'export const Button = () => <button>{42}</button>',
  python: 'def run(value):\n    return f"Value: {value}"',
  go: 'package main\nfunc Run() string { return "ok" }',
  rust: 'pub fn run() -> &\'static str { "ok" }',
  csharp: 'using System;\npublic class Example { public bool Run() => true; }',
  c: 'int run(void) { return 42; }',
  cpp: 'template<typename T> T run(T value) { return value; }',
  ruby: 'def run(value)\n  puts "Value: #{value}"\nend',
  java: 'class Example { String run() { return "ok"; } }',
  css: 'button:hover { color: #f00; }',
  scss: '$accent: red;\nbutton { color: $accent; }',
  sass: '$accent: red\nbutton\n  color: $accent',
  less: '@accent: red;\nbutton { color: @accent; }',
  kotlin: 'fun run(value: String): String = "Value: $value"',
  swift: 'func run() -> String { return "ok" }',
  php: '<?php function run(): string { return "ok"; }',
  scala: 'def run(value: String): String = s"Value: $value"',
  groovy: 'def run(value) { println "Value: $value" }',
  lua: 'local function run(value) return "ok" end',
  shellscript: 'if [ -n "$VALUE" ]; then\n  echo "$VALUE"\nfi',
  elixir: 'defmodule Example do\n  def run(), do: "ok"\nend',
  markdown: '# Heading\n\n**bold** and `code`',
  mdx: '# Heading\n\n<Button>{42}</Button>',
  rst: 'Heading\n=======\n\n**bold** and ``code``',
  asciidoc: '= Heading\n\n*bold* and `code`',
}

test('every indexed source extension has a working shared grammar', async () => {
  const grammars = new Set()
  for (const extension of [...SOURCE_EXTENSIONS, '.md', '.mdx', '.rst', '.adoc']) {
    const grammar = sourceGrammarFor(`src/File${extension.toUpperCase()}`)
    assert.ok(grammar, extension)
    grammars.add(grammar)
  }
  assert.deepEqual(grammars, new Set(Object.keys(samples)))
  for (const grammar of grammars) {
    const result = await tokenizeSourceColors(samples[grammar], grammar)
    assert.ok(result.styles.length > 1, grammar)
    assert.ok(result.ranges.length > 0, grammar)
  }
  assert.equal(sourceGrammarFor('notes.txt', 'text'), null)
  assert.equal(sourceGrammarFor('Guide.mdx', 'markdown'), 'mdx')
  assert.equal(sourceGrammarFor('script', 'bash'), 'shellscript')
})

function styleAt({ ranges, styles }, position) {
  for (let index = 0; index < ranges.length; index += 3) {
    if (ranges[index] <= position && position < ranges[index + 1]) return styles[ranges[index + 2]]
  }
  return ''
}

test('C# keeps the richer token roles and bracket colors follow code depth', async () => {
  const source = [
    '// 😀 {[( this is a comment',
    'using System.Collections.Generic;',
    'public class StorageFilter {',
    '    public HashSet<ItemCategory> AllowedCategories = new HashSet<ItemCategory>();',
    '    public bool Allows(ItemDefinition item) {',
    '        var name = "{[( ignore string brackets";',
    '        if (AllowedCategories.Contains(item.Category)) return true;',
    '        return false;',
    '    }',
    '}',
  ].join('\r\n')
  // Each line has a 100 ms tokenizing budget; on a slow CI runner the cold
  // grammar's first pass can run out of it, so compile it once first.
  await tokenizeSourceColors(source, 'csharp')
  const colors = await tokenizeSourceColors(source, 'csharp')
  const at = (word, offset = 0) => styleAt(colors, source.indexOf(word) + offset)
  assert.equal(at('using'), 'color:#C586C0')
  assert.equal(at('HashSet'), 'color:#4EC9B0')
  assert.equal(at('Allows'), 'color:#DCDCAA')
  assert.equal(at('Contains'), 'color:#DCDCAA')
  assert.equal(at('AllowedCategories'), 'color:#9CDCFE')
  assert.equal(at('class StorageFilter {', 'class StorageFilter '.length), 'color:#FFD700')
  assert.equal(at('item) {', 'item) '.length), 'color:#DA70D6')
  assert.equal(at('if (', 3), 'color:#179FFF')
  assert.equal(at('Category))', 'Category)'.length), 'color:#179FFF')
  assert.equal(at('// 😀 {', '// 😀 '.length), 'color:#6A9955')
  assert.equal(at('"{[(', 1), 'color:#CE9178')
})

test('multiline syntax survives blank lines and oversized files use the fallback', async () => {
  const source = '/*\n\n  { comment }\n*/\nexport const run = () => ({ value: 1 })'
  const colors = await tokenizeSourceColors(source, 'typescript')
  assert.equal(styleAt(colors, source.indexOf('{ comment')), 'color:#6A9955')
  assert.equal(styleAt(colors, source.indexOf('({ value')), 'color:#FFD700')
  assert.equal(styleAt(colors, source.indexOf('{ value')), 'color:#DA70D6')
  assert.equal(await tokenizeSourceColors('x'.repeat(MAX_HIGHLIGHT_LENGTH + 1), 'typescript'), null)
})
