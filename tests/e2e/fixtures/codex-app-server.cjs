const fs = require('node:fs')
const readline = require('node:readline')
const version = '0.162.1'
if (process.argv.includes('--version')) {
  fs.writeSync(1, `codex-cli ${version}\n`)
  process.exit(0)
}
const send = value => process.stdout.write(JSON.stringify(value) + '\n')
const session = 'codex-fixture-thread'
let turn = '', nextTurn = 0
let captured
const capture = () => {
  fs.writeFileSync('captured-codex.tmp', JSON.stringify(captured))
  fs.renameSync('captured-codex.tmp', 'captured-codex.json')
}
const mode = () => { try { return JSON.parse(fs.readFileSync('codex-fixture-mode.json', 'utf8')).mode } catch { return 'complete' } }
const notify = (method, params) => send({ method, params: { threadId: session, turnId: turn, ...params } })
const complete = (status = 'completed') => {
  notify('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 12, cachedInputTokens: 4, outputTokens: 3, reasoningOutputTokens: 1, totalTokens: 15 } } })
  notify('item/completed', { item: { id: 'shell', type: 'commandExecution', command: 'fixture check', aggregatedOutput: 'check passed', exitCode: 0, status: 'completed' } })
  notify('turn/completed', { turn: { id: turn, status } })
}
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line)
  const reply = result => send({ id: m.id, result })
  if (m.method === 'initialize') return reply({ userAgent: `codex/${version}` })
  if (m.method === 'skills/list') return reply({ data: [] })
  if (m.method === 'model/list') return reply({ data: [{ model: 'fixture', displayName: 'Fixture model', defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] }], nextCursor: null })
  if (m.method === 'thread/start' || m.method === 'thread/resume') {
    captured = { args: process.argv.slice(2), cwd: process.cwd(), workspace: process.env.AMBIO_WORKSPACE_ID, setup: m.params, resumed: m.method === 'thread/resume', corrections: [] }
    return reply({ thread: { id: m.params.threadId ?? session }, approvalPolicy: m.params.approvalPolicy, approvalsReviewer: m.params.approvalsReviewer, sandbox: { type: m.params.sandbox === 'workspace-write' ? 'workspaceWrite' : m.params.sandbox === 'read-only' ? 'readOnly' : 'dangerFullAccess' } })
  }
  if (m.method === 'review/start') {
    turn = `review-${++nextTurn}`; captured.review = m.params; capture()
    reply({ turn: { id: turn } }); notify('turn/started', { turn: { id: turn } })
    notify('item/completed', { item: { id: 'review-result', type: 'exitedReviewMode', review: 'Fixture native review found no issues.' } })
    return notify('turn/completed', { turn: { id: turn, status: 'completed' } })
  }
  if (m.method === 'thread/compact/start') {
    turn = `compact-${++nextTurn}`; captured.compact = m.params; capture()
    reply({}); notify('turn/started', { turn: { id: turn } })
    return setTimeout(() => notify('turn/completed', { turn: { id: turn, status: 'completed' } }), 150)
  }
  if (m.method === 'turn/start') {
    turn = `turn-${++nextTurn}`
    captured.prompt = m.params.input[0].text; captured.turn = turn; captured.effort = m.params.effort; capture()
    reply({ turn: { id: turn } }); notify('turn/started', { turn: { id: turn } })
    notify('item/agentMessage/delta', { itemId: 'text', delta: 'Fixture is reading ' })
    setTimeout(() => notify('item/agentMessage/delta', { itemId: 'text', delta: 'the project.' }), 180)
    notify('item/started', { item: { id: 'shell', type: 'commandExecution', command: 'fixture check', status: 'inProgress' } })
    if (mode() === 'hold') {
      const read = { id: 'read-app', type: 'commandExecution', command: 'read app.ts', commandActions: [{ type: 'read', path: 'app.ts' }] }
      setTimeout(() => notify('item/started', { item: { ...read, status: 'inProgress' } }), 1050)
      // Keep the live map mark available until the desktop test has checked it.
      const finishRead = setInterval(() => {
        if (!fs.existsSync('finish-read.flag')) return
        clearInterval(finishRead)
        notify('item/completed', { item: { ...read, exitCode: 0, status: 'completed' } })
      }, 50)
      finishRead.unref()
    }
    if (captured.setup.approvalsReviewer === 'auto_review') {
      notify('item/autoApprovalReview/started', { reviewId: 'auto-1', review: { status: 'inProgress' } })
      notify('item/autoApprovalReview/completed', { reviewId: 'auto-1', review: { status: 'approved', rationale: 'Harmless fixture operation.' } })
    }
    if (mode() === 'history') for (let i = 0; i < 4500; i++) notify('item/completed', { item: { id: `step-${i}`, type: 'agentMessage', text: `History item ${i}` } })
    if (mode() === 'subagent') {
      send({ method: 'thread/started', params: { thread: { id: 'child', parentThreadId: session, agentNickname: 'Reviewer', agentRole: 'explorer' } } })
      notify('item/completed', { item: { id: 'collab', type: 'collabAgentToolCall', senderThreadId: session, receiverThreadIds: ['child'], tool: 'spawnAgent', status: 'completed', prompt: 'Inspect the fixture', agentsStates: { child: { status: 'completed' } } } })
    }
    if (mode() === 'async-question') {
      // Codex's request_user_input_async: a message carrying its choices, and the turn goes on.
      notify('item/completed', { item: { id: 'ask', type: 'agentMessage', delivery: 'async', text: 'May I stop Play mode?\n- Yes, stop it\n- Keep playing', questions: [{ title: 'May I stop Play mode?', options: ['Yes, stop it', 'Keep playing'] }] } })
      notify('item/completed', { item: { id: 'step', type: 'commandExecution', command: 'stage changes', exitCode: 0, status: 'completed' } })
      return
    }
    if (mode() === 'approval') return send({ id: 900, method: 'item/commandExecution/requestApproval', params: { threadId: session, turnId: turn, itemId: 'shell', command: 'fixture check', cwd: process.cwd(), reason: 'Fixture access request' } })
    if (mode() === 'question') return send({ id: 901, method: 'item/tool/requestUserInput', params: { threadId: session, turnId: turn, itemId: 'question', questions: [{ id: 'color', header: 'Color', question: 'Which color should the fixture use?', isOther: true, isSecret: false, options: [{ label: 'Blue', description: 'Use the cool color' }, { label: 'Red', description: 'Use the warm color' }] }, { id: 'reason', header: 'Reason', question: 'Why this color?', isOther: true, isSecret: false, options: null }] } })
    if (mode() === 'fail') return setTimeout(() => { notify('turn/completed', { turn: { id: turn, status: 'failed', error: { message: 'Fixture quota error' } } }); process.exitCode = 0 }, 300)
    if (mode() !== 'hold') setTimeout(() => complete(), 350)
    return
  }
  if (m.method === 'turn/steer') {
    captured.corrections.push(m.params); capture(); reply({ turnId: turn })
    if (mode() === 'async-question') notify('item/completed', { item: { id: 'heard', type: 'agentMessage', text: 'Stopping it now.' } })
    if (mode() !== 'hold') return complete()
    // Nothing left to do but think about it.
    notify('item/completed', { item: { id: 'text', type: 'agentMessage', text: 'Fixture is reading the project.' } })
    notify('item/completed', { item: { id: 'shell', type: 'commandExecution', command: 'fixture check', aggregatedOutput: 'check passed', exitCode: 0, status: 'completed' } })
    return
  }
  if (m.method === 'turn/interrupt') { captured.interrupted = true; capture(); reply({}); return complete('interrupted') }
  if (m.id === 900 && m.result) { captured.decision = m.result.decision; capture(); return complete() }
  if (m.id === 901) { captured.questionReply = m.result ?? m.error; capture(); return complete() }
  // As Codex does: a request it does not know is refused, not left waiting.
  if (m.method && m.id !== undefined) send({ id: m.id, error: { code: -32601, message: `Unknown method ${m.method}` } })
}).on('close', () => process.exit())
