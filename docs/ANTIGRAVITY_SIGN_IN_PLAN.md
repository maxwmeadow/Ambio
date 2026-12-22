# Antigravity: sign in with Google from Ambio

Status: implemented on `codex/antigravity-sign-in`, with the live Google login pending. See [the Windows test record](testing/ANTIGRAVITY_SIGN_IN.md). One of three parallel plans; the others are
[CLAUDE_SDK_AND_SIGN_IN_PLAN.md](CLAUDE_SDK_AND_SIGN_IN_PLAN.md) and
[CODEX_SIGN_IN_PLAN.md](CODEX_SIGN_IN_PLAN.md). They share the sign-in
contract at the end of this file.

## What and why

Add a **Sign in** button for Antigravity in Ambio that signs the person's own
`agy` in with Google, using Antigravity's own ACP sign-in. No terminal needed
when the person is signed out.

Sign in to the **normal `agy` profile** (Max, 2026-11-19): Ambio's runs and
the terminal `agy` stay signed in together. This differs from T3 Code, which
keeps a separate profile per account with `--gemini-dir` and installs its own
copy of the CLI. Ambio does neither: it uses the `agy` the person installed
and its default data directory.

**Update 2026-12-22:** Antigravity's print mode was removed (DECISIONS). Read
"both routes" below as ACP only.

## Ground rules

- **Keep both Antigravity routes as they are.** ACP (`agy acp`) for the models
  the signed-in session offers over ACP (Gemini), print mode (`agy -p`) for
  other models (Claude and GPT through Antigravity). Do not change
  `electron/antigravityTransport.ts` routing or the print driver (Max,
  2026-11-19). The sign-in must work for both routes; check that print mode
  sees the login (see *Shared login check*).
- Ambio never reads, stores, logs or forwards Google credentials. `agy`
  stores its login itself.
- Do not pass `--gemini-dir` or `--app-data-dir`; use `agy`'s defaults so the
  profile is the terminal's.
- Do not touch the Claude Code or Codex drivers; other sessions are changing
  them at the same time.
- Personal Google sign-in (`oauth-personal`) only. Gemini Enterprise, API key
  and Vertex/Agent Platform methods are out of scope (add to WORK.md Inbox).

## How Antigravity signs in (verified on agy 1.5.8, Windows)

- `agy acp --help` lists `--login`: "Log in with Google interactively, then
  exit (ACP terminal auth)".
- ACP `initialize` on `agy acp` returns `authMethods`: `oauth-personal`
  ("Log in with Google"), `oauth-business`, `gemini-api-key`,
  `agent-platform`.
- T3 Code's implementation of the same runtime (MIT, read for reference only;
  do not copy its Effect code) shows the `--login` flow: `agy acp --login`
  prints a line starting `Open the following link to authenticate the ACP
  server: ` followed by a Google URL
  (`https://accounts.google.com/o/oauth2/auth`, `response_type=code`, one
  `state`, `redirect_uri=https://antigravity.google/oauth-callback`). The
  person signs in; Antigravity's page shows a code. `agy` reads that code (or
  the full callback URL) as one line on stdin, stores the login and exits.
  Older runtimes used a `127.0.0.1` loopback redirect and the path
  `/o/oauth2/v2/auth` instead.
- T3 checks sign-in by sending ACP `authenticate` and treats error code
  `-32000`, or `-32603` with a message starting "No browser is available
  here", as "sign-in required".

Verify every one of these on the installed `agy` before relying on it; T3's
behaviour is evidence, not a contract.

## Implementation notes

On Windows, `agy` 1.5.8 prints the Google URL on a separate line after
“Open this link in a browser to log in with Google:”. The provider also accepts
the inline ACP prompt described below. The native login command supplies the
manual browser flow under the normal local environment. Setting
`SSH_CONNECTION` changed access to the local credential store during
qualification, so the provider inherits the existing environment.

The status probe uses `initialize` and an empty `session/new`. In the live
probe, headless `authenticate` reported that it could not open a browser even
with an existing login. `session/new` returned `-32000` on a signed-out
profile and opened a session on the signed-in profile.

## Design

All of it in `electron/antigravitySignIn.ts`, using Ambio's existing
`electron/acpClient.ts` where it speaks ACP.

### Status

1. Start `agy acp` with the launcher Ambio already resolves (as
   `antigravityTransport.ts` and the catalog do: `windowsHide`, no extra
   directory flags, a temporary empty `cwd` like the catalog uses).
2. Initialize ACP, then call `session/new` in the scratch directory without
   MCP servers or a prompt. A session opens when the CLI can use its cached
   login. The sign-in-required errors above give `signedOut`. Close the
   empty session and stop the probe process. A 15-second timeout also ends
   the probe and gives `signedOut`.
3. Account name and plan: use what `agy` reports, if anything (the
   `authenticate` result, session metadata or the existing `/usage` reading
   in `electron/agentUsage.ts`). Do not call Google APIs directly to find
   the account. If nothing reports it, show "Signed in" without a name.
4. `agy` missing: `unavailable` ("Install Antigravity to sign in."). An `agy`
   without `--login`: `unavailable` ("Update Antigravity to sign in from
   Ambio.").

### Sign in

1. Spawn `agy acp --login` (stdin and stdout piped, `windowsHide`). Emit
   `starting`.
2. Read stdout lines. Parse the URL after the standalone Google prompt or
   on the inline ACP link line. Validate it as above (origin
   `https://accounts.google.com`, path, exactly one `state`, `redirect_uri`
   either `https://antigravity.google/oauth-callback` or a `127.0.0.1` port
   >= 1024). Anything else: `failed` ("Antigravity returned a sign-in link
   Ambio does not recognise."), kill the process. Do not log the URL.
3. Open the URL with `shell.openExternal`. Emit `waiting` with `url` and,
   for the code redirect, `acceptsCode: true` and the message "Sign in with
   Google, then paste the code the Antigravity page shows."
4. `submitCode(code)`: accept either a bare code (letters, digits, `.`, `_`,
   `~`, `/`, `-`, up to 2048 characters) or the full callback URL whose
   `state` matches the pending one; reject anything else in the component
   ("That is not the code from the Antigravity page."). Write the value and a
   newline to `agy`'s stdin. Emit `verifying`.
5. For the loopback redirect (older runtimes) there is nothing to paste when
   the browser is on the same machine: `agy` receives the callback itself.
   Keep `acceptsCode: false` in that case.
6. When `agy` exits 0, re-run *Status*; `signedIn` ends the flow. A non-zero
   exit or a status still signed out: `failed` with `agy`'s message (strip
   any URL or code from it).
7. Cancel and the 10 minute limit kill the process (and its children on
   Windows: use the same tree-kill approach the runner uses).

Do not let `agy acp --login` open a browser itself in addition to Ambio. If
it does (it may honour `BROWSER`), either let it and skip Ambio's
`openExternal`, or point `BROWSER` at a no-op for the child; pick one after
testing and say which in ARCHITECTURE.md.

### Sign out

`agy` has no documented logout command on 1.5.8 (`agy --help` shows none).
Do not delete files in `~/.gemini` to fake one. Leave Sign out out of the
provider (`signOut` undefined) unless the installed `agy` offers a logout
command or ACP method; if it does, use it and refuse while an Antigravity run
is active.

### Shared login check

After a successful sign-in, confirm both routes see it: an ACP session
(`session/new`) and a print-mode call (`agy -p` with a trivial prompt is
acceptable in a manual test, not in automated tests). If print mode uses a
different store and does not see the login, stop and report it in WORK.md as
a ❓ item for Max rather than adding a second sign-in.

### Runs that find Antigravity signed out

Where an Antigravity run fails because `agy` is not signed in (ACP: the
sign-in-required errors above on `authenticate` or `session/new`; print mode:
its auth error text, found by running a turn while signed out), mark the
error event with `signIn: 'antigravity-cli'` (shared contract) so the turn
shows the Sign in button. This touches only the error mapping, not the
routing.

## Tests

- `electron/antigravitySignIn.test.mjs` with a fake `agy` script that
  implements: `acp` (initialize, headless authenticate signed in or with each
  sign-in-required error) and `acp --login` (prints the link line, waits for
  a stdin line, exits 0 or non-zero). Cover status signed in/out, link
  validation (good code redirect, good loopback, wrong origin, two `state`
  values), code submission (bare code, callback URL with matching and
  mismatched `state`), cancel, failure and a process that never prints a link
  (timeout).
- Live, on Windows: from a signed-out `agy`, sign in from Settings → Agents;
  confirm the terminal `agy` is signed in; run one ACP (Gemini) turn and one
  print-mode (Claude model) turn. Record the `agy` version in
  `docs/testing/` (add a short `ANTIGRAVITY_SIGN_IN.md`).

## Done when

From a signed-out `agy`, the person can sign in with Google from Settings →
Agents, from Antigravity's guide and from a failed Antigravity turn, without
a terminal; both routes work afterwards; the terminal `agy` shares the login;
cancel leaves nothing running; the checks in `AGENTS.md` pass.

## Docs to update

- `docs/DECISIONS.md`: one row. Ambio signs Antigravity in with Google by
  running `agy acp --login` on the person's default profile, shared with the
  terminal; no separate profile, no managed runtime; both the ACP and print
  routes stay. (Max, 2026-11-19.)
- `docs/ARCHITECTURE.md`: the Antigravity paragraph; add the sign-in
  provider and how the link and code are handled.
- `CHANGELOG.md` (Unreleased): "Sign in to Antigravity with Google from
  Ambio".
- `WORK.md`: remove the item, add a Done log line; Enterprise/API key sign-in
  and a managed runtime go to the Inbox.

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
