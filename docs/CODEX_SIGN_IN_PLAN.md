# Codex: sign in from Ambio through the App Server

Status: implementation on `codex/codex-sign-in` is ready for an interactive Windows account check (plan by Max, 2026-11-19). One of three parallel plans; the others are
[CLAUDE_SDK_AND_SIGN_IN_PLAN.md](CLAUDE_SDK_AND_SIGN_IN_PLAN.md) and
[ANTIGRAVITY_SIGN_IN_PLAN.md](ANTIGRAVITY_SIGN_IN_PLAN.md). They share the
sign-in contract at the end of this file.

## What and why

Add a **Sign in** button for Codex in Ambio that signs the person's own Codex
in with their ChatGPT account, using the Codex App Server's built-in login
(`account/login/start`). The result is exactly the login `codex login` would
create: Codex stores it where it always does, so the terminal `codex` is
signed in too, and every Codex feature works (including Fast speed).

This is **not** T3 Code's "managed ChatGPT" route, where the app holds a
Sign in with ChatGPT token and feeds it to Codex. That route loses Fast and
Ultrafast and some features. Max chose the native Codex login (2026-11-19).
Ambio chat's own ChatGPT connection (`electron/chatgptAuth.ts`,
`ChatGPTConnection.tsx`) stays exactly as it is and is separate; do not merge
the two or reuse its tokens.

## Ground rules

- Ambio never reads, stores, logs or forwards Codex credentials. It sends the
  App Server `account/login/start` and opens the URL it returns. Codex writes
  its own credentials (file or OS keyring, per the person's Codex config).
- Use the person's installed Codex, found as today
  (`findDeliveryCli` / `selectedDeliveryCli` in `electron/agentDelivery.ts`).
- Do not touch the Claude Code or Antigravity drivers; other sessions are
  changing them at the same time.
- Exec-transport Codex conversations keep working unchanged; they use the
  same login.

## The App Server account API (verified on Codex 0.162.1)

Generated with `codex app-server generate-ts --out <dir>` (files under `v2/`).
Regenerate for the version you test against and check these shapes before
coding; they are the source of truth, not this table.

| Call | Params | Result |
|---|---|---|
| `account/read` | `{ refreshToken?: boolean }` | `{ account: Account \| null, requiresOpenaiAuth: boolean }`; `Account` is `{ type: 'chatgpt', email, planType }`, `{ type: 'apiKey' }` or `{ type: 'amazonBedrock', ... }` |
| `account/login/start` | `{ type: 'chatgpt' }` (also `chatgptDeviceCode`, `apiKey`, `chatgptAuthTokens`, Bedrock) | `{ type: 'chatgpt', loginId, authUrl }` or `{ type: 'chatgptDeviceCode', loginId, verificationUrl, userCode }` |
| `account/login/cancel` | `{ loginId }` | status |
| `account/logout` | none | |
| notification `account/login/completed` | | `{ loginId, success, error, ... }` |
| notification `account/updated` | | `{ authMode, planType }` |

`account/rateLimits/read` is already used by `CodexAppServer.rateLimits()`.

## Design

### A small account client

`electron/codexAppServer.ts` `CodexAppServer` is built around one turn (its
constructor takes the turn; `initialize` sends Ambio's client identity). Add
a separate, small client in `electron/codexSignIn.ts` that:

- starts `codex app-server` with the resolved launcher (same spawn options as
  runs: `windowsHide`, `ELECTRON_RUN_AS_NODE` for a bundled-node launcher),
- sends `initialize` with the same client identity Ambio uses for runs
  (factor the identity and the JSON-RPC line reader out of `CodexAppServer`
  if that is cleaner than copying; keep `CodexAppServer`'s behaviour
  unchanged),
- performs one account operation and exits. It never starts a thread.

### Status

`status()` runs `account/read` with `refreshToken: false`.

- `account.type === 'chatgpt'`: `signedIn`, `account` = email, `plan` =
  `planType` in words ("Plus", "Pro", "Business", ...; show the raw value
  title-cased if unknown).
- `account.type === 'apiKey'` or Bedrock: `signedIn` with a short message
  saying it uses an API key (or Bedrock); offer Sign out only for `apiKey`
  logins Codex itself stored, never for an environment variable key.
- `account === null` and `requiresOpenaiAuth`: `signedOut`.
- Codex missing: `unavailable` ("Install Codex to sign in."). Codex too old
  to have `account/login/start`: `unavailable` with "Update Codex to sign in
  from Ambio." (detect by the method-not-found error, not by version
  sniffing).

### Sign in

1. Start the account client and send `account/login/start` `{ type:
   'chatgpt' }`. Emit `starting`, then `waiting` with `url: authUrl`.
2. Validate that `authUrl`'s origin is `https://auth.openai.com` (allowlist
   in the file), then open it with `shell.openExternal`. Codex runs its own
   local callback listener for this flow; Ambio does nothing else with the
   URL.
3. Wait for `account/login/completed` with the matching `loginId`.
   `success: true`: emit `verifying`, run `account/read`, emit `signedIn`.
   `success: false`: `failed` with Codex's `error` text.
4. Cancel: `account/login/cancel` `{ loginId }`, then end the process.
   Ending the flow any other way (window closed, timeout of 10 minutes) also
   cancels.
5. **Device code fallback.** If the browser flow cannot start (Codex reports
   its callback port is busy, or the person chooses "Use a code instead"
   in the component while waiting), start `{ type: 'chatgptDeviceCode' }`:
   `waiting` with `url: verificationUrl` and `userCode`. The component shows
   the code with Copy. Completion is the same notification. The link label is
   "Use a code instead"; show it only while waiting on the browser flow.

### Sign out

`account/logout`, then `account/read` to confirm. Refuse while a Codex run is
active in any project ("Stop Codex's running turn first"), because running
App Servers share the login.

### Runs that find Codex signed out

Where a Codex run fails because Codex is not signed in (App Server error on
`thread/start` / `turn/start`, or the exec route's auth error), mark the
error event with `signIn: 'codex'` (shared contract) so the turn shows the
Sign in button. Find the error shapes by running a turn while signed out;
match the App Server's error code or type where it gives one, not message
text. Replace the readiness wording in `agentDelivery.ts`
("Sign in to this CLI before starting a run.") for Codex with the
component, without changing it for other CLIs.

## Tests

- Unit tests in `electron/codexSignIn.test.mjs` with a fake App Server
  script (stdin/stdout JSON-RPC) covering: status for each account type,
  signed out, method not found, browser sign-in success, failure, cancel,
  device code, sign out, sign out refused during a run, and URL origin
  rejection.
- Live, on Windows: sign out in a terminal (`codex logout`), sign in from
  Settings → Agents, confirm `codex login status` in a terminal reports the
  same account, run a Build turn, sign out from Ambio, confirm the terminal is
  signed out. Record the Codex version in
  `docs/testing/CODEX_APP_SERVER.md`.

## Done when

From a signed-out Codex, the person can sign in from Settings → Agents, from
Codex's guide, and from a failed Codex turn, without a terminal; the terminal
`codex` is signed in to the same account afterwards; status shows the account
and plan; device code works when the browser flow cannot; sign out and cancel
work; the checks in `AGENTS.md` pass.

## Docs to update

- `docs/DECISIONS.md`: one row. Ambio signs Codex in through the App
  Server's own `account/login/start` (ChatGPT browser login, device code as
  fallback), so the login is Codex's own and shared with the terminal; Ambio
  chat's Sign in with ChatGPT connection stays separate and is not used for
  Codex. (Max, 2026-11-19.)
- `docs/ARCHITECTURE.md`: the Codex App Server paragraph; add the account
  client and the sign-in provider.
- `CHANGELOG.md` (Unreleased): "Sign in to Codex with ChatGPT from Ambio".
- `WORK.md`: remove the item, add a Done log line; anything noticed goes to
  the Inbox.

For branch reconciliation, the implementation adds optional `canSignOut` and
`canUseDeviceCode` state fields. A provider reports `canSignOut` for the
current account, and the browser flow requests device code through
`start(hostId, 'device-code')`. The main process advertises the registered
provider through `DeliveryHost.signIn`; Settings and the guide use that field.
Renderer status reads use the shared cache, including on window focus.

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
