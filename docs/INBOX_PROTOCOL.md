# Turns and conversations

Requests and answers in Message agent are durable project records. A request is a
turn in a conversation; Ambio keeps the conversation, whichever agent answers it.

**No inbox (DECISIONS 2026-11-16).** An agent Ambio runs (Ambio chat and every CLI
it starts) is given its turn directly, and Ambio records the answer. An agent in
another app (Claude Desktop, Cursor, VS Code, the Codex or Antigravity app) is
asked in that app: Ambio's tools are available to it and Ambio shows the map
changing beside it, but nothing is sent to it from Message agent. Before
2026-11-16 every agent claimed its turn with `get_inbox` and answered with
`reply_to_canvas`; both tools, watching, pasted handoffs and editor deep links are
gone. Stored turns and answers from that time stay readable.

## How a turn runs

1. **Send** saves the request (`/api/canvas/send`, addressed to one turn) with the
   message, its attachments and any sheet, then asks Electron to start the chosen
   agent (`agent:deliver`). Only agents Ambio runs can be chosen; with none
   chosen, Send says to choose one.
2. **Ambio holds the turn for the agent** (`holdTurn` in `electron/main.ts`). It
   claims the request itself (`/api/canvas/claim`, owner
   `ambio-run:<host>:<message>:<revision>`, or `ambio-chat:<conversation>:<message>`
   for an Ambio chat Build), reads the sent sheet context (`/api/canvas/context`)
   and renews the claim every five minutes while the agent works. The claim
   still fences the turn: a second run of the same turn, or anything else, cannot
   answer it.
3. **The agent is given everything in its prompt** (`electron/directTurn.ts`):
   the response guidance, where to work (the project or its worktree), what the
   turn is for only when it was sent with /plan (DECISIONS 2026-11-23), the
   request, requested changes when the
   person reopened an earlier answer, the attachments (paths to read, pasted text
   in full, map references by name), and the sheet as sent (a sheet over 60,000
   characters is named and read with `edit_sheet` and `get_build_plan`). A host
   that continues its own session is not given the conversation again; a fresh
   session, or one that could not be continued, is given the earlier turns,
   oldest first.
4. **The answer is what the agent last wrote.** When the run ends as completed,
   its last text is recorded as the reply (`/api/canvas/reply`), which completes
   the turn. A run that is stopped, fails or ends without writing anything lets
   its claim go (`/api/canvas/release`), so the turn can be sent again at once.
   Ambio chat's Build works the same way, from the chat's last assistant message.
5. **Review comes from what Ambio saw.** A Build's View changes shows the recorded
   code changes, map changes and the sheet comparison. Agents no longer report
   changed files or checks; replies stored before 2026-11-16 keep their
   "Agent report", labelled as supplied by the agent.

Attaching context works as before. Select files, systems, infrastructure nodes or
planned nodes on the canvas, or use **Attach context** (the paperclip, or `@`) for
sheets, systems, infrastructure, files and functions; **Files…** and **Folder…**
attach from this computer, and pasted screenshots, copied files and long pasted
text attach too. Selections use canonical IDs with a display label captured at
send time. Drafts and uncertain sends are saved per workspace, and a retried send
keeps its ID. See [SHEET_WORKFLOW.md](SHEET_WORKFLOW.md) for comparison,
implementation and checked resolution.

Agents can still use `start_work` and `update_work` to make substantial work
visible in Morning Delta and the agent log; sessions are no longer linked to a
turn, since Ambio already follows the run that answers it.

## Agents in other apps

They are connected from Settings → Agents, which installs Ambio's MCP server,
`ambio-map` and `ambio-build` (installing removes an old `ambio-inbox` skill). The
connection check setup offers asks the agent to call `get_architecture` for the
project and change nothing. What such an agent does shows on the map and in the
agent log as it calls Ambio's tools, and its sheet proposals wait under To review
like any other. A person points it at a sheet by name ("implement the Checkout
sheet"); nothing in Message agent waits for it.

## Conversations (2026-10-13)

A request is a turn in a conversation. `canvas_outbox.thread_id` groups turns
(the first turn's own ID) and `plan` records that the turn was sent with
/plan. A message from before threads is a conversation of one.
Built-in chat keeps its conversation in Electron and sends each turn to the
chat directly; the work orders its older Build turns created are grouped under
`chat:<native session ID>`, a reserved thread only an addressed Build could
start. Other unknown thread IDs and open requests cannot create one this way.
The panel shows one conversation at a time; the composer continues it, and
**New conversation** starts another. There is no mode to choose: the agent
works out from each message whether to answer, plan or build, and /plan asks
for a plan first for one message (`plan: true`). `/api/canvas/send` refuses
the retired `mode` field.

**Ambio keeps the conversation, not the host.** Not every host can continue
its own session, so a turn that starts a fresh one is given the earlier turns
in its prompt, oldest first, each with its mode, the request, the agent's reply
and the user's review. The last 20 turns are given, each request and reply
clipped to 6,000 characters, with a count of older ones left out. Cancelled
turns are left out. Archd returns them with the claim Ambio makes for the turn.

**Session continuity is an optimisation on top.** For a host Ambio starts, the
runner keeps the host's session ID per conversation and host
(`~/.ambio/delivery/sessions.json`) and continues it on the next turn. A
session that cannot be continued (expired, removed) starts the same turn fresh
when the agent had said nothing; the conversation still reaches it through
`get_inbox`.

**The mode is the permission.** A question or a proposal may read the code
and use Ambio's tools; only a build may change files. Each driver maps that to
its host (`electron/agentDrivers.ts`) and passes it on every turn.

| Host | Started as | Continues a session | Ask / Propose | Build |
| --- | --- | --- | --- | --- |
| Claude Code | `claude -p --output-format stream-json` | `--session-id` on the first turn, `--resume` after | `--permission-mode bypassPermissions` with `--disallowedTools Edit,Write,MultiEdit,NotebookEdit` | `bypassPermissions` |
| Codex | `codex exec --json`, Ambio's MCP server set to `default_tools_approval_mode="approve"`, reasoning summaries on (`model_reasoning_summary="auto"`, shown as the turn's thinking) | `codex exec resume <thread>`, sandbox given as `-c sandbox_mode=` (resume has no `--sandbox`) | read-only sandbox; on Windows `danger-full-access`, because the read-only sandbox cannot start a shell there (`codexSandbox`) | `danger-full-access` |
| Copilot CLI | An ACP session (`copilot --acp`, a public preview); `copilot --prompt` when it cannot hold one | In the ACP session; print mode reports none | `--allow-all-tools --allow-all-paths --allow-all-urls --deny-tool write` | `--yolo` |
| Cursor CLI (experimental) | `cursor-agent -p --output-format stream-json` | `--resume=<chat>` | `--mode plan` | `--force` |
| Antigravity CLI | ACP (`agy acp`) | `session/resume` or `session/load`; a session that is gone is replaced by one given the conversation | Agent's plan mode, required; edit/delete/move requests are refused | Its modes per access level; requests go to the human permission desk |
| Devin CLI | ACP (`devin acp`) | `session/resume` or `session/load` when offered | Agent's plan mode; edit/delete/move requests are refused | Every request approved |

The experimental rows are offered only when their editor (Cursor, Windsurf,
Antigravity) is set up with Ambio and the CLI is found.

What has been run for real (`mcp/e2e/conversation.live.mjs`, 2026-10-15):

- **Claude Code 2.1.198:** passes four turns: claim and reply, a follow-up
  answered from the conversation in the same session, a question that changed
  nothing, an unlisted command asked about and run once allowed, and a listed
  check run without a question.
- **Codex 0.162.1:** passes three turns, continuing its session. Needed:
  Ambio's server approved (`approval_policy="never"` otherwise refuses every
  MCP call) and the sandbox passed as config on resume. One resumed build hit
  a Codex Windows sandbox error ("setup refresh had errors") once and passed
  on the next run.
- **Antigravity CLI 1.6.1 and Copilot CLI 1.0.129 (2026-12-22):** pass five turns
  over ACP: a question, a follow-up in the same session, a lost session replaced
  by one that knew the conversation, the agent's own question answered in Ambio,
  and at Ask me a shell command asked about and run once allowed. Claude models
  over ACP were not on the account used.
- **Gemini CLI:** removed. Google moved it into Antigravity and refuses it for
  personal accounts (seen with 0.39.1).

- **Copilot CLI 1.0.98:** passes three turns as an ACP session, continuing
  the same session, with the build's shell command put to the user and run
  once allowed. Its ACP server ignores MCP servers named in `session/new`, so
  Ambio's is passed with `--additional-mcp-config` when it starts.

Cursor CLI, Grok and Devin are not installed. Those were written from
each vendor's documentation and tested against stand-in agents. Pasted
destinations (Claude Desktop, Windsurf, Antigravity, JetBrains, Zed) and
Cursor's deep link have not had a live conversation run; VS Code's link has.
Test status stays here: the panel's info button (`DESTINATION_GUIDE`) only
tells the user how to use each destination and what it can do.

**Permissions (for now: full access).** Nobody is at a started agent's
keyboard, and a refused step ends the turn, so agents Ambio runs are given every
permission they offer (decision 2026-10-19). Most Build routes run
unrestricted; Muse preserves its native sandbox/profile. The settings are: Claude
Code `--permission-mode bypassPermissions`, Codex `--sandbox
danger-full-access`, Copilot CLI `--yolo`, Cursor CLI `--force`, Grok `--sandbox off`,
Muse MSP `allowAll` with its configured sandbox, and ACP agents have every
request approved. A /plan turn may run commands but loses file editing where
the agent allows it: Claude Code `--disallowedTools Edit,Write,…`, Codex's
read-only sandbox (except on Windows, where it cannot start a shell; decision
2026-10-20), Copilot `--deny-tool write`, Cursor's ask/plan modes, ACP
edit/delete/move refused. Grok uses its
read-only sandbox plus ACP edit refusals for /plan; Muse relies on the plan
instruction. Each guide says this.

Claude Code, Codex, Antigravity, Copilot, Grok and Muse offer access levels (decisions 2026-11-04, 2026-11-05, 2026-12-22), sent
as `DeliveryRequest.access` and refused for an agent that does not list it
(`DeliveryHost.access`): `ask` runs Claude's `default` mode, `edits`
`acceptEdits`, `auto` its `auto` classifier and `full` `bypassPermissions`.
Claude runs through the Claude Agent SDK with `allowedTools: ['mcp__ambio']`
at every level but a mapping turn's: below full access each permission prompt
reaches the SDK's `canUseTool` callback, which posts it to the permission desk
(`POST /api/agent/permission`), shown as the turn's permission card and
answered allow or deny. It waits until it is answered, the turn is stopped or
the turn ends (DECISIONS 2026-12-06): the desk sends the status at once and a
space every 30 seconds until the decision, and sets `expiresAt` only when the
asker passed `waitMs`, after which no answer is a deny.
AskUserQuestion reaches the same callback at every level, so its questions
still reach the user. Ask and
Propose keep their `--disallowedTools` at every level. The ACP agents'
levels are in docs/ARCHITECTURE.md; the rest are WORK.md `agent-permission-modes`.

**Questions from the agent.** A desk request may carry `questions`
(`{question, header?, options: [{label, description?}], multiSelect?}`, at
most 8 with 12 choices each; kind `question`). It shows as a question card
where the user picks a choice, several where the question allows, or writes
their own answer, and is decided `answer` with `answers` (each question's
text to the answer, choices joined with ", ") or `deny`; allow is refused
for a question and answer for a permission. Ambio's MCP server turns Claude's
AskUserQuestion into one, waits until it is answered, and returns the
answers to Claude as `updatedInput.answers`, which Claude reads as the user's
reply. Codex structured forms (`item/tool/requestUserInput`) can use the same
request.

**A turn's requests end with it.** When a run's turn closes (finished,
stopped or exited) the runner calls `POST /api/agent/permission/cancel` with
the turn's message id: everything that turn still has waiting is refused
(`cancelled`) and its card removed, for every host. Codex and ACP turns also
abort their own waits; Claude's are held by the MCP server, which cannot tell
its turn was stopped.

**Messages during a turn.** A run that takes messages while it works
(`DeliveryRun.canSteer`: Claude Code, native Codex, Antigravity, Copilot) keeps the message box open as "Send a correction while … works":
`agent:delivery-steer` gives the message to the running turn and resolves once
the agent has accepted it, when it is recorded in the run's activity as a
`sent` event; until then the draft stays in the box. It is part of that host's
session, not of the inbox conversation, so an agent that later claims the
conversation does not see it unless the agent's reply carries it. The same
access menu sets the level for every agent that offers one (Claude Code: four
levels; native Codex: Ask me and Full access).

**Live activity.** A driver reads the host's output for what the agent says,
does and thinks (its reasoning, where the host reports it; see ARCHITECTURE). The runner keeps up to 400 events per run beside its log
(`<key>.events.jsonl`) and the panel shows the latest under the working turn.
The reply through `reply_to_canvas` is still what decides a turn is answered;
a clean process exit is not.

**Agent Client Protocol.** `electron/acpClient.ts` is a client for
[ACP](https://agentclientprotocol.com): JSON-RPC over the agent's stdio.
Ambio gives the agent its MCP server for the session (`session/new`
`mcpServers`), sets the agent's own mode to match the turn, answers
`session/request_permission` by the turn's mode, and offers the agent no file
system or terminal of its own. Grok opens a session with its saved
sign-in and is asked to authenticate only with an API key. Handshake/session construction is bounded for ACP hosts. Antigravity additionally applies model/thinking config before prompting, supports qualified mid-turn corrections, retains structured bounded tool/diff detail, and uses abortable human permission requests. Its process stays alive through steered replacements even if the original prompt resolves first. See [the assessment](testing/AGENT_TRANSPORT_ASSESSMENT.md) for model access and validation. Muse uses its published
Session Protocol instead (`electron/museClient.ts`), with the same runner,
per-session MCP identity, saved conversations, events and stop behavior,
corrections, questions and approvals.
Its /plan restriction is prompt-based. Any other turn uses `allowAll` approval
mode while keeping Muse’s configured sandbox/profile and project trust.

**Watching (opt-in).** A user can tell a session they already have open to
watch Ambio. That session calls `get_inbox({watch: true})`, which waits up to
45 seconds for an open request and reports the wait as presence
(`watchingUntil`). While a session is watching, **Deliver to** offers
**Session watching Ambio**: the turn is saved as `open` instead of addressed,
and the watching session picks it up with its own chat intact, then calls
again. Nothing waits unless the user asked for it.

Choosing a host that has a session watching sends to that session too
(`targetHost` limits the open turn to that host's connections), in preference
to starting a new run. This is how the hosts Ambio cannot start (Claude
Desktop, Copilot in VS Code, Cursor, Windsurf, Antigravity, JetBrains, Zed)
hold a conversation: **Deliver to** copies a handoff once that also asks the
chat to stay attached, and every later turn reaches that chat directly.

VS Code and Cursor document a link that opens their chat with a prompt in it
(`vscode://GitHub.Copilot-Chat/chat?prompt=`, Cursor's prompt deeplink), so
for those two the first handoff is placed in the chat instead of pasted
(`chatDeepLink`). Seen in VS Code (2026-10-15): the first time it asks to
allow GitHub Copilot to open the link, then opens Copilot Chat with the
handoff filled in, and waits for the user to
send it. Opened on its own, the link does not bring VS Code forward; Deliver
opens the project first, which does. Cursor's link is unconfirmed. The remaining hosts
document no such route, and the clipboard handoff remains theirs.

## Delivery routes (2026-09-30, superseded 2026-11-16)

Only the rows for agents Ambio starts still apply. Since 2026-11-16 the editor and
desktop rows are not delivery routes: those agents are asked in their own app.
The research below is kept because it is why: none of them offers a way to put a
prompt into a chosen chat.

**Deliver to** lists all twelve installer modalities. The default is **Choose chat
manually**, preserving the existing workflow. Choosing a CLI with a launch driver makes Send save the
request first, then start a fresh local run; choosing an MCP-only CLI or editor/desktop host copies
the same handoff and opens the project/app when its launcher is available. The
request card can deliver an already-saved request, including one reopened with
review feedback. An editor launch is labelled **work has not started yet**.

| Supported host | Headless / hook / chat options investigated | Route built in Ambio |
| --- | --- | --- |
| Claude Code (CLI, shared config with VS Code/JetBrains extensions) | `claude -p`; `SessionStart` and `UserPromptSubmit` can inject context on host activity, but do not select a conversation on Send | Start a new CLI run with per-run MCP config |
| Claude Desktop | No documented external API for starting a specific existing chat; MCP connections can be shared | Copy + open Claude on macOS when installed; copy on other platforms |
| Copilot in VS Code | `code chat` supports a prompt, agent mode, and new/reused windows. A new chat window is empty; a reused window can belong to another project | Copy + open this project in VS Code; paste into the chosen chat |
| Copilot CLI | `copilot -p`, per-session `--additional-mcp-config`, and named tool permissions | Start a new CLI run with per-run MCP config |
| Codex (CLI, shared config with IDE extension/app) | `codex exec`, stdin prompts, workspace-write sandbox, `-c` MCP overrides; CLI worktree support varies by version | Start a new CLI run with per-run MCP config |
| Grok Build CLI | `grok agent stdio` (ACP), vendor-owned login and `grok models` | Start/resume a CLI session with per-session MCP, events, model selection and Stop; signed-in live trial pending |
| Muse Code CLI | `muse serve` (MSP v1), vendor-owned login and `model/list` | Start/resume a CLI session with per-session MCP, events, model and thinking level, corrections, questions and Stop; signed-in live trial pending |
| Cursor | Separate Agent CLI has headless mode; editor hooks are tied to user/agent activity. No verified public route to a particular existing editor chat | Copy + open this project in Cursor when its launcher is found |
| Windsurf / Devin Local | Cascade hooks can observe activity; no verified external prompt route selecting a project and chat | Copy + open this project in Windsurf when its launcher is found |
| Antigravity | Its IDE MCP setup is separate from Gemini CLI. Gemini's documented `-p` mode does not establish an Antigravity chat-delivery API | Copy + open this project when the `antigravity` launcher is found |
| JetBrains AI Assistant | IDE/project links open projects or files; no verified public link that submits a prompt to the chosen AI chat | Copy + open this project in a detected JetBrains IDE |
| Zed | Agent panel and MCP support; no verified external route to a particular panel conversation | Copy + open this project in Zed when its launcher is found |

All editor/desktop rows fall back to **Copy for host** if no launcher is found.
Missing CLI executables are shown explicitly; the generic copy handoff always
remains available. A configured MCP file alone does not prove a runnable CLI.
Discovery covers native executables, common GUI PATH gaps, and known npm JS
entrypoints (including Windows), without interpolating a prompt into a shell.

Sources: [Claude CLI](https://code.claude.com/docs/en/cli-reference),
[Claude hooks](https://code.claude.com/docs/en/hooks),
[Codex noninteractive mode](https://developers.openai.com/codex/noninteractive),
[Copilot CLI reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference),
[VS Code CLI](https://code.visualstudio.com/docs/configure/command-line),
[Cursor headless mode](https://cursor.com/docs/cli/headless),
[Windsurf hooks](https://docs.windsurf.com/windsurf/cascade/hooks),
[Antigravity MCP](https://antigravity.google/docs/mcp),
[JetBrains MCP](https://www.jetbrains.com/help/ai-assistant/mcp.html),
[Zed MCP](https://zed.dev/docs/ai/mcp). Codex's installed CLI help, upstream
Copilot/VS Code references, and Claude's upstream changelog were also inspected.
Unverified chat routes are deliberately not offered as automatic delivery.

### Why hooks, notifications and elicitation are not dispatch

MCP resource `list_changed` notifications announce a changed resource catalogue;
they do not submit a user message or choose a chat. Ambio currently exposes tools
and prompts, not a work-order resource subscription. Hosts vary in whether they
surface resource notifications in model context. Elicitation, where a client
supports it, asks the human for input during a tool interaction; it is not a
portable API for starting an agent turn. Neither is used as a delivery guarantee
for any host in the table. Host hooks can provide a reminder on the next session
or prompt, but blindly exposing all addressed work to every session would undo
the request-ID routing. They remain complementary options, not queue drainers.

### Run ownership and failure behavior

The privileged Electron handler reloads the registered project and reads exactly
the requested message from archd before starting anything. Closed work, legacy
open-queue work, wrong-workspace requests and live claims are refused. The process
runs in that project's existing root, or in a worktree of its own when Send's
*Own worktree* is chosen; inline MCP configuration and environment
pin its workspace and host. It must claim before editing and renew before the
15-minute lease expires. A race with another claimant is still fenced by MCP.

Direct runs use the host's existing account, with the permissions in the table
above: for now every agent Ambio runs gets full access (decision 2026-10-19), so a
turn never stops on a step nobody is there to approve. User-chosen permission
levels are planned (WORK.md `agent-permission-modes`).

One managed run may edit a root at a time. A launch receipt in
`~/.ambio/delivery/` is keyed by workspace, request and review revision, and saved
before spawn. Double clicks and renderer reloads return that receipt. Only a
confirmed spawn failure is automatically retryable; a process that ran and failed
or was interrupted is never silently rerun. Requesting changes creates a new
review revision and permits a fresh run. After an app crash an old live PID blocks
another managed run until the previous agent has been checked/stopped separately.

The inbox distinguishes process launch/exit from claim/reply. Exit code zero alone
does not mark a request answered. Output is kept locally (up to 1 MiB per run),
with **Show agent output** and **Stop run** controls. Stop terminates the managed
process tree where supported, keeps edits already made and does not cancel the
durable request or release its MCP lease. Ambio asks managed runs to stop on quit.
Manual handoff remains available for recovery and unsupported chat integrations.

A new worktree is not created automatically: Ambio's comparison follows the live
graph root, so reviewing a different worktree would be misleading. Isolated-run
projection and live authenticated provider smoke tests are tracked in WORK.md.
The automated UI test exercises real Electron IPC and child processes with
simulated CLI agents and an editor launcher; it does not certify provider auth,
model behavior, or every OS launcher installation.

## Work-order review

`reply_to_canvas` records the agent's answer and completes the turn. Its optional `result`
lists a commit, changed files, checks with outcomes, and remaining gaps. These are
**agent-reported claims**, not independently verified test results. The work-order
details show linked sessions and the current live sheet comparison separately;
the comparison is an Ambio structural check of the current graph, not proof of
runtime behavior or the graph at the moment of submission.

The user can inspect recorded changes and sent plans and optionally **Accept
result** or **Request changes** with feedback. Acceptance is a
durable review event. Requesting changes archives the previous submission, ends
any open work sessions for that order, clears its claim, and queues the same order
for another explicit handoff. The next claimant receives the latest review feedback;
prior submissions and their reported results remain visible in history. A later
submission completes the reopened turn. Review calls carry a client-generated review
ID so retries do not duplicate a decision. Acceptance does not merge code or prove
every requirement. Reopening does not stop an external agent already editing files.

## MCP contract, version 1 (inbox tools retired 2026-11-16)

`get_inbox` and `reply_to_canvas` were removed from the MCP surface; the archd
endpoints below them (claim, context, reply, and the new release) are what
Electron uses to hold a turn. The rest of this section describes the retired
tools and is kept as history.

- `get_inbox({messageId, expectedWorkspaceId})` checks the bound workspace and
  atomically claims that exact addressed instruction in the
  bound workspace. `get_inbox()` claims at most one legacy/open instruction. The same
  connector gets its existing live claim back and renews it. Other connectors cannot
  claim that instruction until its lease expires. An empty open queue returns immediately.
- `get_inbox({watch: true})` waits up to 45 seconds for an open instruction, only for a
  session the user asked to watch. A claim by ID, a context read and a connection check
  never wait.
- A claimed message carries `threadId`, `plan` and, when there are earlier turns,
  `conversation` (see Conversations).
- `get_inbox({verifyOnly: true, expectedWorkspaceId})` checks the bound workspace and
  returns `inboxReady`, workspace identity, connection ID, and host ID without claiming
  work. A check cannot include a `messageId` or `messageHandle`.
- Responses include `protocolVersion`, explicit workspace identity/root, selected targets
  (type, ID, original label), claim expiry, and an opaque `messageHandle`.
- A target of type `path` is something the person attached from their computer
  (`src/shared/attachments.ts`): `kind` is `file`, `folder`, `image` or `text`, with its
  `path` to read. Pasted text also arrives in full as `text` (up to 200,000 characters),
  and `missing: true` marks one no longer on disk. Files and folders are attached where
  they are; pasted text and pasted images are kept in Ambio's app-data folder
  (`attachments/<workspace>`), not in `~/.ambio`, which agents must not read. archd
  accepts `ambio://path/...` references in a selection without a map lookup.
- An agent Ambio starts also gets attached images with its opening turn, natively,
  where it takes them (`electron/attachments.ts`): Claude Code as stream-json image
  blocks, Codex App Server as `localImage` paths, an ACP agent as `image` blocks when
  its `promptCapabilities.image` is true (Antigravity 1.5.6 declares it). An ACP
  agent gets every other attachment, and images it cannot take, as `resource_link`
  file URIs. Images over 5 MB, and SVGs, stay paths. Each such turn says one line
  that the images are included; get_inbox still lists every attachment by path.
  Muse gets `image` input parts, up to about 8 MB of base64 in one message.
  Print-mode agents, Copilot, Cursor, Ambio chat and agents in other apps
  read images by path.
- A message that starts with one of the chosen agent's own commands (`/name args`,
  `src/shared/agentCommands.ts`) has the agent run it first, then take Ambio's
  request in the same session: Claude Code as a stream message followed by the
  handoff once that turn ends (`DriverPlan.followUp`); Codex as `$name args` with a
  `skill` input item; an ACP agent as a `/name args` prompt before the request
  prompt. The commands are found by `electron/agentCommands.ts`: Claude Code's
  `.claude/commands` and `.claude/skills` (it lists them only once sent a message),
  Codex's `skills/list`, and the `available_commands_update` an ACP agent sends when
  an empty scratch session opens.
- `/usage` shows the plan limits of the agent chosen in the message box, and
  `/usage-all` those of every runnable client (`electron/agentUsage.ts`): each look
  starts the client once, so `/usage` asks only the one in use. Limits are read
  without a model request where the client allows; `scripts/usage-live-check.mjs`
  runs the readers against the clients installed on a machine.

### What each client gets (2026-11-12)

"Checked" means run against a real install (Claude Code 2.1.322, Codex 0.162.1,
agy 1.5.6 / 1.5.22, Copilot CLI 1.0.98). "Docs" means built from the vendor's documentation
or protocol and covered by stand-in tests, not yet run against a real install.

| Client | Transport | Attached images | Its own commands | Plan limits (/usage) |
|---|---|---|---|---|
| Claude Code | stream-json | image blocks (checked) | `.claude` commands and skills, run before the request (checked) | `claude -p "/usage"`, no turn (checked) |
| Codex | App Server | `localImage` (checked) | `skills/list`, sent as a skill item (checked) | `account/rateLimits/read` (checked) |
| Antigravity | ACP | `image` blocks, declared (checked) | `available_commands_update` (checked) | `agy usage --json` (checked) |
| Copilot | ACP, print fallback | ACP `image` if declared; print `--attachment` (docs) | `available_commands_update` (docs) | `account.getQuota` over `copilot --headless --stdio` (checked on 1.0.129) |
| Devin | ACP | ACP `image` if declared (docs: not documented) | `available_commands_update` (docs) | its `/usage` over ACP when listed (docs) |
| Cursor | print, stream-json | by path (`--image` unconfirmed) | not run in print mode | its `/usage` over ACP when listed (docs) |
| Grok | ACP (`grok agent stdio`) | ACP `image` if declared (docs: not documented) | asked over ACP; not documented | `grok usage --json` (2.x) or ACP `x.ai/billing` (1.x) (source; not run signed in) |
| Muse | Muse Session Protocol | `image` input parts (schema) | `skill/list`, sent as a `skill` part (schema) | `usage/read`, else `muse usage` (schema, docs) |
- `get_inbox({messageHandle, contextOffset: 0})` fetches original context in pages of at most
  12,000 Unicode characters. Continue from `nextOffset`; `-1` means complete. Fetching
  context does not claim another instruction. The handle must still own the message.
- `reply_to_canvas({messageHandle, body})` writes one submission and closes the active claim
  in one transaction. Identical retries return the original reply, including after expiry.
  A different body, wrong token, cancellation, or reassignment returns a conflict.
- `reply_to_canvas({messageHandle, body, result?})` may attach structured agent-reported
  evidence to the submission. The report is preserved if the order is reopened.
- `start_work({goal, messageHandle})` validates the live claim and links a
  durable work session to that request. A retry by the same MCP process resumes
  its open session. A new connector taking over the request ends the previous
  session and starts its own; prior notes remain in the request history.
- `update_work({sessionId, note})` and `update_work({sessionId, done: true,
  summary})` address one session. Calls without `sessionId` fail if several
  sessions are active in the same MCP process.
- Text content and structured MCP content carry the same result. Tool errors stay errors;
  a daemon outage never means an empty inbox.
- `review-canvas` is a reusable MCP prompt that describes this workflow. Retrieving a
  prompt never reads or claims user work. Legacy read names remain executable but no
  longer implement a destructive drain or a long-running wait.

Each claim lasts 15 minutes. Explicit `get_inbox({messageId})` calls renew an addressed
claim; passive connector
presence does not. An idle MCP process can outlive the conversation, so renewing work
from presence alone would strand messages indefinitely. Agents are instructed to renew
before expiry and check ownership before continuing after interruption.

This provides at-least-once delivery and idempotent final replies. It does not guarantee
exactly-once edits in an external repository. A stale agent can still modify files outside
Ambio. Claim tokens fence Ambio replies, not third-party tools or shell commands.

## Storage and HTTP

The existing `canvas_outbox` remains the dispatch record so Morning Delta retains its
historical context. `canvas_claims` owns the temporary lease and attempt counter;
`canvas_replies` owns the durable final answer, with one row per message. Replies do not
depend on annotations or sheet foreign keys. Database triggers constrain message states.

SQLite `BEGIN IMMEDIATE` serializes claims and replies. Claim selection and assignment
are one transaction. Reply insertion and resolution are another. A client-generated send
ID makes retries safe, including concurrent sends. Reusing an ID with different instruction
content is a conflict. The renderer preserves the original payload and ID while a send's
outcome is uncertain, including across reloads.

Endpoints (all require the local bearer token):

| Endpoint | Behavior |
| --- | --- |
| `POST /api/canvas/send` | Save `{id, workspaceId, note, selection, sheetId, deliveryMode: "addressed", codeFitFileIds?}`; omitted mode remains legacy `open`. `codeFitFileIds` (≤200) freezes where the code disagrees with the map for those files; history and the reply then carry `codeChecks`, re-checked against the indexed code |
| `POST /api/canvas/claim` | Claim/renew using `{workspaceId, connectionId, agent, messageId?}`; no ID sees only `open` work |
| `POST /api/canvas/context` | Read a context page using `{workspaceId, msgId, leaseToken, offset}` |
| `POST /api/canvas/reply` | Resolve using `{workspaceId, msgId, leaseToken, body}` |
| `POST /api/canvas/cancel` | Cancel unresolved work using `{workspaceId, msgId}` |
| `POST /api/canvas/review` | Accept or reopen a submission using `{workspaceId, msgId, reviewId, decision, note?}` |
| `GET /api/canvas/history?workspace=…&before=…&limit=…` | Newest-first history; stable `(createdAt,id)` pagination. With `thread` it is one conversation's. The first page of the whole project also has `conversations`: every conversation, with its first request, message count, start and latest activity |
| `GET /api/canvas/message?workspace=…&messageId=…` | Inspect exactly one request for delivery, without claiming or exposing its lease token/context |
| `GET /api/canvas/outbox?workspace=…&peek=1` | `queued` total and `open` count; only `open` drives generic discovery hints |
| `GET /api/agent/workspace?cwd=…&workspace=…` | Resolve persisted project/root identity |

Limits: 512 KiB request body; 50,000-character instruction (UTF-16 units, as the app counts); 64 KB reply; 100 validated selections;
2 MiB attached context; 100 history entries per page (default 50). History excludes large
context snapshots and lease credentials. It reads messages, claims and replies together
from one SQLite snapshot. Unknown JSON fields, invalid targets, malformed input and
oversized bodies fail explicitly. A sheet revision change during context preparation
is avoided by reading attached context and comparison in one database transaction.

History is retained rather than silently deleted: closed dispatch snapshots also explain
historical architectural intent. Pagination and indexed reads bound browsing costs. An
explicit archive/retention policy can be added later without deleting open work.
The toolbar's available count covers the entire queue, independently of the loaded page.
The existing SQLite WAL/NORMAL synchronization policy is retained: process restarts are
covered, but an abrupt OS or power failure can lose recent uncheckpointed commits. This
change does not claim stronger hardware-level durability than the project's database.

## Workspace identity and local connection

Each MCP process binds once after its first successful resolution:

1. `AMBIO_WORKSPACE_ID`, if explicitly configured.
2. An explicit `AMBIO_ACTIVE_PROJECT` file (used by isolated harnesses).
3. Otherwise the longest registered root containing the process working directory,
   including persisted worktree roots. Equal matches in different projects fail visibly.

For a host without a meaningful working directory, configure a workspace ID, or explicitly
opt into the desktop pointer with `AMBIO_USE_ACTIVE_PROJECT=1`. The pointer is still read
only at binding time; start a new MCP connection to choose another workspace. Changing
the desktop's project cannot redirect a running agent's calls or replies.

The daemon generates a local random capability in `<data>/api-token` (0600 on POSIX).
Electron adds it from the main process to its own daemon requests; page scripts never
receive it through IPC. MCP reads the same file and uses a 15-second request deadline.
Overrides are `AMBIO_API_TOKEN` or `AMBIO_API_TOKEN_FILE`; `AMBIO_API_URL` must remain
loopback HTTP. The token protects against unrelated browser pages and unauthenticated
clients, not another process already running with the user's filesystem permissions.

Upgrade the daemon, desktop and MCP bundle together and restart agent connections.
Older raw HTTP integrations must provide bearer authentication. Existing manually
configured MCP paths remain usable after rebuilding that entry point.

## Renderer recovery and isolation

WebSocket subscriptions require a workspace. The hub filters by workspace and assigns
contiguous sequence numbers per connection. Core indexing, layout and sheet events carry
workspace identity. Any legacy anonymous event becomes an invalidation hint rather than
an anonymous cross-project mutation. The renderer also rejects foreign workspace events.

Project switches immediately clear conversation and selection state. Opening the inbox,
reconnecting, and canvas-message events refetch durable history. A five-second refresh
also repairs missed events and shows expired leases. Concurrent history refreshes share
one bounded request, and stale project responses cannot enter the new workspace. Graph
changes during a snapshot resync schedule another resync rather than getting lost.
Refreshing also revisits already-loaded older pages so late replies remain visible;
one shared deadline bounds the entire paginated refresh.

## Migration and verification

Existing replies are copied from their annotations once, using `INSERT OR IGNORE`.
Legacy delivered messages without a claim become queued again. Existing claims, resolved
messages and dispatch snapshots survive reopening. Already-deleted legacy reply bodies
cannot be reconstructed.

Regression tests cover 20 competing claimants, expiry and renewal, stale tokens, duplicate
and conflicting replies, rollback on injected failure, cancellation, sheet deletion,
legacy migration, database reopen, stable pagination, workspace resolution, validation,
authentication, per-workspace sockets, out-of-order broadcasts, and renderer recovery.
The real stdio MCP harness tests that the inbox tools are gone, and archd's hold,
renewal, release, fenced answer and retry for a turn Ambio runs. The Electron test selects two
canvas systems, loses a send acknowledgement, reloads and retries the original send,
then restores the final answer from history.

Run `npm run test:renderer`, `npm run test:mcp`, `npm run build`, and
`npx playwright test tests/e2e/inbox.spec.ts`. In `archd-go`, run `go test ./...` and
`go test -race ./internal/db ./internal/api ./internal/hub`.

The opt-in live-host smoke test of the pasted handoff (`live-host-pipeline.spec.mjs`)
was removed with the inbox on 2026-11-16. Real hosts are qualified through the
runner instead: `mcp/e2e/conversation.live.mjs` and `codexNative.live.mjs` hold
each turn as Electron does (`mcp/e2e/heldTurn.mjs`) and check that the agent's
last text becomes the answer.
