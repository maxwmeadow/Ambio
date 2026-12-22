// A stand-in Claude Code for memory.spec.ts. Asked to remember something, it
// says which instruction files it loaded, then writes a note and its index
// line to its own memory, each after the PreToolUse hook the SDK registered.
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('2.1.322 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') {
  if (args[1] === 'status') console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'fixture@example.com', subscriptionType: 'pro' }))
  process.exit(0)
}
const session = require('node:crypto').randomUUID()
const out = message => console.log(JSON.stringify(message))
const memory = process.env.AMBIO_FIXTURE_MEMORY
let hooks = {}
const waiting = new Map()
let asked = 0
const hook = (name, input) => Promise.all((hooks[name] ?? []).flatMap(matcher => matcher.hookCallbackIds ?? []).map(callback_id => new Promise(resolve => {
  const request_id = `hook-${++asked}`
  waiting.set(request_id, resolve)
  out({ type: 'control_request', request_id, request: { subtype: 'hook_callback', callback_id, input: { hook_event_name: name, session_id: session, transcript_path: '', cwd: process.cwd(), ...input } } })
})))
const write = async (name, content) => {
  const file_path = path.join(memory, name)
  await hook('PreToolUse', { tool_name: 'Write', tool_input: { file_path, content }, tool_use_id: name })
  fs.mkdirSync(memory, { recursive: true })
  fs.writeFileSync(file_path, content)
}
process.stdin.on('end', () => process.exit(0))
require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
  const message = JSON.parse(line)
  if (message.type === 'control_response') { waiting.get(message.response.request_id)?.(); return }
  if (message.type === 'control_request') {
    if (message.request.subtype === 'initialize') hooks = message.request.hooks ?? {}
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: message.request.subtype === 'initialize' ? { commands: [], agents: [], models: [], account: {}, output_style: 'default', available_output_styles: [] } : {} } })
    return
  }
  if (message.type !== 'user') return
  for (const name of ['CLAUDE.md', 'AGENTS.md']) await hook('InstructionsLoaded', { file_path: path.join(process.cwd(), name), memory_type: 'Project', load_reason: 'session_start' })
  await write('screenshots.md', '---\nname: screenshots\ndescription: Show a screenshot first\nmetadata:\n  type: feedback\n---\n\nTake a screenshot before saying a canvas fix is done.\n')
  await write('MEMORY.md', `${fs.readFileSync(path.join(memory, 'MEMORY.md'), 'utf8')}- [Show a screenshot before calling a fix done](screenshots.md)\n`)
  const text = 'I will show one from now on.'
  out({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session })
})
