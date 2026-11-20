const fs = require('node:fs')
const readline = require('node:readline')
const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.log('2.1.322 (Claude Code)')
  process.exit(0)
}
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'fixture@example.com', subscriptionType: 'pro' }))
  process.exit(0)
}
const out = message => console.log(JSON.stringify(message))
const result = (error = false) => out(error
  ? { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Interrupted'] }
  : { type: 'result', subtype: 'success', is_error: false, result: 'ok' })
const session = args[args.indexOf('--resume') + 1]
const streaming = process.env.AMBIO_WORKSPACE_ID === 'ws'
let first = true

readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    const response = message.request.subtype === 'initialize'
      ? { commands: [], agents: [], models: [], account: {}, output_style: 'default', available_output_styles: ['default'] } : {}
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } })
    if (message.request.subtype === 'initialize') out({ type: 'system', subtype: 'init', session_id: streaming ? 'stream-session' : session })
    if (message.request.subtype === 'interrupt') result(true)
    return
  }
  if (message.type !== 'user') return
  const prompt = message.message.content
  out({ type: 'user', isReplay: true, uuid: message.uuid, message: message.message })
  if (streaming) {
    if (prompt === 'signed-out') {
      const text = 'Not logged in. Please run /login'
      out({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text }] } })
      out({ type: 'result', subtype: 'success', is_error: true, result: text })
      return
    }
    out({ type: 'assistant', session_id: 'stream-session', message: { content: [{ type: 'text', text: 'heard ' + prompt }] } })
    for (const text of ['Still ', 'writing']) out({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
    if (prompt !== 'p') result()
  } else if (first) {
    first = false
    fs.writeFileSync('captured-claude-code.json', JSON.stringify({ args, prompt, cwd: process.cwd(), workspace: process.env.AMBIO_WORKSPACE_ID }))
    if (fs.existsSync('steer.flag')) out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Working on the fixture.' }] } })
    else result()
  } else out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Heard: ' + prompt }] } })
})
