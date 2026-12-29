// A stand-in Claude Code for background-tasks.spec.ts. Its first message starts
// two commands in the background; the file "finish" ends one of them, which
// makes it speak by itself. It also keeps a to-do list, which only its first
// reply touches. Asked to work until its usage runs out, it stops mid-turn.
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('2.1.322 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') {
  if (args[1] === 'status') console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'fixture@example.com', subscriptionType: 'pro' }))
  process.exit(0)
}
const session = require('node:crypto').randomUUID()
const out = message => console.log(JSON.stringify(message))
const tasks = new Map()
const list = () => out({ type: 'system', subtype: 'background_tasks_changed', session_id: session, tasks: [...tasks].map(([task_id, description]) => ({ task_id, description, task_type: 'local_bash' })) })
const say = text => {
  out({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session })
}
const end = (id, status) => { tasks.delete(id); list(); out({ type: 'system', subtype: 'task_notification', session_id: session, task_id: id, status, summary: '' }) }
const call = (id, name, input, detail) => {
  out({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name, input }] } })
  out({ type: 'user', session_id: session, parent_tool_use_id: null, tool_use_result: detail, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
}
let closed = false
const leave = () => { if (closed && !tasks.size) process.exit(0) }
process.stdin.on('end', () => { closed = true; leave() })
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    const { subtype, task_id } = message.request
    const response = subtype === 'initialize' ? { commands: [], agents: [], models: [], account: {}, output_style: 'default', available_output_styles: [] }
      : subtype === 'get_task_output' ? { output: 'ready on 5173' } : {}
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } })
    if (subtype === 'stop_task') { end(task_id, 'stopped'); leave() }
    return
  }
  if (message.type !== 'user') return
  const asked = JSON.stringify(message.message.content)
  if (asked.includes('Continue where you left off')) return say('Back to it, and done.')
  if (asked.includes('until your usage runs out')) {
    out({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'thinking', thinking: 'Working out which rooms count as indoors.' }] } })
    call('look', 'Bash', { command: 'npm run rooms' }, {})
    out({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'The rooms are sealed. Writing the shelter finder next.' }] } })
    return setTimeout(() => {
      const said = "You've hit your 5-hour limit, resets 7:50am (America/New_York)"
      out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: 'five_hour' } })
      out({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'text', text: said }] } })
      out({ type: 'result', subtype: 'success', is_error: true, result: said, session_id: session })
    }, 3000)
  }
  if (tasks.size) return say('Heard you while they run.')
  const steps = [['Read how sessions are saved', 'Reading how sessions are saved'], ['Move every caller over to the new session store', 'Moving every caller over to the new session store'], ['Run the checks', 'Running the checks']]
  steps.forEach(([subject, activeForm], index) => call(`new-${index}`, 'TaskCreate', { subject, description: subject, activeForm }, { task: { id: String(index + 1), subject } }))
  call('did-1', 'TaskUpdate', { taskId: '1', status: 'completed' }, { success: true, taskId: '1' })
  call('on-2', 'TaskUpdate', { taskId: '2', status: 'in_progress' }, { success: true, taskId: '2' })
  for (const [id, command] of [['t', 'npm test'], ['s', 'npm run dev']]) {
    out({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: `use-${id}`, name: 'Bash', input: { command, run_in_background: true } }] } })
    tasks.set(id, command); list()
    out({ type: 'system', subtype: 'task_started', session_id: session, task_id: id, tool_use_id: `use-${id}`, description: command })
    out({ type: 'user', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: `use-${id}`, content: `Command running in background with ID: ${id}` }] } })
  }
  const timer = setInterval(() => {
    if (!fs.existsSync('finish')) return
    clearInterval(timer); end('t', 'completed'); say('The tests passed.')
  }, 50)
  say('Both are running.')
})
