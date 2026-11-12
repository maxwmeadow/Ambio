import { isValidElement, memo } from 'react'
import Markdown, { type Components } from 'react-markdown'
import { rehypeProsePlugins, remarkProsePlugins } from './markdownMath'

const preview: Components = {
  a: ({ children }) => <span className="note-markdown__link">{children}</span>,
  img: ({ alt }) => <span>{alt}</span>,
  table: ({ children }) => <div className="note-markdown__table"><table>{children}</table></div>,
}
const expanded: Components = {
  ...preview,
  a: ({ href, children }) => href && /^https?:\/\//i.test(href)
    ? <a className="note-markdown__link" href={href} target="_blank" rel="noreferrer">{children}</a>
    : <span>{children}</span>,
  pre: ({ children }) => {
    const language = isValidElement<{ className?: string }>(children)
      ? children.props.className?.match(/\blanguage-([^\s]+)/)?.[1]
      : undefined
    return <div className="note-markdown__snippet">
      {language && <div className="note-markdown__language">{language}</div>}
      <pre>{children}</pre>
    </div>
  },
}

export const NoteMarkdown = memo(function NoteMarkdown({ body, links = false }: { body: string; links?: boolean }) {
  return <div className="note-markdown">
    <Markdown remarkPlugins={remarkProsePlugins} rehypePlugins={rehypeProsePlugins} components={links ? expanded : preview}>{body}</Markdown>
  </div>
})

export function noteTitle(body: string): string {
  const firstLine = body.trim().split('\n', 1)[0].replace(/^#{1,6}\s+/, '').trim()
  return firstLine ? firstLine.slice(0, 60) : 'Sticky note'
}
