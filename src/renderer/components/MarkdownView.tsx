import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useAttachmentPreview } from './AttachmentImage'
import {
  documentImagePath,
  isSafeHref,
  parseMarkdown,
  type MdBlock,
  type MdInline,
} from './markdown'
import { highlightSource, type HighlightedSource } from './sourceHighlighting'

/**
 * Renders parsed Markdown as React elements.
 *
 * Never `dangerouslySetInnerHTML`: the source is a file out of the user's
 * repository, so treating it as markup would let a document put arbitrary HTML
 * into the app. Every node here becomes an element this component chose.
 */

/** Where the document lives, so its repo-relative images can be shown. */
export interface MarkdownDocument { rootPath: string; relPath: string }

const DocumentContext = createContext<MarkdownDocument | null>(null)

/** The image's alt text (or its path) until it loads, and if it cannot. */
function DocumentImage({ path, alt }: { path: string; alt: string }) {
  const { src } = useAttachmentPreview(path)
  return src ? <img className="ambio-md__img" src={src} alt={alt} /> : <span>{alt || path}</span>
}

function InlineImage({ src, alt }: { src: string; alt: string }) {
  const document = useContext(DocumentContext)
  const path = document ? documentImagePath(document.rootPath, document.relPath, src) : null
  // The page may only load local data, so an image elsewhere stays its words.
  return path ? <DocumentImage path={path} alt={alt} /> : <span>{alt || src}</span>
}

function Inline({ nodes }: { nodes: MdInline[] }): ReactNode {
  return nodes.map((node, index) => {
    switch (node.kind) {
      case 'text': return <span key={index}>{node.value}</span>
      case 'code': return <code key={index} className="ambio-md__code">{node.value}</code>
      case 'strong': return <strong key={index}><Inline nodes={node.children} /></strong>
      case 'em': return <em key={index}><Inline nodes={node.children} /></em>
      case 'strike': return <s key={index}><Inline nodes={node.children} /></s>
      case 'image': return <InlineImage key={index} src={node.src} alt={node.alt} />
      case 'link': {
        if (!isSafeHref(node.href)) {
          // A link Ambio will not follow still shows its words - dropping it
          // would silently remove text the document meant to say.
          return <span key={index} className="ambio-md__deadlink"><Inline nodes={node.children} /></span>
        }
        return (
          <a key={index} href={node.href} target="_blank" rel="noreferrer noopener">
            <Inline nodes={node.children} />
          </a>
        )
      }
    }
  })
}

function CodeBlock({ language, value }: { language: string; value: string }) {
  const [highlighted, setHighlighted] = useState<HighlightedSource | null>(null)

  useEffect(() => {
    let cancelled = false
    void highlightSource(value, language, `snippet.${language || 'txt'}`)
      .then(result => { if (!cancelled) setHighlighted(result) })
      .catch(() => { /* plain text is a fine fallback for an unknown grammar */ })
    return () => { cancelled = true }
  }, [value, language])

  if (!highlighted) {
    return <pre className="ambio-md__pre"><code>{value}</code></pre>
  }
  return (
    <pre className="ambio-md__pre">
      <code>
        {highlighted.tokens.map((line, lineIndex) => (
          <span key={lineIndex} className="ambio-md__line">
            {line.map((token, tokenIndex) => (
              <span key={tokenIndex} style={token.color ? { color: token.color } : undefined}>
                {token.content}
              </span>
            ))}
            {'\n'}
          </span>
        ))}
      </code>
    </pre>
  )
}

function Block({ block }: { block: MdBlock }): ReactNode {
  switch (block.kind) {
    case 'heading': {
      const Tag = `h${block.level}` as 'h1'
      return <Tag className="ambio-md__heading"><Inline nodes={block.children} /></Tag>
    }
    case 'paragraph':
      return <p className="ambio-md__p"><Inline nodes={block.children} /></p>
    case 'codeblock':
      return <CodeBlock language={block.language} value={block.value} />
    case 'rule':
      return <hr className="ambio-md__rule" />
    case 'quote':
      return (
        <blockquote className="ambio-md__quote">
          {block.children.map((child, index) => <Block key={index} block={child} />)}
        </blockquote>
      )
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul'
      return (
        <Tag className="ambio-md__list">
          {block.items.map((item, index) => <li key={index}><Inline nodes={item} /></li>)}
        </Tag>
      )
    }
    case 'table':
      return (
        <div className="ambio-md__tablewrap">
          <table className="ambio-md__table">
            <thead>
              <tr>{block.header.map((cell, index) => <th key={index}><Inline nodes={cell} /></th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => <td key={cellIndex}><Inline nodes={cell} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
  }
}

export function MarkdownView({ source, document = null }: { source: string; document?: MarkdownDocument | null }) {
  const blocks = useMemo(() => parseMarkdown(source), [source])
  return (
    <DocumentContext.Provider value={document}>
      <article className="ambio-md">
        {blocks.map((block, index) => <Block key={index} block={block} />)}
      </article>
    </DocumentContext.Provider>
  )
}
