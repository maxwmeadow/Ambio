import { saidRequest, turnNotice } from '@shared/agentSessions.ts'
import { isTeamWake } from '@shared/agentTeams.ts'
import { messagesOf, messageKey, splitReply } from '@shared/remote/messages.ts'
import { MessageAttachments } from './MessageAttachments'
import { MessageBody, type MessageActions } from './MessageTools'
import { memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Motion, { FadeIn, LinearTransition } from 'react-native-reanimated'
import { StyleSheet, Text, View } from 'react-native'
import { FinishedTasks, TurnActivity } from './TurnActivity'
import { clientLabel } from '@shared/agentDelivery.ts'
import type { TurnSavedNotes } from '@shared/memory.ts'
import type { TurnState } from '@shared/remote/projection.ts'
import { questionAnswers } from '@shared/agentQuestions.ts'
import { AnswerRecord } from './InboxQuestion'
import { answeredInTurn, remoteWorkItems, turnEnding, turnWork, type TurnEnding } from '@shared/turnPresentation.ts'
import { AgentMark, agentName } from './Artwork'
import type { Receipt } from '../remote/inbox'
import { Icon } from './Icon'
import { SavedNotes, type SavedNoteActions } from './Memory'
import { MarkedText, MatchPlace } from './Marks'
import type { Marks } from '@shared/remote/turnMatches.ts'
import type { TurnMarks } from './useMatches'
import { Markdown, type FileLinks, type ReplyImages } from './Markdown'
import type { ResumeEntry } from '@shared/agentResume.ts'
import type { ReplyFiles } from '@shared/remote/client/replyFiles.ts'
import { type, usePalette, type Palette } from './theme'

const settle = LinearTransition.duration(240)
const reveal = FadeIn.duration(220)

const endingColour = (ending: TurnEnding, palette: Palette) => ending.tone === 'failed' ? palette.danger : ending.tone === 'usage' ? palette.warning : palette.muted

/** The files an ended reply names, asked of the computer once. */
function useReplyFiles(lookup: ReplyFiles | undefined, turnId: string, answer: string | undefined, links?: Omit<FileLinks, 'paths'>): FileLinks | undefined {
  const [resolved, setResolved] = useState<{ lookup: ReplyFiles; answer: string; paths: Set<string> }>()
  useEffect(() => {
    if (!lookup || !answer) return
    return lookup.watch(turnId, answer, paths => setResolved({ lookup, answer, paths: new Set(paths) }))
  }, [lookup, turnId, answer])
  return useMemo(() => links && resolved && resolved.lookup === lookup && resolved.answer === answer
    ? { ...links, paths: resolved.paths } : undefined, [resolved, links, lookup, answer])
}

/** A first send already has everything we need to draw its bubble before the host assigns an id. */
function PromptBubble({ request, origin, source, menu, marks, children }: {
  marks?: Marks
  request: TurnState['request']
  origin: TurnState['by']['kind']
  source?: string
  menu?: () => void
  children?: ReactNode
}) {
  const palette = usePalette()
  const { text, forked, from, lead } = saidRequest(request.text)
  const { body, quote } = splitReply(text)
  // The lead's task for its team is a brief, not something the person said.
  if (lead) return <View style={[styles.brief, { backgroundColor: palette.surface }]}>
    <Text style={{ color: palette.muted, fontSize: 13, fontWeight: '600' }}>From the lead</Text>
    <Text accessibilityActions={menu ? [{ name: 'actions', label: 'Message actions' }] : undefined} onAccessibilityAction={menu}
      style={{ color: palette.ink, fontSize: 16, lineHeight: 23 }}><MarkedText text={body} marks={marks} /></Text>
    {children}
  </View>
  return (
    <View style={[styles.request, { backgroundColor: palette.accent }]}>
      {(origin === 'desktop' || origin === 'device') && (
        <View style={styles.origin} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Icon name={origin === 'desktop' ? 'computer' : 'phone'} color={palette.faint} size={15} />
        </View>
      )}
      {from && <Text numberOfLines={1} style={{ color: palette.onAccent, fontWeight: '600', fontSize: 13 }}>{from.title}</Text>}
      {quote && <View style={[styles.quote, { borderColor: palette.onAccent }]}>
        <Text style={{ color: palette.onAccent, fontWeight: '600', fontSize: 13 }}>{quote.author}</Text>
        <Text numberOfLines={3} style={{ color: palette.onAccent, fontSize: 14 }}>{quote.text}</Text>
      </View>}
      <Text accessibilityLabel={source ? `${body}. ${source}` : undefined}
        accessibilityActions={menu ? [{ name: 'actions', label: 'Message actions' }] : undefined} onAccessibilityAction={menu}
        style={{ color: palette.onAccent, fontSize: 17, lineHeight: 24 }}><MarkedText text={body} marks={marks} /></Text>
      {children}
      {(request.plan || forked) && <Text style={{ color: palette.onAccent, opacity: 0.84, fontSize: 12 }}>{[forked ? 'Forked' : '', request.plan ? 'Plan first' : ''].filter(Boolean).join(', ')}</Text>}
    </View>
  )
}

export interface FirstRequest {
  text: string
  plan: boolean
  attachments: { label: string; kind: 'image' | 'file' | 'clash'; uri: string }[]
}

export function FirstTurn({ request, client, accepted }: {
  request: FirstRequest
  client: string
  accepted: boolean
}) {
  const started = useRef(Date.now())
  return (
    <View style={styles.turn}>
      <PromptBubble request={request} origin="device">
        {request.attachments.length > 0 && <MessageAttachments items={request.attachments} local />}
      </PromptBubble>
      <TurnActivity client={client} start={accepted ? started.current : undefined} />
    </View>
  )
}

function NewMarker() {
  const palette = usePalette()
  const line = { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: palette.line }
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
    <View style={line} /><Text style={{ fontSize: 12, color: palette.muted }}>New</Text><View style={line} />
  </View>
}

/** One turn: what was asked, what the agent did, then its answer or how it ended. */
export const TurnView = memo(function TurnView({ turn, index = 0, marker, waiting, receipts, conversationId, lookup, files: links, resume, actions, record, background, notes, saved, savedActions, marks, compacting, old }: {
  /** The words a search lights up in this turn. */
  marks?: TurnMarks
  /** The agent is summarizing the conversation to free its context. */
  compacting?: boolean
  /** This phone's copy of a turn that may have ended since: shown still, not as work under way. */
  old?: boolean
  actions: MessageActions
  record: (id: string, y: number) => void
  turn: TurnState
  /** Its place in the conversation. */
  index?: number
  marker?: 'prompt' | 'answer'
  waiting?: boolean
  receipts?: Receipt[]
  conversationId?: string
  /** Which files open, and how: the conversation's changed files open their change in review. */
  lookup?: ReplyFiles
  files?: Omit<FileLinks, 'paths'>
  /** The planned continuation, when this turn ran out of usage. */
  resume?: ResumeEntry
  /** What this turn left running after its reply. */
  background?: { count: number; steps: ReadonlySet<string> }
  /** Tasks that ended after this turn, where the agent did not come back to them. */
  notes?: string[]
  /** What this turn saved to its client's memory. */
  saved?: TurnSavedNotes
  savedActions?: SavedNoteActions
}) {
  const palette = usePalette()
  const [prompt, response] = messagesOf(turn, agentName(turn.route.client))
  const working = !turn.ended
  // Animate just the arrival of a live reply, never a saved conversation opening.
  const wasWorking = useRef(working)
  useEffect(() => { wasWorking.current = working }, [working])
  const finishing = wasWorking.current && !working
  const marksIn = (part: 'request' | 'reply'): Marks | undefined => marks && { query: marks.query, ...(marks.current?.part === part ? { at: marks.current.nth } : {}) }
  const items = remoteWorkItems(turn.items)
  const answer = turn.ended?.answer?.trim() || undefined
  const files = useReplyFiles(lookup, turn.id, answer, links)
  // The computer reads an image only for a reply in this turn.
  const images = useMemo<ReplyImages | undefined>(() => (conversationId ? { conversationId, turnId: turn.id } : undefined), [conversationId, turn.id])
  const ending = turnEnding({
    agent: clientLabel(turn.route.client), outcome: turn.ended?.outcome, answered: !!answer,
    failure: turn.ended?.failure, items, detail: turn.ended?.detail, ...(resume ? { resume } : {}),
  })
  const finished = useContext(FinishedTasks)
  const work = turnWork(items, { answer, ending, settling: working, teamTasks: finished.ids }).filter(item => item.kind !== 'sent' || !questionAnswers(item.text))
  // Signed out: only the computer can sign the agent in again.
  const signedOut = !working && !answer && (turn.ended?.failure?.class === 'auth' || turn.items.some(item => item.signIn))
  const given = questionAnswers(turn.request.text)
  const tookOver = saidRequest(turn.request.text).lead?.tookOver
  // Its team's results reach the lead as a message; they are the tasks' own.
  const unsaid = isTeamWake(turn.request.text) || (!!tookOver && index > 0)
  const by = turn.by.kind === 'device' ? `From ${turn.by.name}` : turn.by.kind === 'desktop' ? 'From your computer' : ''
  return (
    <Motion.View layout={finishing ? settle : undefined} style={styles.turn} onLayout={event => record(messageKey(prompt), event.nativeEvent.layout.y)}>
      {marker === 'prompt' && <NewMarker />}
      {!!tookOver && <Text style={[type.small, { color: palette.muted }]}>{tookOver}. {agentName(turn.route.client)} continued.</Text>}
      {!unsaid && <MessageBody message={prompt} actions={actions}>
        {/* A turn nobody wrote (a background task ended, or a session has news) is not something the person said. */}
        {given ? <View style={{ gap: 8 }}>{given.map(entry => <AnswerRecord key={entry.id} answer={entry} agent={agentName(turn.route.client)} />)}</View>
          : turnNotice(turn.request.text) ? <Text style={[type.small, { color: palette.muted }]}>{turnNotice(turn.request.text)}</Text>
          : <MatchPlace at={marksIn('request')?.at}><PromptBubble marks={marksIn('request')} request={turn.request} origin={turn.by.kind} source={by} menu={() => actions.menu({ message: prompt })}>
          {!!turn.request.attachments?.length && (
            <MessageAttachments conversationId={conversationId ?? ''} turnId={turn.id} items={turn.request.attachments} />
          )}
        </PromptBubble></MatchPlace>}
      </MessageBody>}
      {marker === 'answer' && <NewMarker />}
      {receipts?.filter(entry => !entry.pinned && entry.turnId === turn.id && entry.conversationId === conversationId).map(entry => (
        <View key={entry.id} style={styles.turn}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <AgentMark client={turn.route.client} />
            <Text style={{ color: palette.ink, fontSize: 16, fontWeight: '600' }}>{agentName(turn.route.client)}</Text>
          </View>
          <Text selectable style={{ color: palette.ink, fontSize: 17, lineHeight: 24 }}>{entry.question}</Text>
          <View style={[styles.request, { backgroundColor: palette.accent }]}>
            <View style={styles.origin}><Icon name="phone" color={palette.faint} size={15} /></View>
            <Text selectable style={{ color: palette.onAccent, fontSize: 17, lineHeight: 24 }}>{entry.text}</Text>
          </View>
        </View>
      ))}
      <TurnActivity client={turn.route.client} start={turn.at} end={turn.ended?.at} answered={!!answer} rootPath={turn.rootPath} images={images}
        work={work} waiting={waiting} compacting={compacting} onMenu={response ? () => actions.menu({ message: response }) : undefined} background={background} marks={marks} old={old} />
      {/* What the person answered mid-turn, and what the agent said on hearing it. */}
      {answeredInTurn(items, answer).map(({ answer: entry, said }) => <View key={entry.id} style={{ gap: 8 }}>
        <AnswerRecord answer={entry} agent={agentName(turn.route.client)} />
        {said && !working && <Markdown selectable={false} text={said} rootPath={turn.rootPath} files={files} />}
      </View>)}
      {compacting && <Text style={[type.small, { color: palette.muted }]}>Compacting the conversation…</Text>}
      {!working && (answer
        ? <Motion.View entering={finishing ? reveal : undefined} onLayout={event => record(messageKey(response), event.nativeEvent.layout.y)}>
            <MessageBody message={response} actions={actions}>
              <Markdown selectable={false} text={answer} rootPath={turn.rootPath} files={files} images={images} marks={marksIn('reply')} />
            </MessageBody>
          </Motion.View>
        : <>
            {ending && <Text style={{ color: endingColour(ending, palette), fontWeight: '600' }}>{ending.text}</Text>}
            {signedOut && (
              <View accessibilityRole="alert" style={[styles.signIn, { backgroundColor: palette.surface }]}>
                <Icon name="computer" color={palette.muted} size={16} />
                <Text style={{ color: palette.ink, flex: 1, fontSize: 14 }}>
                  Sign in to {clientLabel(turn.route.client)} on your computer, then send this again.
                </Text>
              </View>
            )}
          </>)}
      {saved && savedActions && <SavedNotes turn={saved} actions={savedActions} />}
      {notes?.map((note, index) => <Text key={index} style={[type.small, { color: palette.muted }]}>{note}</Text>)}
    </Motion.View>
  )
})

const styles = StyleSheet.create({
  turn: { gap: 10 },
  brief: { borderRadius: 16, padding: 14, gap: 5 },
  quote: { borderLeftWidth: 2, paddingLeft: 9, gap: 2, opacity: 0.82, marginBottom: 3 },
  origin: { position: 'absolute', right: '100%', marginRight: 8, bottom: 7 },
  request: { alignSelf: 'flex-end', maxWidth: '87%', borderRadius: 23, borderBottomRightRadius: 6, paddingHorizontal: 14, paddingVertical: 10, gap: 4 },
  signIn: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, padding: 10 },
})
