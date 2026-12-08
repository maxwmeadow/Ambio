import { memo, useMemo, type ReactNode } from 'react'
import { Linking, ScrollView, StyleSheet, Text, View, type TextStyle } from 'react-native'
import type { Nodes, Parents, Root, RootContent, PhrasingContent, Table } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import { fileLinkTarget, normalizeAgentText, safeMessageUrl } from '@shared/agentMessageFormat.ts'
import { codeReferenceFromAmbioHref } from '@shared/codeReference.ts'
import { mono, usePalette, type Palette } from './theme'

/**
 * An agent's message as Markdown, read with the desktop's rules
 * (src/shared/agentMessageFormat.ts, which AgentMessageContent uses): the
 * same repairs to what agents get wrong, the same paths shortened to the
 * project, the same links allowed. Raw HTML is shown as text, never run.
 */
export const Markdown = memo(function Markdown({ text, rootPath, size = 'body' }: { text: string; rootPath?: string; size?: 'body' | 'small' }) {
  const palette = usePalette()
  const tree = useMemo(() => parse(text, rootPath), [text, rootPath])
  const base: TextStyle = size === 'body' ? { fontSize: 16, lineHeight: 23 } : { fontSize: 14, lineHeight: 20 }
  const context: Context = { palette, base: { ...base, color: palette.ink }, rootPath }
  return <View style={styles.root}>{tree.children.map((node, index) => block(node, `${index}`, context))}</View>
})

interface Context { palette: Palette; base: TextStyle; rootPath?: string }

function parse(text: string, rootPath?: string): Root {
  try {
    return fromMarkdown(normalizeAgentText(text, rootPath), { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })
  } catch {
    // A parser failure must never hide what the agent said.
    return { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: text }] }] }
  }
}

const textOf = (node: Nodes): string => 'value' in node ? node.value : 'children' in node ? (node as Parents).children.map(child => textOf(child as Nodes)).join('') : ''

function block(node: RootContent, key: string, context: Context): ReactNode {
  const { palette, base } = context
  switch (node.type) {
    case 'paragraph':
      return <Text key={key} selectable style={base}>{inline(node.children, key, context)}</Text>
    case 'heading':
      // Every level reads as one heading size, as on the desktop.
      return <Text key={key} selectable accessibilityRole="header" style={[base, styles.heading]}>{inline(node.children, key, context)}</Text>
    case 'blockquote':
      return <View key={key} style={[styles.quote, { borderColor: palette.line }]}>{node.children.map((child, i) => block(child, `${key}.${i}`, { ...context, base: { ...base, color: palette.muted } }))}</View>
    case 'list':
      return (
        <View key={key} style={styles.list}>
          {node.children.map((item, i) => {
            const marker = item.checked === true ? '☑' : item.checked === false ? '☐' : node.ordered ? `${(node.start ?? 1) + i}.` : '•'
            return (
              <View key={i} style={styles.item}>
                <Text style={[base, styles.marker, { color: palette.muted }]}>{marker}</Text>
                <View style={styles.itemBody}>{item.children.map((child, j) => block(child, `${key}.${i}.${j}`, context))}</View>
              </View>
            )
          })}
        </View>
      )
    case 'code':
      return (
        <View key={key} style={[styles.code, { backgroundColor: palette.code }]}>
          {!!node.lang && <Text style={[styles.lang, { color: palette.muted }]}>{node.lang}</Text>}
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <Text selectable style={[styles.codeText, { color: palette.ink }]}>{node.value}</Text>
          </ScrollView>
        </View>
      )
    case 'table':
      return <TableView key={key} table={node} context={context} />
    case 'thematicBreak':
      return <View key={key} style={[styles.rule, { backgroundColor: palette.line }]} />
    case 'html':
      return <Text key={key} selectable style={base}>{node.value}</Text>
    case 'definition':
    case 'footnoteDefinition':
      return null
    default:
      return 'children' in node || 'value' in node ? <Text key={key} selectable style={base}>{textOf(node)}</Text> : null
  }
}

function inline(nodes: PhrasingContent[], key: string, context: Context): ReactNode[] {
  const { palette } = context
  return nodes.map((node, index) => {
    const id = `${key}.${index}`
    switch (node.type) {
      case 'text': return node.value
      case 'strong': return <Text key={id} style={styles.strong}>{inline(node.children, id, context)}</Text>
      case 'emphasis': return <Text key={id} style={styles.emphasis}>{inline(node.children, id, context)}</Text>
      case 'delete': return <Text key={id} style={styles.delete}>{inline(node.children, id, context)}</Text>
      case 'inlineCode': return <Text key={id} style={[styles.inlineCode, { backgroundColor: palette.code }]}>{node.value}</Text>
      case 'break': return '\n'
      case 'link': return <LinkText key={id} url={node.url} context={context}>{inline(node.children, id, context)}</LinkText>
      case 'image': return node.alt ? `[${node.alt}]` : ''
      case 'html': return node.value
      default: return textOf(node as Nodes)
    }
  })
}

/**
 * A link: the web and mail open outside the app; a project file reads as its
 * path; an Ambio link to the map reads as its name. Anything the shared rule
 * refuses is plain text.
 */
function LinkText({ url, context, children }: { url: string; context: Context; children: ReactNode }) {
  const { palette, rootPath } = context
  const safe = safeMessageUrl(url)
  const code = safe ? codeReferenceFromAmbioHref(safe) : null
  if (code) return <Text style={[styles.inlineCode, { backgroundColor: palette.code }]}>{children}</Text>
  // A system or sheet the reply names reads as its name; the map is on the computer.
  if (safe && /^ambio:/i.test(safe)) return <Text style={styles.strong}>{children}</Text>
  const file = fileLinkTarget(safe || undefined, rootPath)
  if (file) return <Text style={[styles.inlineCode, { backgroundColor: palette.code }]}>{file.relPath ?? file.absolute.split('/').pop()}{file.lines ? `:${file.lines}` : ''}</Text>
  if (!safe || !/^(https?:|mailto:)/i.test(safe)) return <Text>{children}</Text>
  return (
    <Text accessibilityRole="link" style={{ color: palette.accent, textDecorationLine: 'underline' }} onPress={() => { void Linking.openURL(safe) }}>
      {children}
    </Text>
  )
}

function TableView({ table, context }: { table: Table; context: Context }) {
  const { palette, base } = context
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      <View style={[styles.table, { borderColor: palette.line }]}>
        {table.children.map((row, r) => (
          <View key={r} style={[styles.row, { borderColor: palette.line, backgroundColor: r === 0 ? palette.code : undefined }]}>
            {row.children.map((cell, c) => (
              <Text key={c} selectable style={[base, styles.cell, r === 0 && styles.strong, { textAlign: table.align?.[c] ?? 'left' }]}>
                {inline(cell.children, `t.${r}.${c}`, context)}
              </Text>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  root: { gap: 10 },
  heading: { fontSize: 17, fontWeight: '700', marginTop: 4 },
  quote: { borderLeftWidth: 3, paddingLeft: 10, gap: 8 },
  list: { gap: 4 },
  item: { flexDirection: 'row', gap: 6 },
  marker: { minWidth: 18, textAlign: 'right' },
  itemBody: { flex: 1, gap: 6 },
  code: { borderRadius: 8, padding: 10, gap: 4 },
  lang: { fontSize: 11, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 },
  codeText: { fontFamily: mono, fontSize: 13, lineHeight: 18 },
  inlineCode: { fontFamily: mono, fontSize: 14 },
  strong: { fontWeight: '700' },
  emphasis: { fontStyle: 'italic' },
  delete: { textDecorationLine: 'line-through' },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  table: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6 },
  row: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  cell: { minWidth: 90, maxWidth: 240, paddingHorizontal: 8, paddingVertical: 6 },
})
