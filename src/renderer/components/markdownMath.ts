import { mathFromMarkdown } from 'mdast-util-math'
import { math } from 'micromark-extension-math'
import { codes } from 'micromark-util-symbol'
import type { Code, Construct, Extension, State } from 'micromark-util-types'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import type {} from 'remark-parse'
import type { Plugin, PluggableList } from 'unified'

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    ambioMath: 'ambioMath'
    ambioMathLineEnding: 'ambioMathLineEnding'
    ambioMathMarker: 'ambioMathMarker'
    ambioMathValue: 'ambioMathValue'
    ambioMathProbe: 'ambioMathProbe'
  }
}

const delimiters = [
  { open: '$`', close: '`$', display: false },
  { open: '$$', close: '$$', display: true },
  { open: '$', close: '$', display: false },
  { open: '\\(', close: '\\)', display: false },
  { open: '\\[', close: '\\]', display: true },
]

const isLineEnding = (code: Code) => code === codes.lineFeed || code === codes.carriageReturn || code === codes.carriageReturnLineFeed
const isSpace = (code: Code) => code === codes.space || code === codes.horizontalTab || code === codes.virtualSpace
const isWord = (code: Code) => code !== null && code >= 0 && /[\p{L}\p{N}_]/u.test(String.fromCharCode(code))
const markdownLink = /\[[^\]]+\][([]|https?:\/\/|www\./i
// micromark only consumes inside an open token; its development build (which
// the dev server loads) asserts it. Every lookahead below therefore wraps what
// it reads in a throwaway probe token.
const decimalAmount: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    return code => {
      if (code !== codes.dot) return nok(code)
      effects.enter('ambioMathProbe')
      effects.consume(code)
      return digit => {
        if (digit === null || digit < codes.digit0 || digit > codes.digit9) return nok(digit)
        effects.exit('ambioMathProbe')
        return ok(digit)
      }
    }
  },
}

// Parse delimiters as Markdown syntax so fenced and inline code, link targets,
// and escapes retain their normal precedence. Only single dollars are ambiguous.
function textMath({ open, close, display }: typeof delimiters[number]): Construct {
  const singleDollar = open === '$'
  return {
    tokenize(effects, ok, nok) {
      const context = this
      const tokenType = 'ambioMath'
      let bodyStart = context.now()
      // The formula's characters sit in a value token, which line endings and
      // the closing marker interrupt.
      let inValue = false
      const openValue = () => { if (!inValue) { effects.enter('ambioMathValue'); inValue = true } }
      const closeValue = () => { if (inValue) { effects.exit('ambioMathValue'); inValue = false } }

      function sequence(value: string, next: State, fail: State, consume = effects.consume): State {
        let index = 0
        const read: State = code => {
          if (index === value.length) return next(code)
          if (code !== value.charCodeAt(index)) return fail(code)
          index++
          consume(code)
          return read
        }
        return read
      }

      const lookForClose: Construct = {
        partial: true,
        tokenize: (lookahead, yes, no) => code => {
          lookahead.enter('ambioMathProbe')
          return sequence(close, after => { lookahead.exit('ambioMathProbe'); return yes(after) }, no, lookahead.consume)(code)
        },
      }

      const readBody: State = code => {
        if (code === null) return nok(code)
        if (isLineEnding(code)) {
          if (!display) return nok(code)
          closeValue()
          effects.enter('ambioMathLineEnding')
          effects.consume(code)
          effects.exit('ambioMathLineEnding')
          return readBody
        }
        if (singleDollar && code === codes.graveAccent) return nok(code)
        if (code === close.charCodeAt(0)) return effects.check(lookForClose, finishBody, readCharacter)(code)
        return readCharacter(code)
      }

      const readCharacter: State = code => {
        openValue()
        effects.consume(code)
        return code === codes.backslash ? readEscaped : readBody
      }

      const readEscaped: State = code => {
        if (code === null || isLineEnding(code)) return readBody(code)
        effects.consume(code)
        return readBody
      }

      const finishBody: State = code => {
        const value = context.sliceSerialize({ start: bodyStart, end: context.now() })
        if (!value.trim()) return nok(code)
        if (singleDollar && (/\s$/u.test(value) || markdownLink.test(value))) return nok(code)
        closeValue()
        effects.enter('ambioMathMarker')
        return sequence(close, finish, nok)(code)
      }

      const finish: State = code => {
        if (singleDollar) {
          // The second $ may begin another price or shell variable.
          if (isWord(code) || code === codes.leftCurlyBrace || code === codes.dollarSign) return nok(code)
          if (code === codes.dot) return effects.check(decimalAmount, nok, end)(code)
        }
        return end(code)
      }

      const end: State = code => {
        effects.exit('ambioMathMarker')
        effects.exit(tokenType)
        return ok(code)
      }

      const startBody: State = code => {
        if (singleDollar && (isSpace(code) || code === codes.dollarSign || code === codes.graveAccent)) return nok(code)
        effects.exit('ambioMathMarker')
        bodyStart = context.now()
        return readBody(code)
      }

      return code => {
        if (open.startsWith('$') && context.previous === codes.dollarSign) return nok(code)
        effects.enter(tokenType)
        effects.enter('ambioMathMarker')
        return sequence(open, startBody, nok)(code)
      }
    },
  }
}

// Reuse the standard $$ block parser, including its container indentation.
// Require the opening line to contain only the fence so `$$x$$` is text math
// and a partial `$$x` cannot consume the rest of the message as a block.
const dollarFlow = math().flow![codes.dollarSign] as Construct
const dollarFence: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    let dollars = 0
    const sequence: State = code => {
      if (code !== codes.dollarSign) return dollars >= 2 ? after(code) : nok(code)
      dollars++
      effects.consume(code)
      return sequence
    }
    const after: State = code => {
      if (code === null || isLineEnding(code)) {
        effects.exit('ambioMathProbe')
        return ok(code)
      }
      if (!isSpace(code)) return nok(code)
      effects.consume(code)
      return after
    }
    return code => {
      if (code !== codes.dollarSign) return nok(code)
      effects.enter('ambioMathProbe')
      return sequence(code)
    }
  },
}

const mathSyntax: Extension = {
  flow: {
    [codes.dollarSign]: {
      tokenize(effects, ok, nok) {
        return effects.check(dollarFence, effects.attempt(dollarFlow, ok, nok), nok)
      },
    },
  },
  text: {
    [codes.dollarSign]: delimiters.slice(0, 3).map(textMath),
    [codes.backslash]: delimiters.slice(3).map(textMath),
  },
}

const blockMath = mathFromMarkdown()
const mathNodes: typeof blockMath = {
  enter: blockMath.enter,
  exit: {
    ...blockMath.exit,
    ambioMath(token) {
      const source = this.sliceSerialize(token)
      const { open, close, display } = delimiters.find(delimiter => source.startsWith(delimiter.open))!
      const value = source.slice(open.length, -close.length).trim()
      this.enter({
        type: 'inlineMath',
        value,
        data: {
          hName: 'span',
          hProperties: { className: [display ? 'math-display' : 'math-inline'] },
          hChildren: [{ type: 'text', value }],
        },
      }, token)
      this.exit(token)
    },
  },
}

const remarkMath: Plugin = function () {
  const data = this.data()
  const syntax = data.micromarkExtensions ??= []
  const nodes = data.fromMarkdownExtensions ??= []
  syntax.push(mathSyntax)
  nodes.push(mathNodes)
}

export const remarkProsePlugins = [remarkGfm, remarkMath]
export const rehypeProsePlugins: PluggableList = [[rehypeKatex, { trust: false, maxSize: 100 }]]
