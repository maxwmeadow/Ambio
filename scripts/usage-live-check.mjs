// Reads each installed client's usage the way /usage does, to check the
// readers against real installs. Run: node scripts/usage-live-check.mjs
import { findDeliveryCli } from '../electron/agentDelivery.ts'
import { clientUsage } from '../electron/agentUsage.ts'

const hosts = ['claude-code', 'codex', 'antigravity-cli', 'copilot-cli', 'cursor-cli', 'grok', 'muse', 'devin-cli']
const results = await Promise.all(hosts.map(async hostId => {
  const launcher = findDeliveryCli(hostId)
  if (!launcher) return { hostId, installed: false }
  const started = Date.now()
  const usage = await clientUsage(hostId, hostId, launcher)
  return { hostId, installed: true, ms: Date.now() - started, state: usage.state, plan: usage.plan, windows: usage.windows.map(w => `${w.label} ${w.usedPercent}% ${w.resetsAt ?? w.resetsText ?? ''}`), note: usage.note, text: usage.text?.slice(0, 200) }
}))
for (const result of results) console.log(JSON.stringify(result))
