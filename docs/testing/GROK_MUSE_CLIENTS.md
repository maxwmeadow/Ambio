# Grok Build and Muse Code client checks

2026-10-22. Both clients have MCP setup and Ambio-started conversation routes.
Account sign-in stays in each vendor's CLI; this does not enable subscription
usage in native Ambio chat. Model-driven compatibility still needs
authenticated trials.

## Automated coverage

- `electron/grokMuseClients.test.mjs`: install/repair/removal across OS layouts,
  unrelated settings and authored instructions, optional Muse server mode,
  malformed maps, ancestor Grok config and shared compatibility files.
- `electron/grokMuseDrivers.test.mjs`: CLI discovery, Grok opening a session without asking it to authenticate,
  per-session MCP binding, Claude-only permission-hook environment, Muse MSP v1 start/resume/fresh
  fallback, model selection/discovery, events, Stop, unexpected exit,
  unreadable approvals and workspace mismatch. These use strict protocol peers.
- `electron/museTurns.test.mjs`: approvals, questions, corrections, skills,
  images, thinking levels, streaming, plan limits and signed-out turns, against
  a stand-in written from Meta's published schema and recorded sessions.
- `electron/grokCorrections.test.mjs`, `electron/grokAccount.test.mjs`:
  corrections, thinking levels, models, plan limits, sign-in and sign-out, and
  finding 2.x, against stand-ins written from xAI's published 1.x source.
- `tests/e2e/agent-delivery.spec.ts`: Grok ACP and Muse MSP peers exercise
  discovery, first-use guides, real Send, persisted work-order handoff,
  workspace/host binding, plain serve arguments and visible completion.
- `ChooseAgent.test.mjs`: runnable-first defaults, explicit Grok/Muse mapping
  selections and discovery-independent app grouping. Instruction regressions
  cover both removal orders, lower-precedence cleanup, frozen Muse-only
  pointers, and stable other-client status as `CLAUDE.md` appears/disappears.
- `mcp/e2e/grokMuseClients.e2e.mjs`: launches the actual MCP server with each
  installer's persisted configuration against archd, reads the map, draws a
  pending proposal, claims/replies to an exact request and checks presence.
  This is not a native vendor CLI test.

Native Grok `@xai-official/grok` 1.0.67 was installed here: help, catalog and
ACP initialization were checked without an account. It advertises `grok.com`
as its authentication method. The driver names only `xai.api_key`, and only
after a refusal: `authenticate` with another method can open a browser. This container cannot apply its read-only
sandbox; Grok refuses to run with missing protections. Muse's installer domain
is blocked by workspace network policy, so no native Muse trial was possible.
Muse protocol behavior is checked against Meta's published MSP v1 schema/SDK,
not guessed `exec --json` output. See [research](../GROK_MUSE_RESEARCH.md).

## Unified Grok Build CLI without an account (2026-12-03)

The official unified feed returned 2.0.9. The Windows x64 and Linux x64
artifacts matched the feed's SHA-256 checksums. The Windows binaries for
2.0.7, 2.0.9 and legacy 1.0.100 also had valid signatures. All probes ran in
temporary profiles. The npm package's `latest` tag was still 1.0.100, so an
npm install alone does not establish which CLI is in use.
[Migration guide](https://docs.grok.com/build/whats-new) and
[Official unified feed](https://storage.googleapis.com/grok-build-public-artifacts/cli/unified/latest)

- Ambio's arguments for an ordinary turn (`--sandbox off agent --no-leader stdio`)
  initialized ACP v1 on native Windows and Ubuntu under WSL. The CLI advertised
  load, resume, list, close, images and embedded context. A clean profile
  advertised `grok.com` with the display name `Cursor`. `session/new` required
  authentication, which left MCP injection, signed-in models, model-driven
  replies, Stop during a prompt and resume of a legacy session unverified.
- On native Windows, 1.0.100, 2.0.7 and 2.0.9 accepted `--sandbox read-only`,
  warned that enforcement was unavailable and initialized ACP anyway. Ambio now
  blocks `/plan` and guided setup mapping before launching Grok on Windows and
  aborts read-only runs if Grok reports a sandbox startup failure. Ubuntu under
  WSL without `bwrap` refused to start, consistent with the Linux preflight. With
  `bwrap` on PATH and the binary and profile on the Linux filesystem, read-only ACP
  initialized and reached the authentication gate. File-write enforcement
  during a signed-in prompt remains unverified.
- `grok inspect --json` found both the TOML registration and the workspace's
  `.cursor/mcp.json` registration. Ambio can already find a native `grok` in
  `$GROK_HOME/bin`, but the installer still writes to the default profile unless
  the user overrides the config path. Group the desktop and terminal under one
  product while preserving their configuration paths and host identifiers.
- On Ubuntu under WSL the official unified installer created a `cursor-agent`
  alias. `grok`, `agent` and `cursor-agent` all reported the unified 2.0.9 version.
  The Cursor headless arguments with `--mode ask` reached the sign-in gate on
  2.0.9. The streaming event format remains unverified. Identify the binary by its version
  output or resolved target before choosing the driver or adding a legacy row.
  The stock Cursor CLI `2026.12.02-8b70b6c` required sign-in for
  `cursor-agent update --channel grok` and retained its legacy binary when signed
  out. [Official Unix installer](https://x.ai/cli/unified/install.sh)
- `grok models` returns a single `default` entry when signed out, which the
  existing parser reads. The 2.0.9 binary also exposes `grok usage --json`.
  Usage requires sign-in, so Ambio's existing help text and any new parser need
  separate review once a signed-in response is available.

## Run the signed-in trials locally

Use Node 22.18+ (or Node 24) for TypeScript imports, Go on PATH, repository npm
dependencies installed, and each official CLI installed and signed in. Run
from the repository root. These opt-in tests use a throwaway Python project,
isolated archd/MCP and your CLI's existing account; they spend account usage.
They do not install global MCP settings or change your own source project.

```sh
npm ci
npm run build:archd
npm run build:adapters

AMBIO_LIVE_CONVERSATION_HOST=grok node --test mcp/e2e/conversation.live.mjs
AMBIO_LIVE_CONVERSATION_HOST=muse node --test mcp/e2e/conversation.live.mjs

AMBIO_LIVE_DRAW_FIRST_HOST=grok node --test mcp/e2e/drawFirst.live.mjs
AMBIO_LIVE_DRAW_FIRST_HOST=muse node --test mcp/e2e/drawFirst.live.mjs
```

For PowerShell, assign each variable first, e.g.
`$env:AMBIO_LIVE_CONVERSATION_HOST='grok'`, then run the corresponding `node`
command. Optional model overrides are `AMBIO_LIVE_CONVERSATION_MODEL` and
`AMBIO_LIVE_DRAW_FIRST_MODEL`. `AMBIO_LIVE_RECORD_DIR` chooses where the
per-vendor draw-first JSON report is saved (default: the OS temp directory's
`ambio-draw-first-recordings`). Keep console failures with the run's log tail.
Do not include credentials in reports.

Conversation trials use the production driver and runner. They make a read-only
request, a follow-up that requires the same native session and its history, and
a regular turn that asks the agent to run a shell command. The harness sets
stored mode values directly.
They check addressed replies, host-attributed presence and unchanged source.
Draw-first trials use the same launch route to propose a structural change,
verify no code changed before human approval, then approve and build the plan.

Also run the app locally and check:

1. Guided setup offers **Map with Grok Build** / **Map with Muse Code** when
   installed, including model selection and visible progress. The automatic
   default still prefers a runnable agent over a connected editor.
2. Send an ordinary message and a `/plan` turn from the agent panel. Check live
   activity, continued conversations and Stop. A Grok `/plan` turn should fail
   visibly if the read-only sandbox cannot start. Muse relies on its prompt for
   the plan turn's no-edit restriction.
3. Sign out of one CLI and send: the run must fail with a visible recovery
   path, not stay running indefinitely. For Grok, no browser may open until you
   press Sign in. Sign in there, once in the browser and once with a code, and
   sign out in Settings → Agents. Sign back in to Muse using its CLI.
   For Grok also check, on 1.x and 2.x: the model menu's thinking levels and
   that the chosen one is used; `/usage`; and a correction during a command,
   while it writes, and just as the reply ends (it must be answered in the same
   turn). Repeat a correction from the phone.
   For Muse check first that a reply can use Ambio's tools (ask it to read the
   map): it must be granted `sessionMcp`. Then a question from Muse, a
   correction as for Grok, an attached image, a skill typed as `/name`,
   thinking levels, `/usage`, each access level (a project edit, an ordinary
   command and a risky one; at Auto, that its reviewer lets Ambio's tools
   through; that a changed level holds on the next message), and that a signed-out turn says to run
   `muse login`. Record what `muse login` prints and whether any command
   reports the account, which sign-in from Ambio would need.
4. To test your own terminal sessions, use Settings → Agents → Add Ambio.
   Test `/ambio-map`, inbox watching, Repair, Test and Disconnect. Other
   clients' configuration and authored instructions must survive. Muse's
   global MCP entry is optional; moving Ambio must not abort unrelated Muse
   sessions. Removing dedicated setup preserves shared MCP/skill sources.

## Native launch failure and startup checks

- **Muse flag acceptance:** run `muse serve --help`, then the normal Muse
  conversation trial. Ambio must launch exactly `muse serve`, without
  `--yolo`; initialize, `session/start` with `allowAll`, and its first turn
  must succeed. Approval mode does not disable Muse's configured sandbox,
  select an unrestricted permission profile, or establish project trust.
- **Grok Linux sandbox:** on a disposable Linux host with no `bwrap` on PATH,
  try a `/plan` turn and guided setup mapping. Each must have a launch-failed receipt
  explaining “Install bubblewrap (bwrap on PATH)” before Grok is spawned.
  An ordinary turn skips this read-only preflight. On a host with `bwrap`
  installed but unusable user namespaces, the native failure must show the
  bubblewrap/user-namespace recovery message, keep the read-only arguments,
  and never silently restart with broader permissions. Install/fix bubblewrap
  and repeat the `/plan` turn. A native edit attempt must remain refused.
- **Slow Grok MCP startup:** the conversation trial can delay its isolated
  Ambio MCP server before initialization, without touching global config:

  ```sh
  AMBIO_LIVE_CONVERSATION_HOST=grok AMBIO_LIVE_MCP_DELAY_MS=25000 node --test mcp/e2e/conversation.live.mjs
  ```

  Repeat at 35000ms to cross Grok's own usual 30s server-start deadline. Grok
  may reject that server itself; record its outcome. Ambio must not impose a
  competing 30s session deadline, report that Grok is signed out, or create another
  session because of that startup timeout. Session new/load/resume have 120s
  deadlines; initialize remains bounded at 30s. The unit tests
  advance fake timers through slow new, load and resume responses and assert
  the stage-specific errors. Run with a retained session too, using the
  follow-up in the conversation trial.

## Muse denyUnmatched investigation

The driver now starts plain `serve`. Its normal turns use `allowAll`, preserving
Muse's configured sandbox/profile. **The no-edit restriction for `/plan` is
still prompt-based. Native enforcement remains unverified.**

The published MSP v1 schema admits `denyUnmatched` on `session/start` and
`session/setApprovalMode`. It admits only `mcpServers` in the per-session
configuration: there is no stable per-session tool-policy override for
“deny file edits but allow Ambio”. Each MCP override describes transport,
command, arguments, environment, framing and required/optional startup, with
no permission allowlist. Choosing a mode does not install new policy rules.
[Meta's permission documentation](https://dev.meta.ai/docs/muse-code/permissions)
also describes in-workspace file edits passing approval modes; a mode is not
proof of a read-only filesystem boundary.

The native probe requests
`denyUnmatched`, reads the architecture, creates an Ambio sheet, then explicitly
attempts one native file edit in the disposable project. It only passes if the
Ambio operations work, a native edit is actually attempted, and the canary is
unchanged. A model voluntarily declining to edit is inconclusive. Both start
and resume policy requests have protocol tests, but those cannot prove the
native policy's behavior. No native Muse binary is available here because the
installer domain is blocked; the live enforcement result is **pending**, not
reported as a successful experiment.

```sh
AMBIO_LIVE_MUSE_PERMISSIONS=1 node --test mcp/e2e/musePermissions.live.mjs
```

This writes `muse-denyUnmatched.json` under `AMBIO_LIVE_RECORD_DIR` (or the
usual temp recording directory). If native edits still pass, or Ambio's
mutating tools are denied, record that reason before considering a default
switch. Until a native policy/profile proves both requirements, replacing the
normal mode with `denyUnmatched` would claim an unproved boundary and may
break mapping. Existing user policy rules/profile can affect the result.

Record OS, CLI version, model, account plan, result and any native prompts.
Shared-skill deduplication and attribution of independently opened Grok
sessions that inherit another client's MCP entry remain a separate runtime
compatibility check. Ambio-started sessions receive explicit host identity.

## Recorded checks for this update

- Unit suite after launch review: 776 passed, 14 skipped, zero failures.
- Linux Electron delivery UI test with Grok/Muse protocol peers: passed.
- TypeScript check: passed.
- Production build: passed. Both installed-launcher MCP round trips and both
  Claude permission-hook MCP checks: passed.
- Signed-in native conversation/draw-first trials: pending Max's local run.
