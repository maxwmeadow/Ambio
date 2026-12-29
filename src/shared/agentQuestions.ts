/**
 * Questions an agent carries on from, pinned to a system or sheet (WORK
 * `agent-ask-on-map`) or asked with its client's own tool: what one is, and the words Ambio puts around the
 * person's answer when it goes back to the same session. The agent reads all
 * of it; the person sees the question and what they answered.
 */

export const QUESTION_MAX = 300
export const QUESTION_OPTIONS_MAX = 5
export const QUESTION_ANSWER_MAX = 4000

/** What a client's own question may hold: more than one asked of Ambio, since the agent was told its client's limits, not these. */
export const NATIVE_QUESTION_MAX = 2000
export const NATIVE_OPTIONS_MAX = 12
export const NATIVE_OPTION_MAX = 200
/** A question an agent asked with its client's own tool and does not wait for. */
export interface NativeQuestion { question: string; options: string[] }

export interface QuestionOption { label: string; description?: string }
/** What a question is pinned to. Without one it waits in the conversation only. */
export interface QuestionPlace { kind: 'system' | 'sheet'; id: string; name: string }

export interface PinnedQuestion {
  id: string
  workspaceId: string
  /** The session that asked, by the host's id (`chat:<id>` for Ambio chat). */
  threadId: string
  client: string
  /** The client's name as people say it. */
  agent: string
  question: string
  options: QuestionOption[]
  /** What the agent does until it hears. */
  meanwhile?: string
  about?: QuestionPlace
  /** The checkout the session works in, when it said: the question shows on that branch's map. */
  rootPath?: string
  askedAt: number
  /** open: waits for the person. sending: answered, not read yet. received: the agent has it. */
  state: 'open' | 'sending' | 'received'
  /** What the person said; empty when they left it to the agent. */
  answer?: string
  answeredAt?: number
  /** A client that takes nothing mid-turn reads it when its turn ends. */
  afterTurn?: boolean
}

export interface QuestionAnswer {
  id: string
  about?: string
  question: string
  /** Empty when the person left it to the agent. */
  answer: string
}

const OPEN = '<ambio-answer '
const CLOSE = '</ambio-answer>'
const encode = (value: string) => value.replace(/\s+/g, ' ').trim().replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const decode = (value: string) => value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/** An answer as the session that asked reads it. */
export function answerMessage({ id, about, question, answer }: QuestionAnswer): string {
  const said = answer.trim()
  return `${OPEN}id="${encode(id)}"${about ? ` about="${encode(about)}"` : ''} question="${encode(question)}"${said ? '' : ' left="yes"'}>\n${
    said ? 'The person answered the question you asked. First say in one short sentence what you will do with their answer, then carry on. Change what you already built where it differs.'
      : 'The person left the question you asked to you. Keep to what you assumed, say so in one short sentence, and carry on.'}\n${CLOSE}\n${said}`
}

const HEAD = /<ambio-answer id="([^"]*)"(?: about="([^"]*)")? question="([^"]*)"( left="yes")?>[\s\S]*?<\/ambio-answer>\s*/g

/** The answers a message carries, or nothing when it is not one Ambio wrote. Whitespace may have been folded on the way. */
export function questionAnswers(text: string | undefined): QuestionAnswer[] | undefined {
  if (!text?.startsWith(OPEN)) return undefined
  const heads = [...text.matchAll(HEAD)]
  if (!heads.length || heads[0].index !== 0) return undefined
  return heads.map((head, index) => ({
    id: decode(head[1]), ...(head[2] ? { about: decode(head[2]) } : {}), question: decode(head[3]),
    answer: head[4] ? '' : text.slice(head.index + head[0].length, heads[index + 1]?.index).trim(),
  }))
}

export const answeredTitle = (answer: Pick<QuestionAnswer, 'about' | 'answer'>, name = answer.about) =>
  answer.answer ? `You answered${name ? ` on ${name}` : ''}` : `You left it to the agent${name ? ` on ${name}` : ''}`

/** What stands for an answer the person left to the agent: the button they pressed. */
export const LEFT_TO_AGENT = 'You decide'

/** The same in one line, for lists, copying and search. */
export const answersLine = (answers: readonly QuestionAnswer[]) =>
  answers.map(item => `${answeredTitle(item)}: ${item.question}${item.answer ? ` ${item.answer}` : ''}`).join('\n')

/** Whether the agent has the answer yet, in words. */
export function receiptLine(question: Pick<PinnedQuestion, 'state' | 'afterTurn' | 'agent'>): string {
  if (question.state === 'received') return `${question.agent} received it`
  return question.afterTurn ? `${question.agent} reads it when this turn ends` : `Sending to ${question.agent}…`
}
