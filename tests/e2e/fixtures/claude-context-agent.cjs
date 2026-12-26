// A stand-in Claude Code for context-meter.spec.ts. Its context is nearly full
// after the first message; the next one compacts it once the file "compact" is there.
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('2.1.322 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') {
  if (args[1] === 'status') console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'fixture@example.com', subscriptionType: 'pro' }))
  process.exit(0)
}
const resume = args.findIndex(arg => arg.startsWith('--resume'))
const resumed = resume >= 0
const session = resumed ? args[resume].split('=')[1] ?? args[resume + 1] : require('node:crypto').randomUUID()
const out = message => console.log(JSON.stringify({ session_id: session, ...message }))
let messages = 133_500
const context = () => {
  const categories = [['system_prompt', 'System prompt', 6_100], ['system_tools', 'System tools', 16_400], ['messages', 'Messages', messages]]
    .map(([id, name, tokens]) => ({ id, name, tokens, color: 'x', kind: 'used' }))
  const totalTokens = categories.reduce((sum, row) => sum + row.tokens, 0)
  return { categories: [...categories, { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33_000, color: 'x', kind: 'buffer' }], totalTokens, maxTokens: 200_000, rawMaxTokens: 200_000, percentage: Math.round(totalTokens / 2000), isAutoCompactEnabled: true }
}
// One finished step, so the compaction has work on both sides of it.
const step = (id, file) => call(id, 'Read', { file_path: file })
const text = said => out({ type: 'assistant', session_id: session, message: { role: 'assistant', content: [{ type: 'text', text: said }] } })
const call = (id, name, input) => {
  out({ type: 'assistant', session_id: session, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
  out({ type: 'user', session_id: session, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
}
const say = text => {
  out({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } })
  out({ type: 'result', subtype: 'success', is_error: false, result: text })
}
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    const { subtype } = message.request
    const response = subtype === 'initialize' ? { commands: [], agents: [], models: [], account: {}, output_style: 'default', available_output_styles: [] }
      : subtype === 'get_context_usage' ? context() : {}
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } })
    return
  }
  if (message.type !== 'user') return
  if (!resumed) return say('Ported.')
  if (JSON.stringify(message.message).includes('Tidy up')) {
    const long = `cd services/download && node scripts/verify-retry.mjs --attempts 5 \\\n  --backoff exponential --report ${'reports/retry-'.repeat(8)}out.json`
    text('First the calls that go together.')
    call('t1', 'Read', { file_path: 'download.ts' }); call('t2', 'Bash', { command: long })
    call('t3', 'mcp__unity__capture', { view: 'Scene' }); call('t4', 'Grep', { pattern: 'backoff' })
    text('Then one on its own.')
    call('t5', 'Bash', { command: long })
    return say('Tidied.')
  }
  step('s1', 'before.ts')
  out({ type: 'system', subtype: 'status', status: 'compacting' })
  const timer = setInterval(() => {
    if (!fs.existsSync('compact')) return
    clearInterval(timer); messages = 0
    out({ type: 'system', subtype: 'status', status: null, compact_result: 'success' })
    out({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', compact_metadata: { trigger: 'auto', pre_tokens: 171_000, post_tokens: 22_000 } })
    step('s2', 'after.ts')
    const ending = setInterval(() => {
      if (!fs.existsSync('finish')) return
      clearInterval(ending)
      say('Shared the backoff helper.')
    }, 50)
  }, 50)
}).on('close', () => process.exit(0))
