// Renders Markdown through markdownMath under micromark's development build,
// which asserts that every character is read inside an open token. The dev
// server loads that build; the unit tests import the production one, which
// skips the checks. Run by markdownMath.test.mjs with --conditions=development.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import { rehypeProsePlugins, remarkProsePlugins } from './markdownMath.ts'

const samples = JSON.parse(process.argv[2] ?? '[]')
const alphabet = ['$', '$$', '\\', '(', ')', '[', ']', '`', 'x', ' ', '\n', '\r\n', '.', '1', '{', '}', '> ', '- ', '|', '*', '_']
let seed = 7
const rand = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
for (let i = 0; i < 4000; i++) {
  let text = ''
  for (let j = 0, length = 1 + rand(14); j < length; j++) text += alphabet[rand(alphabet.length)]
  samples.push(text)
}
for (const text of samples) {
  try {
    renderToStaticMarkup(createElement(Markdown, { remarkPlugins: remarkProsePlugins, rehypePlugins: rehypeProsePlugins }, text))
  } catch (error) {
    console.log(`${JSON.stringify(text)}: ${error.message}`)
    process.exit(1)
  }
}
