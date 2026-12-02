# Claude Code: Agent SDK transport and in-app sign-in

Status: planned (Max, 2026-11-19). One of three parallel plans; the others are
[CODEX_SIGN_IN_PLAN.md](CODEX_SIGN_IN_PLAN.md) and
[ANTIGRAVITY_SIGN_IN_PLAN.md](ANTIGRAVITY_SIGN_IN_PLAN.md). They share the
sign-in contract at the end of this file.

This plan has two parts that can land as two commits on one branch:

1. **Run Claude Code through `@anthropic-ai/claude-agent-sdk`** instead of
   speaking its stream-json protocol by hand. Same binary, same login, same
   behaviour for the person; Anthropic maintains the protocol.
2. **A Sign in button for Claude Code** that runs Claude Code's own
   `claude auth login` and shows Anthropic's sign-in page, so nobody has to
   open a terminal when they are signed out.

## Implementation status

The native sign-in is implemented independently of the transport migration.
The TypeScript SDK's license is outside Ambio's release allowlist. The
prototype is on `codex/claude-agent-sdk-prototype`, pending a packaging
decision in WORK.md. See [verification](testing/CLAUDE_AGENT_SDK.md).

## Why

- Ambio writes Claude Code's control protocol itself today (the interrupt in
  `electron/agentDrivers.ts` `claudeStream.interrupt`, the
  `--permission-prompt-tool mcp__ambio__approve_action` round trip, the
  `isReplay` echo). That protocol is not documented as stable. The SDK is
  Anthropic's supported surface over it, so protocol changes become a version
  bump instead of a silent break.
- Permissions become an in-process callback (`canUseTool`) that posts to the
  same archd permission desk Codex already uses, instead of a round trip
  through Ambio's MCP server.
- The SDK exposes typed controls Ambio cannot use today: changing model or
  permission mode in a live session, `accountInfo()`, `supportedModels()`,
  `supportedCommands()`, `getContextUsage()`. Part 1 does not adopt these
  beyond parity; they are listed under *Follow-ups*.

## Ground rules

- **Never run the SDK's bundled Claude Code.** Always launch the Claude Code
  the person installed, the one Ambio already finds (`findDeliveryCli` /
  `selectedDeliveryCli` in `electron/agentDelivery.ts`). The person's login,
  settings, plugins and version stay theirs. Anthropic's policy allows other
  products to start the unmodified binary the person signed in to; Ambio never
  offers its own Claude login and never reads, stores or forwards Claude
  credentials.
- **Do not ship the SDK's platform binaries.** `@anthropic-ai/claude-agent-sdk`
  (0.3.329 when this was written) lists `@anthropic-ai/claude-agent-sdk-<platform>`
  packages as optional dependencies, each about 360 MB. Exclude them from the
  packaged app (electron-builder `files` exclusion, or an equivalent), and
  check the packaged size before and after: it must not grow by more than a
  few MB.
- **Behaviour parity first.** Every behaviour listed in *Parity checklist*
  must work exactly as it does now before anything new is added.
- Per-host behaviour stays in `electron/agentDrivers.ts` and the runner; no
  host-name branches in the renderer (`src/renderer/CLAUDE.md`).
- Do not touch Codex or Antigravity drivers. Other sessions are changing
  their sign-in at the same time.

## Part 1: the SDK transport

### Where things are today

- `electron/agentDrivers.ts`: `claudeStream` (stream-json lines, opening
  message with images, interrupt), `claudePermissions` (access level to
  `--permission-mode` and the prompt tool), `claudeCode.plan()` (CLI
  arguments), `claudeCode.read()` (parses each output line into
  `DeliveryEvent`s: tool calls as `claude:<tool_use id>` items, results with
  diffs from `tool_use_result.structuredPatch`, partial text from
  `stream_event`, subagent tool calls, usage from `result`).
- `electron/agentDelivery.ts`: `DeliveryRunner.start()` spawns the CLI,
  writes the raw log, reads stdout a line at a time through `driver.read`,
  keeps the pid in the run receipt (so a restart can find a still-running
  agent), handles `followUp` (a slash command first, then Ambio's request),
  steering (`stream.send` with `waiting` keyed by message uuid until the
  replay echo arrives) and stop/interrupt. Codex's App Server and ACP agents
  already run as *protocol* runs inside the same `start()` (`protocolTurn`,
  `CodexAppServer`, `acp`); follow that shape.
- The permission desk: Codex's `approve` callback in `start()` posts to
  `/api/agent/permission` and maps `allow`/`answer`. Claude today reaches the
  same desk through `mcp/ambio-mcp.ts` `approve_action`.
- Tests: `electron/agentDrivers.test.mjs` (Claude parsing), 
  `electron/agentDelivery.test.mjs`, the e2e stand-in agent
  `tests/e2e/standInAgent.ts` and the specs that use it
  (`tests/e2e/agent-delivery.spec.ts` and others).

### Design

Add a Claude *protocol* run next to Codex's and ACP's, in a new file
`electron/claudeAgentSdk.ts`, used by `DeliveryRunner.start()` when
`hostId === 'claude-code'` through the driver (give `AgentDriver` an optional
protocol hook rather than branching on the host name in the runner, the same
way `codex`/`acp` are selected from the driver and input today).

1. **Process ownership stays with Ambio.** Pass the SDK option
   `spawnClaudeCodeProcess(options)` and spawn the CLI with Ambio's existing
   launcher logic (`DeliveryLauncher`: command, args, `bundledNode` with
   `ELECTRON_RUN_AS_NODE`, `windowsHide`, the run's env from `mcpEnvironment`).
   Prepend the launcher's own args to `options.args`. Return the
   `ChildProcess` (it satisfies `SpawnedProcess`). This keeps the pid in the
   receipt, the raw log (tee stdout into the log as today), restart recovery,
   and Windows' no-console-window behaviour. Also set
   `pathToClaudeCodeExecutable` to the resolved launcher command so nothing
   ever falls back to the bundled binary; if no launcher is found, fail the
   run the way it fails today.
2. **Options from the turn** (replace `claudeCode.plan()` arguments one for
   one):

   | Today (CLI flag) | SDK option |
   |---|---|
   | `--session-id <uuid>` / `--resume <id>` | `sessionId` / `resume` |
   | `--include-partial-messages` | `includePartialMessages: true` |
   | `--model`, `--effort` | `model`, `effort` |
   | `--permission-mode` | `permissionMode` (same mapping as `claudePermissions`) |
   | `--permission-prompt-tool mcp__ambio__approve_action` | `canUseTool` (below) |
   | `--allowedTools mcp__ambio` | `allowedTools: ['mcp__ambio']` |
   | `--disallowedTools Edit,Write,MultiEdit,NotebookEdit` (Ask, Propose) | `disallowedTools` |
   | `--mcp-config <json>` | `mcpServers` (the same object `mcpServers(turn)` builds) |
   | `--strict-mcp-config` (mapping) | `strictMcpConfig: true` |
   | `--replay-user-messages`, `--verbose`, `-p`, `--input-format`, `--output-format` | handled by the SDK; confirm replay messages (`SDKUserMessageReplay`, `isReplay: true`) still arrive and keep using them for `sent` |
   | (CLI default system prompt) | `systemPrompt: { type: 'preset', preset: 'claude_code' }` explicitly, so the prompt matches the CLI's |
   | (CLI default settings) | `settingSources` left unset (loads user, project and local settings, matching the CLI); verify with the installed SDK's doc comment |
   | `cwd` | `cwd` |

   Check every option name against the `sdk.d.ts` of the version you install;
   do not rely on this table if the types disagree.
3. **Streaming input.** Call `query({ prompt: <AsyncIterable<SDKUserMessage>>,
   options })` with an async queue Ambio controls, so the session stays open
   for steering. The first message is the opening message (text plus image
   blocks, exactly as `claudeStream.opening` builds it today); a slash command
   goes first and Ambio's request is queued when that command's turn ends
   (today's `followUp`). Each steering message gets a uuid; resolve its
   `waiting` entry when its replay arrives. Close the queue when the run
   should finish, as closing stdin does today.
4. **Reading messages.** Feed each `SDKMessage` through the existing parsing
   in `claudeCode.read()`. The SDK yields the same objects the CLI prints, so
   refactor `read(line)` into `readMessage(message)` plus a thin `read(line)`
   that parses JSON and calls it; the tool, diff, subagent, partial-text and
   usage handling stay the same code. Session id comes from the messages as
   today. Messages the CLI did not print before (status, rate limit, task
   events) are ignored unless they map to something the turn already shows.
5. **Permissions.** Implement `canUseTool(toolName, input, { signal, ... })`
   by posting to `/api/agent/permission` exactly like Codex's `approve`
   callback (same body fields, same 115 s / 605 s timeouts, same release on
   turn close). Return `{ behavior: 'allow', updatedInput: input }` or
   `{ behavior: 'deny', message }`. `AskUserQuestion` must keep working at
   every access level including Full access: today it is offered only because
   a prompt tool is named, and answers come back through `approve_action`.
   Confirm how the installed SDK delivers it (through `canUseTool` with the
   answers returned in `updatedInput`, or through `onUserDialog`) and map it to
   the desk's question/answer shape that Codex questions use. Ambio's own MCP
   tools never ask (keep `allowedTools: ['mcp__ambio']`). Mapping turns stay
   `bypassPermissions` with no callback, as now.
6. **Interrupt and stop.** Stop uses `query.interrupt()` (the turn ends, the
   session is kept), then closes the input queue; a hard stop still kills the
   process Ambio spawned. Keep today's semantics of `interrupt` vs. stop in the
   runner.
7. **Errors.** A CLI that is not signed in must produce one clear error
   event. Mark it with the new `signIn: 'claude-code'` field (see the shared
   contract) so the turn can show the Sign in button. Keep the rest of the
   error text as it is now.
8. **Loading the SDK.** The package is ESM-only (`sdk.mjs`). If the Electron
   main bundle is CommonJS, load it with a dynamic `import()` once and cache
   it. Peer dependencies: `@modelcontextprotocol/sdk` (Ambio has 1.29.0) and
   `zod` ^4 (4.4.3 is installed transitively; add it as a direct dependency
   if the build needs it) and `@anthropic-ai/sdk` (add if the build requires
   it; Ambio does not call it).
9. **Version floor.** Record the oldest Claude Code version the chosen SDK
   works with. When the installed CLI is older, fail the run with "Update
   Claude Code to version X or later" instead of a protocol error. Read the
   CLI's version from the SDK's initialize result or `claude --version`.

### Parity checklist (test each one)

- First turn and resumed turn (`resume`), including a turn stopped before it
  printed anything (the session id is chosen up front).
- Images attached to the opening message.
- A slash command followed by Ambio's request.
- Steering into a running turn shows a `sent` event once Claude takes it in.
- Partial text streams into the reply card; whole message replaces it.
- Tool calls appear as running then completed/failed with output, exit code,
  diff and file targets; subagent tool calls are marked as subagent's.
- Usage per turn on the run.
- Each access level: Ask me, Allow edits, Auto, Full access. A refused step
  ends the turn as today. AskUserQuestion works at every level.
- Ask/Propose cannot edit files at any level.
- Mapping turns: full access, strict MCP config, scoped credential, no
  questions.
- Interrupt keeps the session; a later turn resumes it.
- Ambio restarted mid-run: the receipt still has the pid and recovery
  behaves as today.
- Windows: no console window appears.
- The user's own MCP servers still load beside Ambio's (non-mapping turns).

### Tests

- Unit: move the existing Claude parsing tests to `readMessage`; add tests
  for the options mapping (each access level, Ask/Propose, mapping) and for
  `canUseTool` (allow, deny, question answered, timeout, turn closed).
- Stand-in agent: the SDK starts with a `control_request` initialize
  handshake. Update `tests/e2e/standInAgent.ts` (or add a Claude-SDK mode to
  it) so it answers initialize and the control requests the SDK sends, then
  behaves as before. Keep the e2e specs passing.
- Live: one real run per access level against the installed Claude Code on
  Windows, and note the Claude Code and SDK versions in
  `docs/testing/` (a short `CLAUDE_AGENT_SDK.md`, like
  `docs/testing/CODEX_APP_SERVER.md`).

### Done when (part 1)

Every item in the parity checklist works through the SDK, the stream-json
writer and `--permission-prompt-tool` path are removed for Claude Code (keep
`approve_action` itself if other hosts still use it; check before removing),
the packaged app does not contain an SDK platform binary, and the checks in
`AGENTS.md` pass.

## Part 2: Sign in to Claude Code from Ambio

### Behaviour

- Settings → Agents, Claude Code's card, its guide, and a turn that failed
  because Claude Code is signed out show the shared `AgentSignIn` component.
- Status: run `claude auth status --json` with the person's Claude Code.
  It reports `loggedIn`, `authMethod`, `email`, `subscriptionType` /
  `planTier` and more (keys seen on 2.1.322; read only what you need).
  `signedIn` shows "Signed in as {email}" and the plan in words ("Max plan").
  An API key or cloud provider login (`authMethod`/`apiProvider` not a
  Claude subscription) is still `signedIn`; say which, briefly, and do not
  offer Sign out for logins Ambio did not create (environment API keys).
- **Sign in** runs `claude auth login --claudeai` (Claude Code's own flow;
  the page is Anthropic's). Behaviour without a terminal is not verified yet:
  run it first with plain pipes and see whether it opens the browser itself,
  prints a URL, waits for a pasted code, or refuses without a TTY. If it needs
  a TTY, run it under `node-pty` (already a dependency for the terminal).
  - Capture the sign-in URL it prints (validate the origin against
    Anthropic's sign-in hosts you observe, e.g. `claude.ai` /
    `console.anthropic.com` / `platform.claude.com`; refuse anything else) and
    put it in the state as `url`; open it with `shell.openExternal` unless
    Claude Code already opened the browser itself.
  - If Claude Code asks for a code to be pasted, set `acceptsCode: true` and
    write `submitCode` input to its stdin followed by a newline.
  - Finish when the process exits 0 and `claude auth status --json` reports
    `loggedIn: true`; otherwise `failed` with Claude Code's own message.
  - Cancel kills the process (and its pty) and returns to `signedOut`.
- **Sign out** runs `claude auth logout`. Refuse while a Claude Code run is
  active in any project ("Stop Claude Code's running turn first"), since the
  running CLI shares the login.
- Never pass `--email`; never prefill anything from Ambio's data.
- A second Claude config directory (`CLAUDE_CONFIG_DIR`) is out of scope;
  the status and sign-in use the same environment Ambio's runs use.

### Done when (part 2)

From a signed-out Claude Code, the person can sign in from Settings → Agents
and from a failed turn, without a terminal, on Windows and macOS; status shows
the account and plan; sign out works; cancel leaves nothing running.

## Docs to update

- `docs/DECISIONS.md`: one row. Claude Code runs through the Claude Agent SDK
  over the person's own installed binary (never the bundled one), replacing
  hand-written stream-json; this narrows the "Transports stay native (Claude
  stream-json, …)" wording of the 2026-11-04 shared-controls row. Ambio can
  start Claude Code's own `claude auth login`; it never offers its own Claude
  login or handles Claude credentials. (Max, 2026-11-19.)
- `docs/ARCHITECTURE.md`: the Claude Code paragraphs around "Claude Code's
  tool calls are items too" and `claudePermissions`; describe the SDK run,
  `canUseTool` and the sign-in provider.
- `CHANGELOG.md` (Unreleased): "Sign in to Claude Code from Ambio" and, if
  anything visible changed, the transport.
- `WORK.md`: remove the item, add a Done log line, add *Follow-ups* below to
  the Inbox.

## Follow-ups (not in this change; add to WORK.md Inbox)

- Change model or access level in a live Claude session (`setModel`,
  `setPermissionMode`) instead of on the next turn.
- Read Claude's model list from `supportedModels()` instead of the fixed
  aliases in `electron/agentModels.ts`, and commands from
  `supportedCommands()` instead of scanning files in `electron/agentCommands.ts`.
- Plan limits from the SDK instead of running `claude -p /usage`
  (`electron/agentUsage.ts`).

---

## Shared sign-in contract (identical in all three plans)

Three sessions add sign-in for Claude Code, Codex and Antigravity at the same
time. They share this contract so the branches merge cleanly. **If these files
already exist on your base branch, use them as they are and only add your
provider. Otherwise create them exactly as written.** Put everything specific
to your provider in its own file. Claude will reconcile the three branches at
review.

### Principles

- Ambio starts the agent's **own** sign-in (its CLI or App Server) and shows
  the provider's own page. Ambio never sees, stores, logs or forwards the
  provider's credentials; the CLI keeps them where it always does, so the
  terminal and Ambio stay signed in together.
- Never put a sign-in URL's query string, a code or a token in run logs,
  telemetry or error text.
- Before opening a URL from a CLI, check its origin against the provider's
  allowlist in the provider file.
- UI copy follows `src/renderer/CLAUDE.md`: plain how-to, no implementation
  or test notes, no middle dot separators, no "run X in a terminal" where a
  Sign in button now exists.

### Files

`src/shared/agentSignIn.ts` (types only):

```ts
export type AgentSignInHost = 'claude-code' | 'codex' | 'antigravity-cli'

export type AgentSignInPhase =
  | 'checking'    // status is being read
  | 'signedOut'
  | 'starting'    // the sign-in process is starting
  | 'waiting'     // waiting for the person on the provider's page
  | 'verifying'   // the provider answered; confirming the CLI is signed in
  | 'signedIn'
  | 'unavailable' // the CLI is not installed or too old to sign in from Ambio
  | 'failed'

export interface AgentSignInState {
  hostId: AgentSignInHost
  phase: AgentSignInPhase
  /** Who is signed in, as the CLI reports it (an email or account name). */
  account?: string
  /** The plan in words, when the CLI reports one ("Max", "Plus", "AI Pro"). */
  plan?: string
  /** The provider's sign-in page, while waiting. */
  url?: string
  /** A one-time code the person enters on the provider's page (device code). */
  userCode?: string
  /** The provider's page shows a code the person pastes back into Ambio. */
  acceptsCode?: boolean
  /** Plain-language status or failure for the person. */
  message?: string
}
```

`electron/agentSignIn.ts` (registry and IPC):

```ts
export interface AgentSignInProvider {
  status(): Promise<AgentSignInState>
  /** Starts the CLI's own sign-in; emits each state; resolves with the last. */
  start(emit: (state: AgentSignInState) => void, signal: AbortSignal): Promise<AgentSignInState>
  /** For providers whose page shows a code to paste back. */
  submitCode?(code: string): Promise<void>
  signOut?(): Promise<AgentSignInState>
}
```

- Providers live in `electron/claudeSignIn.ts`, `electron/codexSignIn.ts`
  and `electron/antigravitySignIn.ts`; the registry maps host id to provider
  (one line each).
- One sign-in flow per host at a time; `start` while one runs returns the
  running flow's state. `cancel` aborts its signal and the provider kills any
  process it started.
- Status is read when a card, guide or failed turn showing it becomes
  visible, when the window regains focus, and after a sign-in or sign-out.
  Never on a timer. Cache the last status for 60 seconds.
- IPC (registered in `electron/main.ts`): `agent-sign-in:status` (hostId),
  `agent-sign-in:start` (hostId), `agent-sign-in:submit-code` (hostId,
  code), `agent-sign-in:cancel` (hostId), `agent-sign-in:sign-out` (hostId);
  pushes `agent-sign-in:changed` with the state. Preload exposes
  `window.ambio.agentSignIn = { status, start, submitCode, cancel, signOut,
  onChanged }`, typed in `electron/preload.ts` like the ChatGPT methods.

`src/renderer/components/AgentSignIn.tsx`: one component,
`<AgentSignIn hostId={...} compact? />`.

- Signed in: "Signed in as {account}", the plan on the same line when known,
  and **Sign out** when the provider supports it.
- Signed out: **Sign in**.
- Waiting: "Finish signing in on the page that opened.", a link to open the
  page again, the `userCode` with **Copy** when there is one, and a paste
  field with **Continue** when `acceptsCode`. **Cancel** throughout.
- Failed: the message and **Try again**.
- Shown in three places: the client's card in Settings → Agents
  (`AgentConnections.tsx`); the agent's guide (`DestinationGuide` in
  `AgentDelivery.tsx`, under the access level); and, compact, in a turn whose
  error event has `signIn` set (`AgentTurn.tsx`). After signing in from a
  failed turn, the person resends as usual; nothing retries automatically.

`src/shared/agentDelivery.ts`: add to `DeliveryEvent`

```ts
  /** On an error: the agent is signed out; the turn offers its sign-in. */
  signIn?: import('./agentSignIn').AgentSignInHost
```

### Shared tests

- A renderer model test for the component's states (signed in, signed out,
  waiting with code, waiting with paste field, failed).
- Each provider: unit tests with a fake CLI or fake App Server covering
  status, a successful sign-in, cancel, failure, and sign-out.
