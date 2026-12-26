# Agent teams: a thinking lead, executing agents, and usage limits handled everywhere

Status: built (2026-12-01, branch `claude/agent-teams`). How it works now is in docs/ARCHITECTURE.md (Agent teams and usage limits); §12 and the WORK.md inbox hold what is left.

This is the working plan for the whole feature. It is long on purpose: it is
what keeps the implementation oriented across many commits. Keep it current
as decisions change; when the feature ships, the parts that describe how it
works move into docs/ARCHITECTURE.md and this file goes to docs/history/.

## 1. What we are building

A **team** is a saved pairing of agents. One **lead** thinks: it reads the
request, plans (on a sheet when that helps), splits the work, hands parts of
it to **executors**, checks what comes back and answers the person. The
executors do the work they are handed. Each role is a client (Claude Code,
Codex, Antigravity, Ambio chat on any connection, Copilot, Cursor, Devin,
Grok, Muse, and any client added later) with a model and thinking level, and
each role has **backups** in order, used when the one before it is out of
usage or unavailable.

Example: *Opus lead*: Claude Code with Opus 5.5 (high) leads; the executor
is Antigravity with Gemini 4 Hydrogen, then Codex with GPT-6 Luna, then
Ambio chat on the ChatGPT connection; a reviewer role is Codex with
GPT-6 Luna.

The person picks a team in the composer's existing Client row, exactly where
they pick a single agent today, and writes their request. One conversation
shows the lead's thinking and every executor's work as it happens.

Separately, and for **every** conversation (team or not, every client):
when an agent runs out of usage, Ambio says so plainly, says when it resets,
and resumes the conversation by itself when the limit resets.

## 2. Why now, and what we learned

- **Google's terms (2026-11-30/12-01).** Calling the unmodified agy harness
  from another harness is allowed: as a subagent, over ACP, or headless
  (`agy -p`). Still banned: using Antigravity's OAuth tokens outside its
  runtime, using it as a raw model proxy, pooling accounts. Ambio only ever
  starts the person's installed, unmodified `agy`, signed in by `agy` itself,
  so teams that use Antigravity are inside the rules. (Read through news
  quotes; check https://antigravity.google/terms/ before release.)
- **T3 Code** (source read 2026-12-01): a lead calls `delegate_task(task,
  target, isolation, mode)`; a child starts with only the brief and no parent
  history; a finished child wakes the lead, which is told never to poll; the
  lead uses its own native subagents for same-provider work and the T3 tool
  only across providers or checkouts. Each adapter classifies `usage_limit`
  failures with a reset time and a worker resumes after the reset. Its weak
  spots, which we fix: a single global fallback model; the lead may name any
  model, and in t3code#29470 a lead escalated to an expensive "max" model on
  its own after a usage limit and spent ~100M tokens (closed "not planned").
- **Codex** has native `spawn_agent` subagents (depth 1 by default); **Claude
  Code** has subagents and agent teams. Both warn subagents multiply tokens.
- **Token discipline** (Fowler, "The Orchestrator's Tax"; Anthropic's
  subagent guide): 2 to 4 agents per wave; children return short results, not
  transcripts; never pull a child's log into the lead; work that shares files
  or a mental model stays together; pass instructions by reference.

## 3. What Ambio already has (as of `ef8ce72e`)

- Agents run side by side everywhere (DECISIONS 2026-11-24): any number of
  runs and chats in one folder or in their own worktrees.
- No Ask/Propose/Build; `/plan` asks for a plan for one message (2026-11-23).
- One conversation is an archd thread (`canvas_outbox`, `threadId`) for CLI
  clients, or a chat conversation (`agentChat.ts`, OpenCode) for Ambio chat.
  A CLI turn is a canvas message (`POST /api/canvas/send`) delivered by
  `deliver()` in `electron/main.ts` to `DeliveryRunner` with a driver from
  `agentDrivers.ts`.
- Every run gets Ambio's MCP server with `AMBIO_WORKSPACE_ID` and
  `AMBIO_THREAD_ID` (`mcpEnvironment`). Ambio chat's harness gets one MCP
  server per project.
- The session strip (`sessionStripModel.ts`), agent cursors per thread
  (`agentCursors.ts`), a map per branch, Review Changes by conversation,
  `/usage` readings per client (`agentUsage.ts`, `UsagePanel`).
- **Missing:** linking runs to a lead; classifying a failure as "out of
  usage"; resuming after a reset.

## 4. Decisions (made for this build; change here if Max disagrees)

| # | Decision |
|---|---|
| D1 | The lead delegates **by role**, never by model. Ambio resolves the role to the team's candidate list. The lead cannot reach a model the team does not list. |
| D2 | Children start in the **lead's checkout** by default; a team can choose **own worktree** per child. Worktree changes are never applied automatically: the person applies them from the branch menu or Review Changes, as today. |
| D3 | At most **3 children at once** per team conversation (setting, 1 to 6). Children cannot delegate (depth 1). Each child runs at the access level the person set for its own agent, else the lead's (DECISIONS 2026-12-02; this replaced a cap at the lead's level). |
| D4 | When the lead runs out: switch to the next backup lead if the team has one; otherwise wait for the reset and resume. When every candidate of a role is out: wait for the earliest reset and resume, and say so. Never fall outside the list. |
| D5 | Auto-resume after a usage reset is **on by default for every conversation**, with a Settings → Agents switch and a per-turn "Don't resume". |
| D6 | Any client Ambio runs can be a lead or an executor. Agents in other apps cannot be in a team (Ambio cannot start their turns). |
| D7 | The lead is woken by a new turn in its own conversation when a child finishes (works for every client); clients that take messages mid-turn get the result steered into the running turn instead. |
| D8 | Teams are global (one list, `~/.ambio/teams.json`), usable in any project. |

## 5. Data

### 5.1 Team presets (`src/shared/agentTeams.ts`, stored by main)

```ts
interface TeamMember {           // one candidate
  client: string                 // 'claude-code' | 'codex' | ... | 'ambio-chat'
  connection?: string            // Ambio chat: the connection (provider id)
  model?: string                 // unset: the client's default
  thinking?: string              // only if the model lists it
}
interface TeamRole {
  id: string                     // 'executor' | 'reviewer' | 'researcher' | custom slug
  name: string                   // shown to the lead and the person
  purpose: string                // one line, given to the lead: when to use this role
  candidates: TeamMember[]       // in order; the first available one runs
}
interface AgentTeam {
  id: string
  name: string                   // "Opus lead"
  lead: TeamMember[]             // the lead and its backups, in order
  roles: TeamRole[]              // at least one executing role
  maxChildren: number            // default 3
  isolation: 'shared' | 'worktree'
  createdAt: number; updatedAt: number
}
```

Validation: at least one lead candidate and one role with one candidate;
role ids unique slugs; clients must be runnable (Ambio chat or a CLI client);
1 <= maxChildren <= 6.

### 5.2 Team sessions (per workspace, `~/.ambio/teams/<workspace>.json`)

```ts
interface TeamSession {
  id: string                     // 'team-…'
  workspaceId: string
  teamId: string; teamName: string
  team: AgentTeam                // as last saved: an edit reaches its conversations (DECISIONS 2026-12-25)
  lead: { threadId: string; client: string; candidate: number; chatId?: string }
  tasks: TeamTask[]
  createdAt: number; updatedAt: number
}
interface TeamTask {
  id: string                     // 'task-…'
  role: string
  title: string                  // short, from the lead
  brief: string                  // what the lead wrote (kept for continuation briefs)
  sheetId?: string
  isolation: 'shared' | 'worktree'
  state: 'starting' | 'working' | 'waiting-reset' | 'done' | 'failed' | 'stopped'
  attempts: TeamAttempt[]        // one per candidate tried
  result?: TeamResult
  delivered: boolean             // the lead has received the result
  createdAt: number; updatedAt: number
}
interface TeamAttempt {
  candidate: number              // index into the role's candidates
  member: TeamMember
  threadId: string               // child conversation (CLI thread or chat:<id>)
  chatId?: string
  runKey?: string
  state: 'working' | 'done' | 'failed' | 'stopped' | 'out-of-usage'
  failure?: AgentFailure
  startedAt: number; endedAt?: number
}
interface TeamResult {
  outcome: 'done' | 'partial' | 'failed' | 'stopped'
  summary: string                // the child's final reply, capped (2,000 tokens ~ 8,000 chars)
  filesChanged: string[]         // from the run's file steps
  worktree?: { path: string; branch?: string }
  attempts: number
}
```

### 5.3 Failures (`src/shared/agentFailure.ts`)

```ts
type AgentFailureClass = 'usage_limit' | 'auth' | 'provider' | 'transient' | 'other'
interface AgentFailure {
  class: AgentFailureClass
  message: string                // plain, for the person
  resetAt?: string               // ISO, when known
  retryable: boolean
}
```

`DeliveryEvent` gains `failure?: AgentFailure` on error events; `DeliveryRun`
gains `failure?: AgentFailure`; `ChatConversation` gains `failure?`.

### 5.4 Resume schedule (`~/.ambio/resume.json`)

```ts
interface ResumeEntry {
  id: string
  workspaceId: string
  kind: 'cli' | 'chat' | 'team-task' | 'team-lead'
  threadId: string               // or chat:<id>
  client: string; model?: string
  resetAt?: string               // known reset
  nextCheckAt: number            // when to look again (unknown reset: backoff)
  attempts: number
  createdAt: number
  failedTurn: string             // message/turn id that ran out, so a person's later message cancels it
}
```

## 6. Usage limits, everywhere

### 6.1 Detection (every client, every path)

`electron/agentFailure.ts` exports `classifyFailure(text, hints)` and
per-driver adapters. Specific signals first, a careful text classifier as the
universal fallback, so a client added later is covered without new code:

| Client | Signal |
|---|---|
| Claude Code (SDK) | `rate_limit_event` messages (`rateLimitType`, `resetsAt` seconds) and result `api_error_status: 429`; text "usage limit", "You've hit your … limit · resets 10pm" |
| Codex App Server | `codexErrorInfo` `usageLimitExceeded` (also in turn errors), HTTP 429; `account/rateLimits/read` for the reset |
| Codex exec | `turn.failed` text "usage limit"/429 |
| Antigravity ACP | stop reason `refusal` with QUOTA_EXHAUSTED, `RESOURCE_EXHAUSTED`, 429 in error text |
| Antigravity print | same strings in the stream / stderr |
| Ambio chat | provider 429, ChatGPT `subscription_sharing_usage_limit_exceeded`, `insufficient_quota`, `rate_limit_exceeded` |
| Copilot, Cursor, Devin, Grok, Muse, any ACP/MSP client | the generic classifier over the error text and stop reasons |

Generic classifier: usage words (`usage limit`, `rate limit`, `quota`,
`limit reached`, `out of (credits|usage)`, `RESOURCE_EXHAUSTED`, `429`,
`too many requests`, `resets`) without a negating auth word; reset parsing
for "resets 10pm", "resets Nov 12, 4:29am", "try again in 3h 20m", "in 45
minutes", "at 2026-12-01T21:00:00Z", Unix seconds. Unknown reset: use the
client's `/usage` reading (earliest window at 100% with a future reset).

### 6.2 What the person sees

A turn that ran out ends with a quiet line in its card (no red error):
"Claude Code is out of usage. It resets at 10:00 pm; Ambio will continue
then." with **Continue now**, **Don't continue**, and **Switch model**
(opens the composer's model row). In a team, the line names what happened
next: "Antigravity is out of usage until 9:00 pm, so Codex (GPT-6 Luna)
continued this task."

### 6.3 Auto-resume (`electron/resumeScheduler.ts`)

- On a classified `usage_limit` (not in teams' fallback path), schedule a
  `ResumeEntry`. Known reset: fire at reset + 60 s (+ small jitter). Unknown:
  first check after 15 min, then 30, 60, 120, capped at 4 h, giving up after
  24 h. A check reads `/usage` where the client has one; if still exhausted,
  reschedule.
- Firing sends "Continue where you left off. You ran out of usage before
  finishing." as a new turn in the same conversation with the same client,
  model and access (CLI: canvas message + `deliver`; chat: `agentChat.send`;
  team lead/task: through the team engine).
- Cancelled when the person sends anything in that conversation, stops it,
  deletes it, presses Don't continue, or turns the setting off.
- Survives restarts (file-backed, re-armed on start). Never fires while the
  same conversation is working.
- Settings → Agents: "When an agent runs out of usage: Continue when it
  resets / Leave it for me".

## 7. The team engine (`electron/agentTeams.ts`)

### 7.1 Lifecycle

1. **Start.** The composer sends a message with a team as the client. The
   renderer creates the lead's conversation as usual for the lead's first
   candidate (a CLI thread, or an Ambio chat conversation) and records the
   team in the message (`DeliveryRequest.teamId` / `ChatSendInput.teamId`).
   Main creates a `TeamSession` bound to that thread on first use.
2. **Lead turn.** The lead gets the request plus the **team brief** (7.4)
   and the `team` MCP tool (7.2). It works like any agent.
3. **Delegate.** The lead calls `team delegate`. The engine picks the role's
   first available candidate (7.5), creates the child conversation, sends the
   brief as its first message, and returns `{ task, status: 'working' }` at
   once (async). Mode `wait` blocks up to 120 s and returns the result if the
   child is done by then.
4. **Child works.** It is an ordinary conversation of its own client: its
   own cursor, its own steps, its own permission cards, its own Review
   Changes entry. Its questions and approvals also flag the lead's card.
5. **Child ends.** The engine builds a `TeamResult` from the run (final
   reply, files from file steps, worktree) and marks the task done.
6. **Wake.** If the lead's turn is running and its client takes messages
   mid-turn, the result is steered in. Otherwise, when the lead is idle (or
   its turn ends), the engine starts a lead turn whose message is the result
   (7.6). Results that land together are batched into one wake.
7. **Answer.** The lead verifies (sheet comparison, tests) and answers the
   person, or delegates follow-ups.
8. **Stop.** Stopping the lead stops its working children. Stopping a child
   tells the lead the task was stopped.

### 7.2 The `team` MCP tool (lead only)

Advertised only to a lead: the MCP server lists it when `AMBIO_TEAM_URL` and
`AMBIO_TEAM_TOKEN` are in its environment (CLI leads get a per-session token;
Ambio chat's harness gets a per-project token and OpenCode's agent
permissions show the tool only to the `ambio-team` agent). Everyone else pays
nothing for it. One tool, ops (the MCP surface budget prefers ops):

- `roles`: the team's roles with name and purpose (no models, so the lead
  cannot ask for them). Called once.
- `delegate`: `{ role, task, title?, sheet?, isolation?, mode? }` returns
  `{ task, status, next }`.
- `status`: `{ task? }` returns one task (or all) with state, attempts in
  words, and the result summary when done. Never a transcript.
- `send`: `{ task, message }`: a follow-up to a child (steers a running one,
  else a new turn in the child's conversation).
- `cancel`: `{ task }`.

The MCP server forwards each call to main's team endpoint (loopback HTTP,
token-checked, like the tools gateway), which owns the engine.

### 7.3 Children

- CLI child: a new archd thread `team-<task>` with the brief as an addressed
  canvas message (`threadId` set, mode empty), delivered through the same
  `deliver()` as the composer (so drivers, models, access, worktrees,
  receipts, history and cursors all apply).
- Ambio chat child: a new chat conversation on the candidate's connection and
  model, sent through `agentChat.send`.
- Children are listed under their lead, not in the conversation list (the
  engine knows child threads; the renderer filters them out and shows them
  in the lead's conversation). The session strip shows a child square beside
  its lead.

### 7.4 The team brief (once per lead session, again after compaction)

Short, given as the system/append text where the client has one (Claude SDK
`systemPrompt.append`, Codex developer instructions, Ambio chat system text)
or prefixed to the first prompt for print/ACP clients:

- You lead a team: <roles with purpose>. Use `team delegate` for work a role
  fits, and lean towards handing work over; keep what is quicker to do than
  to describe and what needs the lead's judgement or tools. Use your own
  subagents for quick same-client exploration.
- Write each brief to stand alone: the goal, the files or systems, the
  constraints, how to check it, what to report. Attach the sheet when you
  drew the plan on one. Do not paste history.
- At most N tasks at once. Do not split work that touches the same files.
- Do not poll. A finished task wakes you with its result. End your turn when
  you are waiting and have nothing else to do.
- Check returned work before you answer the person.
- Never ask for a model; roles decide models.

Children get a **child note** prefixed to their brief: you are doing one task
for a lead; do it yourself (no delegation); finish with a short report:
outcome, files changed, checks run and their results, anything left.

### 7.5 Choosing a candidate

For a role (or the lead): the first candidate that is installed and signed
in (where knowable), not marked out of usage in this session, and whose
cached `/usage` reading is not at 100% with a future reset. A borderline
reading only warns. If none qualifies, the task waits for the earliest known
reset (state `waiting-reset`) and the lead is told.

### 7.6 Wakes and continuation briefs

- Wake message (to the lead): "Results from your team." then per task:
  title, role, who did it ("Codex, GPT-6 Luna, after Antigravity ran out"),
  outcome, files changed, the summary. Capped; a longer summary says where
  the full reply is (`team status`).
- Continuation brief (to a backup executor): the original brief, then "A
  previous attempt by <client> stopped because it ran out of usage. Its last
  report: <capped>. Files it changed: <list>. Continue from there; the
  changes are already in the checkout." Same checkout or worktree, so partial
  work survives.
- Lead failover: a new lead conversation is not created; the lead thread
  continues on the backup client (Ambio holds the conversation, so the
  backup gets the history Ambio already sends to a fresh session) plus a
  team state note: the request, the tasks and their states/results.

## 8. In the conversation (the team view)

A delegation is a conversation of its own (DECISIONS 2026-12-26). The lead's
chat mentions it in one line, and every place that shows it opens that
conversation. What a line says, where it goes and the order of tasks are
shared by the desktop and the phone (`src/shared/teamTasks.ts`).

- **In the lead's chat**: one line per delegation, under the turn that handed
  it out (`delegationsByTurn`), or, once it came back while a turn still
  worked, in that turn's work at that point (`tasksReturned`): agent logo, role, title, a still dot and time
  while it works, a tick and how long it took when done. Failed, stopped, needs
  you and out of usage say so in words. It never moves, docks or expands. A
  request it waits on shows its card under the line, so the person can answer
  without leaving the lead.
- **Running now**: a button beside the agent counts the team's tasks and the
  background tasks under way, gold when a task needs the person and gone with
  nothing running. Its list has a Team part and a Background tasks part, each
  row with its own Stop; a team row opens the conversation.
- **The delegation's conversation**: the task's title with the lead's title
  above it as the way back, its own agent in the composer, and the lead's
  message labelled "From the lead" without Ambio's instructions
  (`delegationIn`). "X ran out of usage. Y continued." is one line.
- **Sessions**: the first thing under a lead is one count line, "1 of 7 team
  tasks working" or "7 team tasks", gold when one needs the person. It is
  closed at first and opens to the tasks: working and waiting, then the newest
  finished, dimmer. Opening a delegation unfolds it. Tasks can be renamed there,
  not pinned or deleted. On the phone one that needs the person is also under
  Needs you, while its lead stays under Working.
- **Phone rows**: titles are one line, with the status and time under them; the
  unread dot is on the right, so it never moves the tree; a folded row says
  "3 sessions" beside its status. Cards sit 8px from the screen's edges, chats
  14px, the composer 8px.
- **Motion**: a line fades in once. Nothing sweeps, pulses or slides.
- **Wake turns** (results going back to the lead) are not shown; the task's own
  conversation has them.
- The composer's Client row lists **Teams** above single clients; the
  closed button shows the team name. Settings → Agents → Teams edits them.
- **A team can take over an open conversation** (DECISIONS 2026-12-24). Choosing
  one there binds it with the next message (`bindLead`), in the same thread.
  Its lead must be able to go on (`canTakeOver`): agents Ambio runs hand a
  conversation to each other, and an Ambio chat conversation goes to a lead on
  the same connection. Any other team says "Starts a new conversation". A
  session the lead continues is given the brief once (`lead.briefPending`).
- **Editing a team, or choosing another, reaches a conversation it leads**
  (DECISIONS 2026-12-25). Tasks already handed out keep the agents they started
  with. Choosing one agent takes the conversation back once the team's tasks
  have ended (`leave`); the tasks stay in it to be read.
- **On the phone** the host tells every client who leads a conversation
  (`ConversationSummary.team`, reported as `engine.teamed` from the team
  engine), so the picker and lists show the team. Messages go to `team:<id>`,
  and the host sends them to whoever leads now, at the level it was given.

## 9. Universal clients

- A **team member** may be any CLI client (`CLI_CLIENTS`) Ambio can run, or
  Ambio chat on any saved connection. New clients join by being added to
  `CLI_CLIENTS` with a driver; nothing in teams names clients.
- Every client gets Ambio's MCP server, so every client can lead. Waking is
  a new turn (works everywhere); mid-turn steering is used where the driver
  has it (`canSteer`).
- Model and thinking lists come from `agent:models` / chat catalogs; a team
  member may leave them unset.
- Usage detection: specific adapters where known, the generic classifier for
  every other client.

## 10. Phases

1. **Failures and auto-resume** (useful alone). `agentFailure.ts`, driver and
   chat hooks, `DeliveryRun.failure`, turn card line and actions,
   `resumeScheduler.ts`, setting, tests.
2. **Team presets.** Shared types and validation, main store and IPC,
   Settings → Agents → Teams editor, composer Client row with Teams.
3. **Engine and tool.** `agentTeams.ts`, team endpoint, `team` MCP tool and
   its gating, lead brief per client, CLI and chat children, wakes,
   candidate choice, stop cascade.
4. **Team view.** Team header, task cards with live child activity, wake
   rows, child filtering, strip nesting.
5. **Fallbacks.** Executor chains with continuation briefs, lead failover,
   waiting for resets inside teams.
6. **Docs and checks.** ARCHITECTURE, DECISIONS, CHANGELOG, WORK, MCP surface
   budget, unit tests per module, an Electron journey with stand-in agents
   (lead delegates, child runs out, backup continues, lead wakes), full
   suites.

## 11. Tests

- `agentFailure.test.mjs`: each client's real error shapes and the generic
  classifier, reset parsing (relative, clock, dates, epochs), no false
  positives on auth errors and ordinary text mentioning limits.
- `resumeScheduler.test.mjs`: schedule, backoff, cancel on new message,
  restart recovery, never while working.
- `agentTeams.test.mjs`: validation, candidate choice, delegate/status/
  cancel, wake batching, continuation brief, lead failover, maxChildren,
  depth 1, access cap, model escalation refused.
- MCP: `team` listed only with the env, forwards ops, budget test.
- Renderer models: team header and task card state words.
- Electron e2e with stand-in agents: a team with a stand-in lead that calls
  `team delegate`, a stand-in executor that reports a usage limit, a backup
  that finishes, and the lead woken with the result, all visible in one
  conversation.

## 12. Open questions for later

- Showing each child's map changes on its own branch map vs. the lead's.
- Letting a lead ask the person to approve a costlier backup.
- Team-level budgets (tokens per conversation).
- Agents in other apps as leads through Ambio's tools (they could call
  `team`, but Ambio cannot wake them).
