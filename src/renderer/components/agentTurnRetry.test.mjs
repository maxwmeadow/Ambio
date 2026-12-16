import assert from 'node:assert/strict'
import test from 'node:test'
import { buildTurnRetryPlan } from './agentTurnRetry.ts'

test('launch failures retry the existing work order in place', () => {
  const plan = buildTurnRetryPlan({
    message: {
      id: 'msg-1',
      threadId: 'thread-1',
      note: '/review',
      plan: false,
      selection: '["ambio://file/f1?label=a.ts"]',
      sheetId: 'sheet-1',
    },
    run: {
      state: 'launch-failed',
      hostId: 'codex',
      model: 'gpt-5-codex',
      thinking: 'high',
      codexTransport: 'app-server',
      command: { name: 'review', args: '', standalone: true, hostId: 'codex' },
    },
    access: 'auto',
    id: 'unused-new-id',
  })

  assert.deepEqual(plan, {
    mode: 'relaunch',
    messageId: 'msg-1',
    hostId: 'codex',
    model: 'gpt-5-codex',
    options: {
      thinking: 'high',
      access: 'auto',
      codexTransport: 'app-server',
      command: { name: 'review', args: '', standalone: true, hostId: 'codex' },
    },
  })
})

test('failed or interrupted runs resend as a new turn in the same thread while preserving attachments', () => {
  const plan = buildTurnRetryPlan({
    message: {
      id: 'msg-1',
      note: 'Explain this game to me',
      plan: true,
      selection: '["ambio://file/f1?label=a.ts","ambio://path/%2Ftmp%2Fimg.png?label=img.png"]',
      sheetId: 'sheet-1',
      codeChecks: [{ state: 'disagrees', now: 'still', sent: { fileId: 'f1', kind: 'folder', label: 'a' } }],
    },
    run: {
      state: 'failed',
      hostId: 'claude-code',
      model: 'haiku',
      thinking: 'medium',
    },
    access: 'edits',
    id: 'msg-2',
  })

  assert.deepEqual(plan, {
    mode: 'resend',
    draft: {
      id: 'msg-2',
      note: 'Explain this game to me',
      plan: true,
      selection: ['ambio://file/f1?label=a.ts', 'ambio://path/%2Ftmp%2Fimg.png?label=img.png'],
      sheetId: 'sheet-1',
      hostId: 'claude-code',
      codeFitFileIds: ['f1'],
      threadId: 'msg-1',
      model: 'haiku',
      thinking: 'medium',
      where: 'here',
      access: 'edits',
    },
  })
})

test('legacy codex /review without command text preserves codexReview when resending', () => {
  const plan = buildTurnRetryPlan({
    message: {
      id: 'msg-1',
      threadId: 'thread-1',
      note: 'Check my branch',
      plan: false,
      selection: '[]',
      sheetId: null,
    },
    run: {
      state: 'completed',
      hostId: 'codex',
      codexTransport: 'app-server',
      command: { name: 'review', args: '', standalone: true, hostId: 'codex' },
    },
    access: 'confirm',
    id: 'msg-2',
  })

  assert.equal(plan.mode, 'resend')
  assert.equal(plan.draft.codexReview, true)
  assert.equal(plan.draft.command, undefined)
  assert.equal(plan.draft.threadId, 'thread-1')
})
