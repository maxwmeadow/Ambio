import { memo, useSyncExternalStore } from 'react'
import type { Node, NodeProps } from '@xyflow/react'
import { NoteMarkdown } from '../../components/NoteMarkdown'
import type { SheetAnnotation } from '../../store/sheetStore'
import { fitPresentationScale, type NodeResizeParams } from '../resizeGeometry'
import type { NoteAutosave } from '../noteAutosave'
import { NOTE_DEFAULT_HEIGHT, NOTE_DEFAULT_WIDTH, NOTE_MAX_SIZE, NOTE_MIN_SIZE } from '../noteGeometry'
import { AmbioNodeResizer } from './AmbioNodeResizer'

export interface NoteNodeData extends Record<string, unknown> {
  note: SheetAnnotation
  editor: NoteAutosave
  editable: boolean
  deleted: boolean
  geometrySaving: boolean
  geometryError?: string
  onResizeStart?: (params: NodeResizeParams) => void
  onResizeEnd?: (params: NodeResizeParams) => void
  onDelete: () => Promise<void>
  onOpen: () => void
}

function NoteNode({ id, data, selected, width, height }: NodeProps<Node<NoteNodeData>>) {
  const editor = data.editor
  const text = useSyncExternalStore(editor.subscribe, editor.getSnapshot)
  const worldScale = Number(data.worldScale) || 1
  const presentationScale = Math.min(worldScale, fitPresentationScale(width, height, NOTE_DEFAULT_WIDTH, NOTE_DEFAULT_HEIGHT, worldScale))
  return <>
    <AmbioNodeResizer nodeId={id} isVisible={!!selected && data.editable && !text.saving && !data.deleted}
      presentationScale={presentationScale} nodeWidth={width} nodeHeight={height} color="light-dark(#9a782d, var(--dark-gold))"
      minWidth={NOTE_MIN_SIZE * worldScale} minHeight={NOTE_MIN_SIZE * worldScale}
      maxWidth={NOTE_MAX_SIZE * worldScale} maxHeight={NOTE_MAX_SIZE * worldScale}
      onResizeStart={data.onResizeStart} onResizeEnd={data.onResizeEnd} />
    <article className="canvas-note" aria-label="Sticky note" aria-busy={text.saving}
      style={{ width: `${100 / presentationScale}%`, height: `${100 / presentationScale}%`, transform: `scale(${presentationScale})`, transformOrigin: 'top left' }}
      tabIndex={0} onDoubleClick={event => { event.stopPropagation(); data.onOpen() }}
      onKeyDown={event => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); data.onOpen() }
        if (data.editable && (event.key === 'Delete' || event.key === 'Backspace')) { event.preventDefault(); event.stopPropagation(); void editor.remove() }
      }}>
      <header className="canvas-note__header"><span>NOTE <span className="canvas-note__author">{data.note.author === 'agent' ? 'Agent' : 'You'}</span></span></header>
      <div className="canvas-note__body nodrag nopan"><NoteMarkdown body={text.body} /></div>
      {(text.conflict || data.deleted || text.error || data.geometryError) && <div className="canvas-note__notice nodrag nopan" role="status">
        {data.deleted ? 'This note was deleted. Your text is kept.' : text.error || data.geometryError || 'This note has a newer edit. Your text is kept.'}
      </div>}
    </article>
  </>
}
export default memo(NoteNode)
