// A stand-in Claude Code for agent-teams.spec.ts, spoken to through the Agent
// SDK like the real one. As a team's lead it hands a task to the executor
// through Ambio's team endpoint (the one its Ambio MCP server would call), and
// answers when results come back. As an executor on the model "tired" it is out
// of usage; on any other model it builds the widget.
const crypto = require('node:crypto')
const fs = require('node:fs')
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
// Flags come as --name value or --name=value.
const arg = name => { const index = args.indexOf(name); if (index >= 0) return args[index + 1]; return args.find(item => item.startsWith(`${name}=`))?.slice(name.length + 1) }
const model = arg('--model') ?? ''
const session = arg('--resume') ?? arg('--session-id') ?? crypto.randomUUID()
let team
try {
  const config = JSON.parse(arg('--mcp-config') ?? '{}')
  const env = (config.mcpServers ?? config).ambio?.env ?? {}
  if (env.AMBIO_TEAM_URL && env.AMBIO_TEAM_TOKEN) team = { url: env.AMBIO_TEAM_URL, token: env.AMBIO_TEAM_TOKEN }
} catch { /* no Ambio server */ }
const log = text => { if (process.env.AMBIO_TEST_TEAM_LOG) fs.appendFileSync(process.env.AMBIO_TEST_TEAM_LOG, `${new Date().toISOString()} ${model || 'default'} ${text}\n`) }
const out = message => console.log(JSON.stringify(message))
const say = text => out({ type: 'assistant', session_id: session, message: { content: [{ type: 'text', text }] } })
const done = (text = 'ok') => out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session })

async function turn(prompt) {
  if (prompt.includes('Results from your team.')) {
    log('lead woken with results')
    say('The widget is built and checked.')
    return done('The widget is built and checked.')
  }
  if (prompt.includes('You lead an Ambio team')) {
    log(`lead delegating (endpoint ${team ? 'given' : 'missing'}, ${arg('--resume') ? 'session continued' : 'new session'})`)
    if (!team) log(`args ${JSON.stringify(args).slice(0, 3000)}`)
    let status = 0
    if (team) {
      const response = await fetch(`${team.url}/team`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${team.token}` },
        body: JSON.stringify({ op: 'delegate', args: { role: 'executor', title: 'Build the widget', task: 'Build the widget in widget.txt and report what you did.' } }),
      })
      status = response.status
      log(`delegate answered ${status} ${await response.text()}`)
    }
    say(status === 200 ? 'I handed the widget to the executor.' : `The team did not take the task (${status}).`)
    return done()
  }
  if (prompt.includes('You no longer lead an Ambio team')) {
    log(`working alone (endpoint ${team ? 'given' : 'missing'}, ${arg('--resume') ? 'session continued' : 'new session'})`)
    say('Finished it myself.')
    return done('Finished it myself.')
  }
  if (model === 'tired') {
    log('executor out of usage')
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: 'five_hour' } })
    return out({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your usage limit.", session_id: session })
  }
  log('executor building')
  // Long enough for the person to see the task pinned while it works.
  say('Building the widget.')
  await new Promise(resolve => setTimeout(resolve, 2500))
  fs.writeFileSync('widget.txt', 'widget\n')
  // Answered as real executors do: headings, a long command, a code block and long inline names.
  const report = ['Built the widget in widget.txt.', '', '### Checks run', '- `python -m pytest -q tests/test_interpolate.py::test_shortest_angle_delta_wraps_across_the_minus_180_boundary`', '', '```text', '.'.repeat(160) + ' [100%]', '34 passed in 0.07s', '```', '', 'Left for the lead: export `normalize_angle_into_half_open_interval_minus_180_to_180` from `pose_engine/__init__.py`.'].join('\n')
  say(report)
  return done(report)
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    const response = message.request.subtype === 'initialize'
      ? { commands: [], agents: [], models: [], account: {}, output_style: 'default', available_output_styles: ['default'] } : {}
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } })
    if (message.request.subtype === 'initialize') out({ type: 'system', subtype: 'init', session_id: session })
    if (message.request.subtype === 'interrupt') out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Interrupted'] })
    return
  }
  if (message.type !== 'user') return
  const content = message.message.content
  const prompt = typeof content === 'string' ? content : content.map(block => block.text ?? '').join('\n')
  out({ type: 'user', isReplay: true, uuid: message.uuid, message: message.message })
  void turn(prompt).catch(error => { log(`error ${error}`); out({ type: 'result', subtype: 'success', is_error: true, result: String(error) }) })
})
