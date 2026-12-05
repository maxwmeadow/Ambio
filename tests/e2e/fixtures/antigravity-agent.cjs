// Native ACP and print peer. No vendor service or credentials are used.
const fs = require('node:fs')
const path = require('node:path')
const lines = require('node:readline')
// The catalog read switches models too, and runs with no capture file in unit tests.
const capture = value => { if (process.env.AMBIO_AGY_CAPTURE) fs.appendFileSync(process.env.AMBIO_AGY_CAPTURE, JSON.stringify(value) + '\n') }
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('Antigravity CLI 1.5.0'); process.exit(0) }
if (args.includes('models')) {
  capture({ catalog: 'print' })
  if (process.env.AMBIO_AGY_FIXTURE_PRINT_FAILURE === '1') process.exit(1)
  const modelList = process.env.AMBIO_AGY_FIXTURE_MODEL_LIST
  console.log(modelList ? fs.readFileSync(modelList, 'utf8') : 'gemini-fixture-high\tGemini Fixture High\ngemini-fixture-low\tGemini Fixture Low\nclaude-fixture\tClaude Fixture')
  process.exit(0)
}
// agy's usage: its weekly and 5-hour buckets, no turn. 1.5.22 answers
// `agy usage --json`; 1.5.6 answered /usage in print mode.
const usageCommand = { name: 'usage', data: { groups: [
  { name: 'Gemini Models', buckets: [
    { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.12, reset_time: '2026-11-17T17:47:55Z' },
    { id: 'gemini-5h', window: '5h', remaining_fraction: 0.6, reset_time: '2026-11-12T09:52:50Z' },
  ] },
] } }
if (args[0] === 'usage') {
  console.log(JSON.stringify({ command: usageCommand }))
  process.exit(0)
}
if (args.includes('-p') && args[args.indexOf('-p') + 1] === '/usage') {
  console.log(JSON.stringify({ event: 'command_result', command: usageCommand }))
  process.exit(0)
}
if (args.includes('-p')) { capture({ transport: 'print', args }); console.log(JSON.stringify({ event: 'init', init: { conversation_id: 'print-session' } })); process.exit(0) }
if (!args.includes('acp')) throw new Error('Expected native acp command')
const sessionId = 'acp-session'
// Like agy 1.5.5: the thinking level is an option of the current model only,
// so it disappears when the session switches to a model without one.
let currentModel = 'gemini-fixture'
const optionsFor = value => [
  { id: 'model', category: 'model', options: [{ value: 'gemini-fixture', name: 'Gemini Fixture' }, { value: 'plain-fixture', name: 'Plain Fixture' }], currentValue: value },
  ...(value === 'gemini-fixture' ? [{ id: 'thought_level', category: 'thought_level', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }], currentValue: 'high' }] : []),
]
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
const update = update => send({ method: 'session/update', params: { sessionId, update } })
let promptId
const mapping = !!process.env.AMBIO_MAPPING_ATTEMPT
// A later conversation (after the steered one) ends its turn after the edit.
const steeredBefore = () => fs.existsSync(process.env.AMBIO_AGY_CAPTURE) && fs.readFileSync(process.env.AMBIO_AGY_CAPTURE, 'utf8').includes('"steering"')
const usage = { inputTokens: 100, outputTokens: 7, cachedReadTokens: 0, thoughtTokens: 2, totalTokens: 107 }
const activityGate = process.env.AMBIO_AGY_ACTIVITY_GATE
async function waitForActivity(phase) {
  while (activityGate && !fs.existsSync(`${activityGate}-${phase}`)) await new Promise(resolve => setTimeout(resolve, 25))
}
const reader = lines.createInterface({ input: process.stdin })
reader.on('line', async line => {
  const { id, method, params, result } = JSON.parse(line)
  // What agy 1.5.6 declares: it takes images and embedded resources in a prompt.
  if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} }, promptCapabilities: { image: true, audio: false, embeddedContext: true } } } })
  if (method === 'session/new' || method === 'session/resume') {
    if (params.mcpServers.length) capture({ transport: 'acp', resumed: method === 'session/resume', mcpServers: params.mcpServers, cwd: params.cwd })
    else capture({ catalog: 'acp' })
    currentModel = 'gemini-fixture'
    const configOptions = optionsFor(currentModel)
    // A conversation can report only its current model. A discovery session
    // still reports the account's full selection.
    if (params.mcpServers.length && process.env.AMBIO_AGY_FIXTURE_SCOPED_MODELS === '1') {
      configOptions[0].options = configOptions[0].options.filter(option => option.value === currentModel)
    }
    send({ id, result: { sessionId, configOptions, models: { availableModels: [{ modelId: 'gemini-fixture-high', name: 'Gemini Fixture High' }, { modelId: 'gemini-fixture-low', name: 'Gemini Fixture Low' }] }, modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }] } } })
    // agy sends its commands as soon as a session opens.
    update({ sessionUpdate: 'available_commands_update', availableCommands: [
      { name: 'plan', description: 'Plan carefully before executing a task.' },
      { name: 'goal', description: 'Run until the specified goal is completely finished.' },
      ...(params.mcpServers.length ? [{ name: 'project-context', description: 'Show this session’s project context', input: { hint: '<scope>' } }] : []),
    ] })
    return
  }
  if (method === 'session/close') return send({ id, result: {} })
  if (method === 'session/set_config_option') {
    capture({ configId: params.configId, value: params.value })
    if (params.configId === 'model') currentModel = params.value
    return send({ id, result: { configOptions: optionsFor(currentModel) } })
  }
  if (method === 'session/set_mode') return send({ id, result: {} })
  if (method === 'session/prompt') {
    // A command the person called arrives first, on its own; it just finishes.
    if (params.prompt[0].text.startsWith('/')) {
      capture({ command: params.prompt[0].text })
      if (params.prompt[0].text.startsWith('/project-context')) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Project context from the native command.' } })
      send({ id, result: { stopReason: 'end_turn', usage } })
      return
    }
    if (mapping && promptId) {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Continued in ${params.sessionId}: ${params.prompt[0].text}` } })
      return send({ id, result: { stopReason: 'end_turn', usage } })
    }
    if (promptId) {
      capture({ steering: params.prompt[0].text })
      // Match agy's lifecycle: original returns before the replacement reply.
      send({ id: promptId, result: { stopReason: 'end_turn', usage } })
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Corrected ' } })
      if (activityGate) await waitForActivity('reply')
      else await new Promise(resolve => setTimeout(resolve, 400))
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fixture reply.' } })
      send({ id, result: { stopReason: 'end_turn', usage } })
      return
    }
    promptId = id
    capture({ prompt: params.prompt[0].text, blocks: params.prompt.map(block => block.type) })
    // What agy 1.5 sends before it edits, as it sends it: thinking, a skill
    // read titled "File <relative path>" with the same file as an absolute
    // location, an Ambio call titled "Run mcp_ambio_…", and a read that fails.
    const skill = path.join(require('node:os').homedir(), '.gemini', 'config', 'skills', 'ambio-inbox', 'SKILL.md')
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'The fixture needs one approved line; checking what Ambio knows first.' } })
    if (activityGate) {
      await waitForActivity('think')
      update({ sessionUpdate: 'tool_call', toolCallId: 'check', kind: 'execute', title: 'Run fixture check', status: 'in_progress' })
      await waitForActivity('tool')
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'check', status: 'completed' })
      await waitForActivity('continue')
      update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'The first command finished. Now I can read the files and check the architecture.' } })
    }
    update({ sessionUpdate: 'tool_call', toolCallId: 'skill', kind: 'read', title: 'File ../../.gemini/config/skills/ambio-inbox/SKILL.md', status: 'in_progress', locations: [{ path: skill }] })
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'skill', status: 'completed' })
    update({ sessionUpdate: 'tool_call', toolCallId: 'arch', kind: 'execute', title: 'Run mcp_ambio_get_architecture', status: 'in_progress', rawInput: { op: 'overview' } })
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'arch', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '3 systems: Canvas Renderer, MCP Server, archd Daemon' } }] })
    update({ sessionUpdate: 'tool_call', toolCallId: 'missing', kind: 'read', title: 'File notes/missing.md', status: 'in_progress', locations: [{ path: path.join(process.cwd(), 'notes', 'missing.md') }] })
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'missing', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'File not found' } }] })
    if (mapping) {
      update({ sessionUpdate: 'tool_call', toolCallId: 'command', kind: 'execute', title: 'Run long command', status: 'in_progress' })
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'command', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Command failed to run: The filename or extension is too long.' } }] })
    }
    update({ sessionUpdate: 'tool_call', toolCallId: 'edit', kind: 'edit', title: 'Edit fixture.txt', status: 'pending' })
    return send({ id: 777, method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 'edit', kind: 'edit', title: 'Edit fixture.txt' }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } })
  }
  if (id === 777 && result) {
    capture({ permission: result.outcome })
    if (result.outcome.optionId === 'yes') {
      fs.writeFileSync(path.join(process.cwd(), 'fixture.txt'), 'approved')
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', title: 'Edit fixture.txt', status: 'completed', content: [{ type: 'diff', path: 'fixture.txt', oldText: null, newText: 'approved' }] })
    }
    if (mapping) {
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', status: 'failed' })
      return send({ id: promptId, result: { stopReason: 'cancelled', usage } })
    }
    if (steeredBefore()) send({ id: promptId, result: { stopReason: 'end_turn', usage } })
    return
  }
  if (method === 'session/cancel') { capture({ cancelled: true }); send({ id: promptId, result: { stopReason: 'cancelled' } }); return }
  if (id !== undefined) send({ id, error: { code: -32601, message: 'Unsupported fixture method' } })
})
reader.on('close', () => process.exit(0))
