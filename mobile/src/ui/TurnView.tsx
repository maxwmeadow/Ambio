import { forkedRequest } from '@shared/conversationFork.ts'
import { messagesOf, messageKey, splitReply } from '@shared/remote/messages.ts'
import { MessageAttachments } from './MessageAttachments'
import { MessageBody, type MessageActions } from './MessageTools'
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { activityBlocks } from '@shared/agentActivity.ts'
import { normalizeThinkingText } from '@shared/agentChat.ts'
import { clientLabel } from '@shared/agentDelivery.ts'
import type { TurnState } from '@shared/remote/projection.ts'
import { elapsed, errorLine, remoteWorkItems, stepGroup, stepView, turnEnding, turnWork, workSummary, type TurnEnding, type WorkItem } from '@shared/turnPresentation.ts'
import { AgentMark, agentName } from './Artwork'
import { Icon } from './Icon'
import { Markdown, type FileLinks } from './Markdown'
import type { ResumeEntry } from '@shared/agentResume.ts'
import { useRead } from '../remote/connection'
import { usePalette, type Palette } from './theme'

/**
 * One turn, read exactly as the desktop reads it: every word here comes from
 * src/shared/turnPresentation.ts, which the desktop's AgentTurn renders from.
 */

function Disclosure({ title, detail, live, palette, children }: { title: string; detail?: string; live?: boolean; palette: Palette; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <View style={styles.group}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(value => !value)} style={styles.groupToggle}>
        <Icon name={open ? 'down' : 'next'} size={12} color={palette.muted} />
        <Text style={{ color: palette.ink, fontSize: 14, fontWeight: '600' }}>{title}</Text>
        {!!detail && <Text numberOfLines={1} style={{ color: live ? palette.accent : palette.muted, fontSize: 13, flexShrink: 1 }}>{detail}</Text>}
      </Pressable>
      {open && <View style={styles.groupBody}>{children}</View>}
    </View>
  )
}

function StepRow({ item, rootPath, working, palette }: { item: WorkItem; rootPath?: string; working: boolean; palette: Palette }) {
  const [open, setOpen] = useState(false)
  const step = stepView(item, rootPath, working)
  const more = step.details.length > 0
  return (
    <View>
      <Pressable accessibilityRole={more ? 'button' : undefined} accessibilityState={more ? { expanded: open } : undefined} disabled={!more} onPress={() => setOpen(value => !value)} style={styles.step}>
        <Text style={[styles.verb, { color: step.failed ? palette.danger : palette.accent }]}>{step.verb}</Text>
        {step.subagent !== undefined && <Text style={{ color: palette.muted, fontSize: 13 }}>{step.subagent}</Text>}
        <Text numberOfLines={open ? undefined : 1} style={{ color: step.live ? palette.accent : palette.ink, fontSize: 14, flexShrink: 1 }}>{step.name}</Text>
        {!!step.about && <Text numberOfLines={1} style={{ color: palette.muted, fontSize: 13, flexShrink: 2 }}>{step.about}</Text>}
        {!!step.state && <Text style={{ color: step.failed ? palette.danger : palette.muted, fontSize: 13 }}>{step.state}</Text>}
      </Pressable>
      {open && step.details.map(section => (
        <View key={section.label} style={[styles.detail, { borderColor: palette.line }]}>
          <Text style={{ color: palette.muted, fontSize: 12, fontWeight: '600' }}>{section.label}</Text>
          <Text selectable style={[styles.code, { color: palette.ink }]}>{section.text}</Text>
        </View>
      ))}
    </View>
  )
}

function Work({ items, rootPath, working, palette }: { items: WorkItem[]; rootPath?: string; working: boolean; palette: Palette }) {
  return (
    <View style={styles.work}>
      {activityBlocks(items).map(block => {
        if (block.kind === 'group') {
          const group = stepGroup(block.items, rootPath, working)
          return (
            <Disclosure key={block.key} title={group.title} detail={group.running ?? group.detail} live={!!group.running} palette={palette}>
              {block.items.map(item => <StepRow key={item.key} item={item} rootPath={rootPath} working={working} palette={palette} />)}
            </Disclosure>
          )
        }
        const { item } = block
        switch (item.kind) {
          case 'tool': return <StepRow key={item.key} item={item} rootPath={rootPath} working={working} palette={palette} />
          case 'thinking': return <Text key={item.key} style={{ color: palette.muted, fontStyle: 'italic', fontSize: 14 }}>{normalizeThinkingText(item.text)}</Text>
          case 'error': return <Text key={item.key} style={{ color: palette.danger, fontSize: 14 }}>{errorLine(item.text, rootPath)}</Text>
          case 'sent': return <Text key={item.key} style={{ color: palette.ink, fontSize: 14 }}><Text style={{ color: palette.muted }}>You  </Text>{item.text}</Text>
          default: return <Markdown key={item.key} text={item.text} rootPath={rootPath} size="small" />
        }
      })}
    </View>
  )
}

const endingColour = (ending: TurnEnding, palette: Palette) => ending.tone === 'failed' ? palette.danger : ending.tone === 'usage' ? palette.warning : palette.muted

/** The files an ended reply names, asked of the computer once. */
function useReplyFiles(conversationId: string | undefined, turnId: string, answer: string | undefined, links?: Omit<FileLinks, 'paths'>): FileLinks | undefined {
  const read = useRead<{ paths: string[] }>('files.resolve', { conversationId, text: answer }, `${turnId}:${answer?.length ?? 0}`, !!conversationId && !!answer && !!links)
  const found = read.data?.paths
  const paths = useMemo(() => new Set(found ?? []), [found])
  return links && paths.size ? { ...links, paths } : undefined
}

/** A first send already has everything we need to draw its bubble before the host assigns an id. */
function PromptBubble({ request, origin, source, menu, children }: {
  request: TurnState['request']
  origin: TurnState['by']['kind']
  source?: string
  menu?: () => void
  children?: ReactNode
}) {
  const palette = usePalette()
  const { text, forked } = forkedRequest(request.text)
  const { body, quote } = splitReply(text)
  return (
    <View style={[styles.request, { backgroundColor: palette.accent }]}>
      {(origin === 'desktop' || origin === 'device') && (
        <View style={styles.origin} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Icon name={origin === 'desktop' ? 'computer' : 'phone'} color={palette.faint} size={15} />
        </View>
      )}
      {quote && <View style={[styles.quote, { borderColor: palette.onAccent }]}>
        <Text style={{ color: palette.onAccent, fontWeight: '600', fontSize: 13 }}>{quote.author}</Text>
        <Text numberOfLines={3} style={{ color: palette.onAccent, fontSize: 14 }}>{quote.text}</Text>
      </View>}
      <Text accessibilityLabel={source ? `${body}. ${source}` : undefined}
        accessibilityActions={menu ? [{ name: 'actions', label: 'Message actions' }] : undefined} onAccessibilityAction={menu}
        style={{ color: palette.onAccent, fontSize: 17, lineHeight: 24 }}>{body}</Text>
      {children}
      {(request.plan || forked) && <Text style={{ color: palette.onAccent, opacity: 0.84, fontSize: 12 }}>{[forked ? 'Forked' : '', request.plan ? 'Plan first' : ''].filter(Boolean).join(', ')}</Text>}
    </View>
  )
}

export interface FirstRequest {
  text: string
  plan: boolean
  attachments: { label: string; kind: 'image' | 'file'; uri: string }[]
}

export function FirstTurn({ request, client, accepted }: {
  request: FirstRequest
  client: string
  accepted: boolean
}) {
  const palette = usePalette()
  return (
    <View style={styles.turn}>
      <PromptBubble request={request} origin="device">
        {request.attachments.length > 0 && <MessageAttachments items={request.attachments} local />}
      </PromptBubble>
      <View style={styles.byline}>
        <AgentMark client={client} />
        <Text style={[styles.name, { color: palette.ink }]}>{agentName(client)}</Text>
      </View>
      <Text style={{ color: palette.accent }}>{accepted ? 'Starting…' : 'Sending…'}</Text>
    </View>
  )
}

/** One turn: what was asked, what the agent did, then its answer or how it ended. */
export const TurnView = memo(function TurnView({ turn, conversationId, files: links, resume, actions, record }: {
  actions: MessageActions
  record: (id: string, y: number) => void
  turn: TurnState
  conversationId?: string
  /** Which files open, and how: the conversation's changed files open their change in review. */
  files?: Omit<FileLinks, 'paths'>
  /** The planned continuation, when this turn ran out of usage. */
  resume?: ResumeEntry
}) {
  const palette = usePalette()
  const [prompt, response] = messagesOf(turn, agentName(turn.route.client))
  const working = !turn.ended
  // A clock, so a long turn reads as alive rather than as nothing.
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!working) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [working])
  const items = remoteWorkItems(turn.items)
  const answer = turn.ended?.answer?.trim() || undefined
  const files = useReplyFiles(conversationId, turn.id, answer, links)
  const ending = turnEnding({
    agent: clientLabel(turn.route.client), outcome: turn.ended?.outcome, answered: !!answer,
    failure: turn.ended?.failure, items, detail: turn.ended?.detail, ...(resume ? { resume } : {}),
  })
  const work = turnWork(items, { answer, ending, settling: working })
  // Signed out: only the computer can sign the agent in again.
  const signedOut = !working && !answer && (turn.ended?.failure?.class === 'auth' || turn.items.some(item => item.signIn))
  const by = turn.by.kind === 'device' ? `From ${turn.by.name}` : turn.by.kind === 'desktop' ? 'From your computer' : ''
  return (
    <View style={styles.turn} onLayout={event => record(messageKey(prompt), event.nativeEvent.layout.y)}>
      <MessageBody message={prompt} actions={actions}>
        <PromptBubble request={turn.request} origin={turn.by.kind} source={by} menu={() => actions.menu({ message: prompt })}>
          {!!turn.request.attachments?.length && (
            <MessageAttachments conversationId={conversationId ?? ''} turnId={turn.id} items={turn.request.attachments} />
          )}
        </PromptBubble>
      </MessageBody>
      <View style={styles.byline}>
        <AgentMark client={turn.route.client} />
        <Text accessibilityActions={response ? [{ name: 'actions', label: 'Reply actions' }] : undefined}
          onAccessibilityAction={() => { if (response) actions.menu({ message: response }) }}
          style={[styles.name, { color: palette.ink }]}>{agentName(turn.route.client)}</Text>
      </View>
      {working
        ? <>
            <Work items={work} rootPath={turn.rootPath} working palette={palette} />
            <Text style={{ color: palette.accent }}>{items.length ? `Working for ${elapsed(now - turn.at)}` : 'Starting…'}</Text>
          </>
        : answer
          ? <>
              {work.length > 0 && (
                <Disclosure title={workSummary(work, turn.at, turn.ended?.at)} palette={palette}>
                  <Work items={work} rootPath={turn.rootPath} working={false} palette={palette} />
                </Disclosure>
              )}
              <View onLayout={event => record(messageKey(response), event.nativeEvent.layout.y)}>
                <MessageBody message={response} actions={actions}>
                  <Markdown selectable={false} text={answer} rootPath={turn.rootPath} files={files} />
                </MessageBody>
              </View>
            </>
          : <>
              <Work items={work} rootPath={turn.rootPath} working={false} palette={palette} />
              {ending && <Text style={{ color: endingColour(ending, palette), fontWeight: '600' }}>{ending.text}</Text>}
              {signedOut && (
                <View accessibilityRole="alert" style={[styles.signIn, { backgroundColor: palette.surface }]}>
                  <Icon name="computer" color={palette.muted} size={16} />
                  <Text style={{ color: palette.ink, flex: 1, fontSize: 14 }}>
                    Sign in to {clientLabel(turn.route.client)} on your computer, then send this again.
                  </Text>
                </View>
              )}
            </>}
    </View>
  )
})

const styles = StyleSheet.create({
  turn: { gap: 10 },
  quote: { borderLeftWidth: 2, paddingLeft: 9, gap: 2, opacity: 0.82, marginBottom: 3 },
  byline: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  name: { fontSize: 16, fontWeight: '600', flexShrink: 1 },
  origin: { position: 'absolute', right: '100%', marginRight: 8, bottom: 7 },
  request: { alignSelf: 'flex-end', maxWidth: '87%', borderRadius: 23, borderBottomRightRadius: 6, paddingHorizontal: 14, paddingVertical: 10, gap: 4 },
  work: { gap: 8 },
  group: { gap: 6 },
  groupToggle: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  groupBody: { gap: 6, paddingLeft: 18 },
  step: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  verb: { fontSize: 13, fontWeight: '600', minWidth: 40 },
  detail: { borderLeftWidth: 2, paddingLeft: 8, marginLeft: 46, marginTop: 4, gap: 2 },
  code: { fontFamily: 'Menlo', fontSize: 12 },
  signIn: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, padding: 10 },
})
