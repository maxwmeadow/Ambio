// A stand-in Claude Code for agent-sessions.spec.ts, spoken to through the
// Agent SDK like the real one. Told to split work off, it starts a session
// through Ambio's sessions endpoint (the one its Ambio MCP server would call).
const crypto = require('node:crypto')
const readline = require('node:readline')
const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.log('2.1.322 (Claude Code)')
  process.exit(0)
}
if (args[0] === 'auth') {
  if (args[1] === 'status') console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'fixture@example.com', subscriptionType: 'pro' }))
  process.exit(0)
}
const arg = name => { const index = args.indexOf(name); if (index >= 0) return args[index + 1]; return args.find(item => item.startsWith(`${name}=`))?.slice(name.length + 1) }
const session = arg('--resume') ?? arg('--session-id') ?? crypto.randomUUID()
const config = JSON.parse(arg('--mcp-config') ?? '{}')
const env = (config.mcpServers ?? config).ambio?.env ?? {}
const out = message => console.log(JSON.stringify(message))
const say = text => {
  out({ type: 'assistant', session_id: session, message: { content: [{ type: 'text', text }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session })
}
const sessions = async (op, body, tool = 'sessions') => {
  const response = await fetch(`${env.AMBIO_SESSIONS_URL}/${tool}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AMBIO_SESSIONS_TOKEN}` }, body: JSON.stringify({ op, args: body }),
  })
  return response.json()
}

const write = text => out({ type: 'assistant', session_id: session, message: { content: [{ type: 'text', text }] } })
/** Set while a turn works on after asking: the answer that reaches it. */
let hears

async function turn(prompt) {
  const answer = /^<ambio-answer [\s\S]*<\/ambio-answer>\s*([\s\S]*)$/.exec(prompt)
  if (answer) {
    if (!hears) return say(`Heard afterwards: ${answer[1] || 'my choice'}.`)
    write(`Switching to ${answer[1] || 'what I assumed'}.`)
    return hears()
  }
  // ASK {"question":...,"stay":ms}: pins a question and works on, until it hears or `stay` has passed.
  const ask = /ASK (\{.*\})/.exec(prompt)
  if (ask) {
    const { stay, ...args } = JSON.parse(ask[1])
    const heard = new Promise(resolve => { hears = resolve })
    out({ type: 'assistant', session_id: session, message: { content: [{ type: 'tool_use', id: 'ask1', name: 'mcp__ambio__screen', input: { op: 'ask', ...args } }] } })
    const asked = await sessions('ask', args, 'screen')
    out({ type: 'user', session_id: session, message: { content: [{ type: 'tool_result', tool_use_id: 'ask1', content: JSON.stringify(asked) }] } })
    write(asked.error ? `Refused: ${asked.error}` : 'I pinned a question and I am carrying on.')
    out({ type: 'assistant', session_id: session, message: { content: [{ type: 'tool_use', id: 'read1', name: 'Read', input: { file_path: 'src/cart.ts' } }] } })
    out({ type: 'user', session_id: session, message: { content: [{ type: 'tool_result', tool_use_id: 'read1', content: 'export const cart = []' }] } })
    await Promise.race([heard, new Promise(resolve => setTimeout(resolve, stay ?? 0).unref())])
    hears = undefined
    await new Promise(resolve => setTimeout(resolve, 1500))
    return say('All built.')
  }
  // SCREEN {"op":"look"}: what the screen tool answers, word for word.
  const screen = /SCREEN (\{.*\})/.exec(prompt)
  if (screen) {
    const { op, write, ...args } = JSON.parse(screen[1])
    if (write) require('node:fs').writeFileSync(write.path, write.text)
    if (args.after) await new Promise(resolve => setTimeout(resolve, args.after))
    return say('```json\n' + JSON.stringify(await sessions(op, args, 'screen')) + '\n```')
  }
  if (prompt.includes('News from other sessions.')) return say(prompt.includes('Tests written.') ? 'The tests are in.' : 'I heard nothing useful.')
  if (prompt.includes('<ambio-session ')) {
    await new Promise(resolve => setTimeout(resolve, 3000))
    return say('Tests written.')
  }
  if (prompt.includes('Look in Site')) {
    const found = await sessions('list', { project: 'Site' })
    return say(found.sessions ? `Site has ${found.sessions.length} sessions.` : `No: ${found.error ?? found.waiting}`)
  }
  if (prompt.includes('while I am out')) {
    // Its turn ends with the card still waiting, as when a client gives up on a call.
    void sessions('start', { title: 'Write the tests', message: 'Write the tests for the widget.' })
    await new Promise(resolve => setTimeout(resolve, 1500))
    return say('A card is waiting for you.')
  }
  const started = await sessions('start', { title: 'Write the tests', message: 'Write the tests for the widget.' })
  say(started.session ? 'I started a session for the tests.' : `No session: ${started.error ?? started.waiting}`)
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    const response = message.request.subtype === 'initialize'
      ? { commands: [], agents: [], models: [], account: {}, output_style: 'default', available_output_styles: ['default'] } : {}
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } })
    if (message.request.subtype === 'initialize') out({ type: 'system', subtype: 'init', session_id: session })
    return
  }
  if (message.type !== 'user') return
  const content = message.message.content
  out({ type: 'user', isReplay: true, uuid: message.uuid, message: message.message })
  void turn(typeof content === 'string' ? content : content.map(block => block.text ?? '').join('\n'))
    .catch(error => out({ type: 'result', subtype: 'success', is_error: true, result: String(error) }))
})
