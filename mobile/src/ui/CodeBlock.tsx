import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import highlighter from 'highlight.js/lib/core'
import type { Emitter } from 'highlight.js'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import ruby from 'highlight.js/lib/languages/ruby'
import kotlin from 'highlight.js/lib/languages/kotlin'
import php from 'highlight.js/lib/languages/php'
import bash from 'highlight.js/lib/languages/bash'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import swift from 'highlight.js/lib/languages/swift'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import { Icon } from './Icon'
import { SideScroll } from './SideScroll'
import { copyText } from './feedback'
import { mono, usePalette, type Palette } from './theme'

/** Keep only the grammars we use in the phone bundle. Emit plain text runs
 * directly instead of turning source into HTML and parsing it again. */
class CodeRuns implements Emitter {
  runs: { text: string; scope?: string }[] = []
  scopes: string[] = []
  startScope(name: string) { this.scopes.push(name.split('.')[0]) }
  endScope() { this.scopes.pop() }
  openNode(name: string) { this.startScope(name) }
  closeNode() { this.endScope() }
  addText(text: string) {
    if (!text) return
    const scope = this.scopes.at(-1)
    const last = this.runs.at(-1)
    if (last && last.scope === scope) last.text += text
    else this.runs.push({ text, scope })
  }
  __addSublanguage(other: Emitter) {
    if (other instanceof CodeRuns) this.runs.push(...other.runs)
  }
  finalize() {}
  toHTML() { return '' }
}

const syntax = highlighter.newInstance()
syntax.configure({ __emitter: CodeRuns })
const grammars = { bash, c, cpp, csharp, css, diff, go, java, javascript, json, kotlin, php, python, ruby, rust, sql, swift, typescript, xml, yaml }
for (const [name, grammar] of Object.entries(grammars)) syntax.registerLanguage(name, grammar)
syntax.registerAliases('tsx', { languageName: 'typescript' })
syntax.registerAliases('jsx', { languageName: 'javascript' })
syntax.registerAliases(['shell', 'zsh'], { languageName: 'bash' })

const desktopColors: Record<string, string> = {
  keyword: '#569cd6', tag: '#569cd6', type: '#4ec9b0', title: '#dcdcaa', number: '#b5cea8',
  literal: '#569cd6', variable: '#9cdcfe', built_in: '#4ec9b0', string: '#ce9178', regexp: '#d16969',
  comment: '#79a66c', attr: '#9cdcfe', meta: '#c586c0', name: '#4ec9b0',
}

export function highlight(code: string, language: string, palette?: Palette): ReactNode {
  if (!syntax.getLanguage(language) || code.length > 20000) return code
  try {
    const { _emitter } = syntax.highlight(code, { language })
    if (!(_emitter instanceof CodeRuns) || _emitter.runs.length > 1400) return code
    if (_emitter.runs.map(run => run.text).join('') !== code) return code
    return _emitter.runs.map(({ text, scope = '' }, i) => {
      const color = !palette ? desktopColors[scope] : ['keyword', 'tag', 'selector-tag', 'name', 'type'].includes(scope) ? palette.accent
        : ['number', 'literal', 'attr', 'variable', 'title', 'built_in'].includes(scope) ? palette.warning
        : ['string', 'addition', 'regexp'].includes(scope) ? palette.success
        : scope === 'deletion' ? palette.danger : scope === 'comment' ? palette.muted : undefined
      return color ? <Text key={i} style={{ color }}>{text}</Text> : text
    })
  } catch { return code }
}

export const CodeBlock = memo(function CodeBlock({ code, language, marked }: { code: string; language?: string | null; /** The code with a search's matches lit, in place of its colours. */ marked?: ReactNode }) {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const [full, setFull] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  const tokens = useMemo(() => highlight(code, language?.toLowerCase() ?? '', palette), [code, language, palette])
  const header = (expanded: boolean) => (
    <View style={[styles.header, { borderColor: palette.line }]}>
      <Text numberOfLines={1} style={[styles.label, { color: palette.muted }]}>{language || 'Code'}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={copied ? 'Copied' : 'Copy code'} style={styles.button}
        onPress={async () => setCopied(await copyText(code))}>
        <Icon name={copied ? 'check' : 'copy'} color={copied ? palette.accent : palette.ink} size={16} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={expanded ? 'Close code' : 'Expand code'} style={styles.button} onPress={() => setFull(!expanded)}>
        <Icon name={expanded ? 'close' : 'expand'} color={palette.ink} size={16} />
      </Pressable>
    </View>
  )
  const body = (expanded: boolean) => (
    <SideScroll contentStyle={styles.body} indicator={expanded}>
      <Text selectable style={[styles.code, { color: palette.ink }, expanded && styles.large]}>{marked ?? tokens}</Text>
    </SideScroll>
  )
  return (
    <View style={[styles.block, { backgroundColor: palette.surface, borderColor: palette.line }]}>
      {header(false)}
      {body(false)}
      {full && <Modal animationType="slide" onRequestClose={() => setFull(false)}>
        <View style={{ flex: 1, backgroundColor: palette.chat, paddingTop: insets.top, paddingBottom: insets.bottom }}>
          {header(true)}
          <ScrollView>{body(true)}</ScrollView>
        </View>
      </Modal>}
    </View>
  )
})

const styles = StyleSheet.create({
  block: { borderRadius: 15, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  header: { paddingLeft: 14, paddingRight: 3, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  label: { flex: 1, fontFamily: mono, fontSize: 13 },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  body: { padding: 14 },
  code: { fontFamily: mono, fontSize: 13, lineHeight: 20 },
  large: { fontSize: 15, lineHeight: 23 },
})
