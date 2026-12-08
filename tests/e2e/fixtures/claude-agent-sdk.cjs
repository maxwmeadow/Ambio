const fs = require('node:fs')
const readline = require('node:readline')
const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.log('2.1.322 (Claude Code)')
  process.exit(0)
}
// A spec that tests sign-in names an account file: Claude is signed in while
// it exists. Without one, the stand-in is always signed in.
const account = process.env.AMBIO_TEST_CLAUDE_ACCOUNT
const signedIn = !account || fs.existsSync(account)
if (args[0] === 'auth') {
  if (args[1] === 'status') {
    console.log(JSON.stringify({ loggedIn: signedIn, authMethod: 'claude.ai', email: 'fixture@example.com', subscriptionType: 'pro' }))
    process.exit(signedIn ? 0 : 1)
  }
  if (args[1] === 'login') {
    console.log('Opening browser to sign in')
    console.log("If the browser didn't open, visit: https://claude.com/oauth")
    console.log('Paste code here if prompted > ')
    readline.createInterface({ input: process.stdin }).once('line', code => {
      if (code !== 'fixture-code') process.exit(1)
      if (account) fs.writeFileSync(account, '')
      process.exit(0)
    })
    return
  }
  if (args[1] === 'logout') {
    if (account) fs.rmSync(account, { force: true })
    process.exit(0)
  }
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
      ? { commands: process.env.AMBIO_FIXTURE_COMMANDS ? [{ name: 'context', description: 'Show context', argumentHint: '<scope>' }]
        : [{ name: 'deploy', description: 'Run the fixture deployment', argumentHint: '<environment>' }], agents: [], models: [], account: {}, output_style: 'default', available_output_styles: ['default'] } : {}
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } })
    if (message.request.subtype === 'initialize') out({ type: 'system', subtype: 'init', session_id: streaming ? 'stream-session' : session })
    if (message.request.subtype === 'interrupt') result(true)
    return
  }
  if (message.type !== 'user') return
  const prompt = message.message.content
  out({ type: 'user', isReplay: true, uuid: message.uuid, message: message.message })
  if (process.env.AMBIO_FIXTURE_COMMANDS) {
    if (prompt === '/context') {
      out({ type: 'system', subtype: 'commands_changed', commands: [{ name: 'updated', description: 'Changed inventory', argumentHint: '' }], session_id: 'fixture' })
    }
    result(prompt === '/context refused')
    return
  }
  if (!signedIn || (streaming && prompt === 'signed-out')) {
    const text = 'Not logged in. Please run /login'
    out({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text }] } })
    out({ type: 'result', subtype: 'success', is_error: true, result: text })
    return
  }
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
