import type { PermissionQuestion } from './claudeAgentSdk.ts'

/**
 * An ACP agent's questions to the person, as the questions the conversation
 * shows (archd's permission desk), and the person's answers as the reply the
 * agent expects. Agents ask with a form (`elicitation/create`, a small JSON
 * schema); Grok asks with a method of its own.
 */

type Questions = NonNullable<PermissionQuestion['questions']>
type Answers = Record<string, string>

export interface AgentForm {
  questions: Questions
  /** What the agent is sent for these answers, keyed by question. */
  reply(answers: Answers): Record<string, unknown>
  /** What it is sent when the person does not answer. */
  declined: Record<string, unknown>
}

/** Text cut to a number of bytes, which is how archd measures its limits. */
export function fit(text: string, bytes: number): string {
  if (Buffer.byteLength(text) <= bytes) return text
  let kept = text.slice(0, bytes)
  while (Buffer.byteLength(kept) > bytes - 3) kept = kept.slice(0, -1)
  return `${kept.replace(/[\uD800-\uDBFF]$/, '')}…`
}

const text = (value: unknown, bytes: number) => typeof value === 'string' ? fit(value.trim(), bytes) : ''

/** The choices in an answer to a "pick several" question, which arrive joined by commas, and the person's own words after them. */
function chosen(answer: string, labels: string[]): { picked: string[]; own: string } {
  const picked: string[] = []
  let rest = answer
  const longest = [...labels].sort((a, b) => b.length - a.length)
  for (;;) {
    const label = longest.find(item => !picked.includes(item) && (rest === item || rest.startsWith(`${item}, `)))
    if (!label) return { picked, own: rest }
    picked.push(label)
    rest = rest.slice(label.length + 2)
  }
}

/** Every question needs its own text: answers come back under it. */
function distinct(question: string, key: string, taken: Set<string>): string {
  let name = question || key
  for (let copy = 2; taken.has(name); copy++) name = `${question || key} (${copy})`
  taken.add(name)
  return name
}

/** Antigravity's message only counts its questions; the questions themselves are the field titles. */
const COUNTS_QUESTIONS = /^the agent has (?:a|\d+) questions?\.?$/i

/** A form request's questions, or nothing for a form with no field a person can fill in here. */
export function elicitationForm(params: any): AgentForm | undefined {
  const properties: Record<string, any> = params?.requestedSchema?.properties
  if (!properties || typeof properties !== 'object' || params.mode && params.mode !== 'form') return undefined
  // `<field>_other` takes the person's own words for the field beside it.
  const beside = (key: string) => Object.hasOwn(properties, `${key}_other`) ? `${key}_other` : undefined
  const fields = Object.entries(properties).filter(([key, schema]) => schema && typeof schema === 'object'
    && !(key.endsWith('_other') && Object.hasOwn(properties, key.slice(0, -'_other'.length))))
  if (!fields.length) return undefined
  const message = COUNTS_QUESTIONS.test(String(params.message ?? '').trim()) ? '' : text(params.message, 1000)
  const taken = new Set<string>()
  const entries = fields.map(([key, schema], index) => {
    const multiple = schema.type === 'array'
    const source = multiple ? schema.items ?? {} : schema
    const listed: any[] | undefined = source.oneOf ?? source.anyOf
    const options: Array<{ label: string; value: unknown; description?: string }> = schema.type === 'boolean'
      ? [{ label: 'Yes', value: true }, { label: 'No', value: false }]
      : Array.isArray(listed) ? listed.map(item => ({ label: text(item?.title ?? String(item?.const ?? ''), 200), value: item?.const, ...(item?.description ? { description: text(item.description, 1000) } : {}) }))
        : Array.isArray(source.enum) ? source.enum.map((value: unknown, at: number) => ({ label: text(source.enumNames?.[at] ?? String(value), 200), value })) : []
    const title = text(schema.title, 900) || text(schema.description, 900)
    const alone = fields.length === 1 && message
    const header = alone ? (title !== message ? title : '') : index === 0 ? message : ''
    return {
      key, type: schema.type as string, multiple, options: options.filter(option => option.label), other: beside(key),
      question: distinct(alone ? text(message, 900) : title, key, taken), header: text(header, 120),
    }
  })
  return {
    questions: entries.map(entry => ({
      question: entry.question, ...(entry.header ? { header: entry.header } : {}), ...(entry.multiple ? { multiSelect: true } : {}),
      ...(entry.options.length ? { options: entry.options.map(({ label, description }) => ({ label, ...(description ? { description } : {}) })) } : {}),
    })),
    reply(answers) {
      const content: Record<string, unknown> = {}
      for (const { key, type, multiple, options, other, question } of entries) {
        const answer = answers[question]?.trim()
        if (!answer) continue
        const valueOf = (label: string) => options.find(option => option.label === label)?.value
        const { picked, own } = multiple ? chosen(answer, options.map(option => option.label))
          : options.some(option => option.label === answer) ? { picked: [answer], own: '' } : { picked: [], own: answer }
        // One field or the other: Antigravity drops choices that come with words of the person's own.
        if (own && other) content[other] = answer
        else if (multiple) content[key] = [...picked.map(valueOf), ...(own ? [own] : [])]
        else if (picked.length) content[key] = valueOf(picked[0])
        else if (type === 'number' || type === 'integer') { if (Number.isFinite(Number(own))) content[key] = Number(own) }
        else if (type !== 'boolean') content[key] = own
      }
      return { action: 'accept', content }
    },
    declined: { action: 'decline' },
  }
}

/** Muse's questions (`userInput/request`): answers are choice labels, or words of up to 500 characters. */
export function museForm(params: any): AgentForm | undefined {
  const asked: any[] = Array.isArray(params?.questions) ? params.questions.filter((item: any) => typeof item?.id === 'string' && (item.question || item.header)) : []
  if (!asked.length) return undefined
  const taken = new Set<string>()
  const entries = asked.map((item, index) => ({
    id: item.id as string, question: distinct(text(item.question || item.header, 900), `Question ${index + 1}`, taken),
    header: item.question ? text(item.header, 120) : '', multiple: item.selection?.mode === 'multiple',
    options: (Array.isArray(item.options) ? item.options : []).flatMap((option: any) => typeof option?.label === 'string' && option.label.trim()
      ? [{ native: option.label as string, label: text(option.label, 200), ...(option.description ? { description: text(option.description, 1000) } : {}) }] : []) as Array<{ native: string; label: string; description?: string }>,
  }))
  return {
    questions: entries.map(({ question, header, multiple, options }) => ({
      question, ...(header ? { header } : {}), ...(multiple ? { multiSelect: true } : {}),
      ...(options.length ? { options: options.map(({ label, description }) => ({ label, ...(description ? { description } : {}) })) } : {}),
    })),
    reply(answers) {
      return { answers: entries.flatMap(({ id, question, multiple, options }): Array<Record<string, unknown>> => {
        const answer = answers[question]?.trim()
        if (!answer) return []
        const labels = options.map(option => option.label)
        const { picked, own } = multiple ? chosen(answer, labels) : labels.includes(answer) ? { picked: [answer], own: '' } : { picked: [], own: answer }
        const native = picked.map(label => options.find(option => option.label === label)!.native)
        const words = own.slice(0, 500)
        if (!native.length) return [{ questionId: id, freeText: words }]
        return [{ questionId: id, ...(multiple ? { selectedLabels: native } : { selectedLabel: native[0] }), ...(words ? { note: words } : {}) }]
      }) }
    },
    declined: {},
  }
}

/** Grok's own question request (`x.ai/ask_user_question`): answers are choice labels, with typed words as a note beside them. */
export function grokForm(params: any): AgentForm | undefined {
  const asked: any[] = Array.isArray(params?.questions) ? params.questions.filter((item: any) => typeof item?.question === 'string' && item.question.trim()) : []
  if (!asked.length) return undefined
  const taken = new Set<string>()
  const entries = asked.map((item, index) => ({
    asked: item.question as string, question: distinct(text(item.question, 900), `Question ${index + 1}`, taken), multiple: item.multiSelect === true,
    options: (Array.isArray(item.options) ? item.options : []).flatMap((option: any) => typeof option?.label === 'string' && option.label.trim()
      ? [{ native: option.label as string, label: text(option.label, 200), ...(option.description ? { description: text(option.description, 1000) } : {}) }] : []) as Array<{ native: string; label: string; description?: string }>,
  }))
  return {
    questions: entries.map(({ question, multiple, options }) => ({
      question, ...(multiple ? { multiSelect: true } : {}),
      ...(options.length ? { options: options.map(({ label, description }) => ({ label, ...(description ? { description } : {}) })) } : {}),
    })),
    reply(answers) {
      const selected: Array<[string, string[]]> = [], notes: Array<[string, { notes: string }]> = []
      for (const entry of entries) {
        const answer = answers[entry.question]?.trim()
        if (!answer) continue
        const labels = entry.options.map(option => option.label)
        const { picked, own } = entry.multiple ? chosen(answer, labels) : labels.includes(answer) ? { picked: [answer], own: '' } : { picked: [], own: answer }
        selected.push([entry.asked, picked.length ? picked.map(label => entry.options.find(option => option.label === label)!.native) : ['Other']])
        if (own) notes.push([entry.asked, { notes: own }])
      }
      return { outcome: 'accepted', answers: Object.fromEntries(selected), ...(notes.length ? { annotations: Object.fromEntries(notes) } : {}) }
    },
    declined: { outcome: 'cancelled' },
  }
}
