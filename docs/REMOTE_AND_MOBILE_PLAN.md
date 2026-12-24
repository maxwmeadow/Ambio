# Remote sessions and the Ambio mobile app - plan

Status: Phase A decided (D1, D3, D5, D6, D11-D13 in DECISIONS 2026-12-05), nothing built. Requested by Max on 2026-12-04: "plan out
everything I would need to build an iOS app so I can have remote agent sessions
with my computer", then "look into extreme detail on remote sessions, figure out
what parts of Ambio could move over to a mobile experience", with the business
frame that the local app is open source and the money is in teams working
together through paid cloud services, including the app for remote sessions.

Revised the same day after an independent review by GPT-6.2-Sol through the
Codex CLI, at Max's request. Every claim it made about the code was checked
before being accepted. What changed, what was modified and what was rejected is
in §16.

Revised a second time, also on 2026-12-04, after reading the source of T3 Code
(pingdotgg/t3code at 276d1ee5), at Max's request: it drives the same agents
through the same harness interfaces and ships iOS and Android apps for remote
sessions. §3.1 describes how it works and what this plan takes from it, adapts or
rejects; §16 logs what changed.

Decisions this plan needs are listed in §12 and raised in [../WORK.md](../WORK.md)
as ❓ items. Nothing here reverses a row in [DECISIONS.md](DECISIONS.md); where it
touches one (privacy, the private collaboration repository, the paid tier) it
says so.

Contents:

1. [Summary](#1-summary)
2. [Goals and non-goals](#2-goals-and-non-goals)
3. [The landscape in December 2026](#3-the-landscape-in-december-2026)
4. [How Ambio runs agents today, and what that means for remote use](#4-how-ambio-runs-agents-today-and-what-that-means-for-remote-use)
5. [What moves to the phone](#5-what-moves-to-the-phone)
6. [Business model and the open/closed line](#6-business-model-and-the-openclosed-line)
7. [Architecture](#7-architecture)
8. [Security and privacy](#8-security-and-privacy)
9. [The mobile app](#9-the-mobile-app)
10. [Teams: how remote sessions become the paid product](#10-teams-how-remote-sessions-become-the-paid-product)
11. [Roadmap](#11-roadmap)
12. [Decisions needed](#12-decisions-needed)
13. [Risks](#13-risks)
14. [Appendix: draft contracts](#14-appendix-draft-contracts)
15. [Sources](#15-sources)
16. [Review log](#16-review-log)

---

## 1. Summary

**Phone control of a local coding agent is no longer a differentiator.**

- Anthropic, OpenAI and Grok Build (Cursor, renamed on 2026-11-30) all ship it.
- **T3 Code** ships it open source (MIT), for the same agents Ambio runs, through the
  same harness interfaces (Claude Agent SDK, Codex App Server, ACP), with App Store
  and Google Play apps, web and desktop clients, free tunnelling for three
  machines, and a large user base. It is the closest comparison and the plan now
  borrows its proven server design (§3.1).
- Happy and Happier ship it open source.
- Happier does it for many agents and is end-to-end encrypted by default.

Ambio's mobile app is worth building for what those cannot do:

- **Architecture-level review on the go.** "What did this turn change in the
  architecture, and is that acceptable?" comes before "which lines changed". You
  can approve or reject an agent's map proposal from the phone. This is
  PRODUCT.md's design law "review units are architectural claims, never raw
  events", carried to a small screen. It is the strongest claim, and the slice in
  §11 proves it first.
- **One approval desk for the agents Ambio runs.** Eight CLIs, Ambio chat and agent
  teams. T3 Code and Happier also span many agents, so this alone is not unique.
  What is unique is the combination with the map and the work-order record.
- **End-to-end privacy that includes notifications.** T3 Code's sessions are
  TLS to Cloudflare's edge, and its notifications carry conversation and project
  titles through its relay to Apple and Google. Ambio's privacy page promises
  project names never leave the machine; the plan keeps that true for sessions and
  for notification text (§8.4).
- **Approvals that reach you, so safer access levels become practical.** Today an
  unanswered permission is refused after 110 seconds. With approvals on the
  phone, *Ask me* stops meaning "sit at the desk". This works only on routes that
  actually enforce access levels (§7.7).
- **A path to teams.** The paid product is architecture governance for teams:
  routed approvals, review of agents' architectural changes, drift checks in
  pull requests. The phone is one surface for it.

**Two engineering facts shape everything.**

1. **The renderer owns conversation orchestration.** The React panel composes each
   turn, writes the work order, calls `agent:deliver`, follows runs by polling
   plus Codex IPC invalidations, keeps the message queue in `localStorage`, and
   fires the desktop notifications. A phone cannot rely on a renderer that may
   not be open. Conversation ownership has to move out of the renderer, into a
   host core with no Electron dependency that ends up in its own process, the
   way T3 Code's desktop app supervises a separate server (§7.2).
2. **Access levels are not uniformly enforced across clients.** Copilot Build runs
   with `--yolo`, Cursor with `--force`, and Antigravity's print route only at full
   access. A phone's permissions must be decided on what the chosen route will
   **actually** be able to do, not on a label.

   *Update 2026-12-22:* Copilot, Antigravity and Grok now offer levels, and Antigravity's
   print route is gone; `ROUTES` holds the current values.

**Sequencing (revised):** do not make a desktop-wide migration the price of the
first phone session. Build a **vertical slice through the real architecture**:

- Windows, one allowlisted project, Claude Code, Tailscale only.
- A `ConversationService` in the host core as the only path the phone uses, built
  from the start for the operations the slice needs, on a transactional event
  store with command receipts and an outbox (§7.3).
- Pairing and device authentication.
- An Expo app that can start, follow and stop a turn, answer an approval in the
  app, and show one turn's architecture claim with its evidence.

Then widen the service and move the desktop renderer onto it, then add the
end-to-end relay and push.

**Recommended shape (revised after T3 Code, §3.1):**

- One `ConversationService` in a **host core** (`host/`, Node, no Electron
  imports, enforced by a test). In the slice it is loaded by Electron main. In
  Phase B it moves into its own process, `ambio-host`, supervised by Electron
  for desktop use. The same host can be deployed separately for hosted workspaces.
- **One wire boundary.** The desktop renderer and phones speak the same
  authenticated protocol to the host, as the renderer already does with archd.
  No IPC side door that a remote client lacks (D12).
- The host's own SQLite store holds conversation events, projections, command
  receipts and an outbox, committed in one transaction. Run files become the
  runner's private launch record (D13).
- archd stays loopback-only and remains the authority for work orders, the map and
  the CLI permission desk.
- Pairing by QR code. Tailscale first. Later an outbound-only, content-blind relay
  with Noise sessions and APNs push.
- An Expo app in this repository, open source, sharing `src/shared` contracts,
  built in the cloud by EAS so Max's Windows machine is enough.
- **Open and free:** the gateway, protocol, app and a self-hostable relay. A hosted
  relay as a **capped free beta**.
- **Paid and private:** team governance in `collab-service`, which stays parked
  until there is recurring personal use and a tested team offer.

**Effort, honestly:**

| Stage | Estimate |
|---|---|
| Slice to daily dogfood | 2-3 weeks (re-estimate after real locked-phone and reconnect testing) |
| Desktop cutover, including the host process split | 3-4 weeks |
| Relay and push | 2-3 weeks |
| Personal product that works anywhere | about 9-13 weeks |

T3 Code's Claude adapter alone is about 16,600 lines and its app carries twelve
native modules. Parity with it is not a goal; the estimates are for the narrower
product this plan describes.

Teams is a separate, later program.

---

## 2. Goals and non-goals

**Goals**

1. Max can run, steer, approve and review agent work on his own computer from his
   iPhone, from anywhere, daily.
2. Remote use is safe by construction:
   - paired devices only;
   - authorization based on what a route can actually do;
   - every consequential remote action recorded durably with who did it;
   - instant revocation;
   - content-blind relaying.
3. Every client notifies, and the queue survives reloads. Desktop remote access
   and agent execution end when the person closes Ambio.
4. The design extends to teams without a rewrite: principals, command records,
   policy checks and the event model are the same ones an organization uses.
5. It stays true to the product rules: every artifact stays writable by human and
   agent (PRODUCT.md §1), changes are journaled and attributed, and PRIVACY.md stays
   honest.

**Non-goals (for now)**

- Editing the Floor or sheets by drag and drop on a phone. Reading the map is in
  scope; spatial authoring is not (§5.5).
- A code editor on the phone.
- Running agents in the cloud for individuals. Hosted hosts are a later lever (§10.5).
- Controlling agents Ambio does not run (Claude Desktop, IDE extensions). Their
  Ambio tool activity can be shown read-only.
- Android and iPad until the personal product works (Phase E).

---

## 3. The landscape in December 2026

| Product | Where the agent loop runs | What the relay can see | Agents | Eligibility |
|---|---|---|---|---|
| Claude Code Remote Control (Claude app) | Your computer | "All traffic travels through the Anthropic API over TLS"; the transcript and tool activity are stored on Anthropic servers | Claude Code | Pro, Max, Ultra, Team, Enterprise; API keys not supported |
| Codex remote (ChatGPT app) | Your computer (ChatGPT desktop app on Mac or Windows, QR pairing) | Docs say "a secure relay layer"; the published remote-control transport sends JSON envelopes over WSS with no application-layer encryption, so the relay endpoint can read content (inferred from the code; retention not documented) | Codex | ChatGPT accounts with Codex access |
| T3 Code (MIT) | Your computer or any server (`t3 up`); the desktop app supervises a separate Node server | Direct (LAN, Tailscale, SSH) or T3 Connect: a Cloudflare Tunnel per machine, so TLS ends at Cloudflare's edge; T3's relay brokers sign-in and is not in the data path. Push and Live Activity text (conversation and project titles, status) passes through T3's relay | Claude, Codex, Grok Build, OpenCode, Antigravity, Kiro, Pi, Muse, fx, any ACP agent | Free; T3 Connect free for 3 machines, more with a paid T3 Chat plan; push needs T3 Connect |
| Grok Build (formerly Cursor) iOS | "The agent loop runs in Grok Build's cloud", tools on your computer | Not documented as end-to-end | Grok Build | Paid plan to start runs |
| Happy (MIT) | Your computer (CLI wrapper) | TweetNaCl; relay sees ids, timestamps, push tokens; stores encrypted history until deleted; PostHog analytics without content | Claude Code, Codex, Antigravity, ACP | Free |
| Happier (MIT) | Your computer (daemon) | End-to-end by default; optional plaintext self-host mode; sees ids, timestamps, turn status, usage | Claude, Codex, OpenCode, Grok Build, Antigravity, Copilot, Devin, any ACP agent | Free; self-hostable |
| Claude Ship (Anthropic) | Not remote control: agents for GitHub pull requests | n/a | Claude | Team and Enterprise |

What this tells us:

- **Table stakes:** QR pairing, outbound-only connections, a relay, notifications
  for "finished" and "needs you", approvals, steering, diffs, and "your computer
  must be awake".
- **The vendors' relays can read content.** End-to-end encryption by default is a
  real trust advantage for a tool whose privacy page promises code never leaves
  the machine, but only if Ambio describes precisely what it covers (§8.6).
- **T3 Code already covers the cross-agent remote loop, well, for free.** Before
  building the generic parts, use its iOS app against Max's Windows machine for a
  few days as the baseline (§11, Phase 0). Do not wrap it or Happier: either would
  bring its own session, approval and work-order authorities into conflict with
  Ambio's.
- **Claude Ship shows where team money is:** policy-defined approvals as required
  GitHub checks. Ambio's team offer has to integrate with the pull-request workflow
  too, and win on architecture-level judgment (§10).

### 3.1 T3 Code, read from its source

Read at pingdotgg/t3code 276d1ee5 (2026-12-05 UTC): its internals docs
(`docs/internals/01`, `04`, `05`, `06`, `09`), `SECURITY.md`, the user docs on
remote access, notifications, background service and permission modes, and the
code behind the claims that matter here.

**How it is built.**

| Concern | T3 Code |
|---|---|
| Process model | A headless Node server owns providers, terminals, Git, checkpoints and state. The desktop app spawns it as a child process and restarts it with backoff (`apps/desktop/src/backend/DesktopBackendManager.ts`); `t3 up` runs the same server as a background service (Task Scheduler on Windows while signed in, launchd, systemd). Closing the desktop's last window stops its local server; the service is the answer for unattended use |
| One boundary | "The desktop app bundles a server, but its renderer follows the same boundary." Web, desktop and mobile are all clients of one authenticated WebSocket RPC, with wire types in `packages/contracts` |
| Orchestration | Commands are serialized; an orchestrator decides events from current state without I/O; events, persisted projections, **command receipts** and **outbox effects** commit in one SQLite transaction; an effect worker runs side effects after commit and feeds results back as commands. An acknowledgement means intent committed. Effects tied to a lost provider process are retired on recovery, never replayed. The event log keeps a bounded replay window; projections are the source of truth |
| Providers | One adapter per provider behind a declared capability object (`supportsInterrupt`, `supportsActiveSteering`, `pendingRequestsSurviveRestart`, and so on). "Orchestration and clients read capabilities, never provider names" |
| Approvals | Claude's `canUseTool` and Codex approvals wait with **no host deadline**, until answered, interrupted or the session ends; they do not survive a server restart (`pendingRequestsSurviveRestart: false`) |
| Streams | Subscriptions resume with `afterSequence`; a gap the server cannot replay answers `snapshot-required`. Each live subscriber has a budget (1,000 items, 8 MiB) |
| Client runtime | `packages/client-runtime` owns connection supervision, retries, caches and subscriptions for web, desktop and mobile alike. A socket that died while the phone was suspended gives no close event, so on resume the app races a replacement against a probe. Reconnection never replays mutations; idempotency belongs to each operation |
| Auth | Pairing issues a scoped session; scopes only narrow. Every RPC declares its required scope in one table (`RpcAuthorization.ts`). Tokens are DPoP-bound to an ES256 key the phone keeps in the Keychain; sockets use short-lived tickets so tokens never appear in URLs. Routes are untrusted hints: a client verifies an endpoint answers as the expected environment before sending credentials. `SECURITY.md` states plainly that a full-scope session is a shell |
| Transport | LAN, Tailscale HTTPS, SSH, or T3 Connect. Several routes per machine, tried in priority order, switching back to direct routes when they return. T3 Connect gives each machine a Cloudflare Tunnel; Clerk is the cloud identity; confidentiality is TLS per hop |
| Push | The host publishes "agent activity" (conversation title, project title, model, status, deep link) to the relay, which keeps per-account rows with a time-to-live, detects transitions and sends APNs and FCM alerts and Live Activity updates. Push needs T3 Connect; direct and Tailscale connections alone get none |
| Mobile app | Expo SDK 58, React Native 0.88, `expo-widgets`, `expo-notifications`, `expo-secure-store`, `expo-sqlite`; twelve in-repo native modules including its own WebSocket, terminal, diff viewer and notification modules; development, preview and production builds installable side by side; iOS 18 or later |
| Business | MIT, free. T3 Connect is free for three machines; a paid T3 Chat plan raises the limit. Team-shaped features (managed policy with mode ceilings, guest links, linked environments) are free |

**What this plan takes from it.**

1. **A separate host process with one wire boundary** (D12, §7.2). This is the
   alternative the first review raised and this plan underweighted. Ambio's
   runners (`agentDelivery.ts`, `agentChat.ts`, `claudeAgentSdk.ts`,
   `codexAppServer.ts`, `acpClient.ts`) import nothing from Electron, so the move
   is wiring, not a rewrite.
2. **The transactional orchestrator:** events, projections, command receipts and
   an outbox in one SQLite transaction (D13, §7.3, §7.4). It replaces this plan's
   hand-written multi-state command record and its projection over JSONL files.
3. **No host deadline for approvals on protocol routes** (D7, §7.6). T3 Code runs
   the same engines this way in production, which answers the "engine
   qualification" question for the Claude Agent SDK and the Codex App Server.
4. **Capability objects per route** that clients read instead of names (§7.7).
5. **Per-operation declared authorization** with a test that no operation lacks
   one, and a `SECURITY.md`-style list of principals and boundaries (§7.7, §8.1).
6. **A shared client runtime** for the phone and, from Phase B, the desktop
   renderer, with its connection rules (§9.2).
7. **Several routes per machine with identity pinned to the host key** (§7.8).
8. **Push rules:** alert on transitions only, a missing baseline is a replay not a
   transition, completion alerts only while fresh, per-device preferences,
   suppression while the app is in the foreground, grouping (§8.4).
9. **Development, preview and production builds side by side** (§9.1).

**What it adapts.**

- **Push content.** T3 Code's relay sees titles. Ambio's host computes the
  transitions itself and sends the relay a category and an encrypted payload that
  the phone's notification extension decrypts (§8.4). The relay keeps no activity
  rows.
- **Process supervision.** The desktop owns the host's lifetime. Closing the
  desktop app stops its local host (§7.10).

**What it rejects, and why.**

- **Cloudflare Tunnel as the remote route.** It is cheaper to build than an
  end-to-end relay, but Cloudflare's edge terminates TLS and could read every
  session. That breaks Ambio's privacy promise. Noise end to end over a
  frame-forwarding relay keeps it (§7.11, §7.12).
- **Plain HTTP on the LAN.** T3 Code allows it as the user's choice. Ambio's
  listener stays on Tailscale until Noise makes any route safe to use.
- **The default full-scope grant.** T3 Code gives every paired device a shell's
  worth of power by default and says so. Ambio keeps the `edits` ceiling by
  default (D6): the phone is the device most likely to be lost.
- **Feature parity.** Terminals, device streaming, remote browsers, linked
  machines and thread moves on the phone are not goals.

**What it means for the product.** A strong, free, open-source app already
covers generic remote control of these agents on every surface. Ambio's phone
app is worth building only for what T3 Code does not do: the architecture claim
of each turn, review against work orders and map proposals, end-to-end privacy
that includes notifications, and later team governance. Its free managed policy,
guest links and linked environments also mean the team offer cannot be mode
ceilings or thread sharing (§10.3).

T3 Code's source is MIT. Study it rather than vendor it; any code borrowed keeps
its notice in the third-party licences, and none of its names or branding is
used.

---

## 4. How Ambio runs agents today, and what that means for remote use

Read against `origin/main` at 450665f5 (2026-12-04), corrected by the review.

### 4.1 Where each piece lives

| Capability | Lives in | Remote consequence |
|---|---|---|
| Ambio chat runtime | `electron/agentChat.ts` (`AgentChat`), main. Consumes OpenCode's SSE stream for live parts; a 1 s monitor keeps running turns current; snapshots (`ChatSnapshot`) are what the renderer reads | Outside the renderer already; its parts are ingested as events (§7.4) |
| CLI runs (8 clients) | `electron/agentDelivery.ts` (`DeliveryRunner`), main. Per-run `<key>.json` receipt and `<key>.events.jsonl`; `events(after)` folds by item id **then** slices the folded array, so an earlier item updated later is missed by an `after` reader; the file is compacted in place past a size threshold | These files are the only history for print-mode clients; the remote stream needs a real change cursor (§7.4) |
| Composing a turn | `SendToAgentDialog.tsx`: `saveDelivery` posts `/api/canvas/send`, `launchDelivery` calls `agent:deliver` | Moves to the host |
| Queue and dispatch | `localStorage` + a React effect in `SendToAgentDialog.tsx` | Moves to the host |
| Following runs | `useAgentDelivery` polls (1 s live, 3 s idle with the panel open; 1.5 s / 5 s folded) and refreshes on `agent:delivery-updated` IPC invalidations | The host pushes instead |
| Headless turn start | `TeamHost.startTurn` in `main.ts` (canvas/send, then `deliver()`); scheduled resumes have their own path | Proof that main can start turns; these paths join the service |
| CLI permissions and questions | archd `permissionDesk`, in memory. Default wait **110 s**, maximum **10 min** in archd; the runner's HTTP timeouts are 115 s and 605 s. archd **broadcasts** patches (opened, resolved, expired, cancelled); the renderer hydrates with GET and applies them. Antigravity's ACP route asks the desk from `main.ts`, separately from `DeliveryRunner.askPermission`. For the Claude Agent SDK, Codex App Server and ACP routes these deadlines are Ambio's own (`AbortSignal.timeout` in `DeliveryRunner.askPermission`), not the engine's | The desk is the right authority for decisions. `decide` records **no deciding principal**; longer waits are Ambio's choice to change (§7.6) |
| Ambio chat approvals | `AgentChat.approve/answer` | A second decision path to unify behind one command |
| Activity record | `agent:action` (`internal/api/agentlog.go`), best-effort by design | Not an audit log; consequential remote actions need a durable record |
| Notifications | Renderer only: Ambio chat replies (`AgentChatPanel.tsx`) and work-order notices (`sheetStore.ts` via `workOrderNotice.ts`), both only while the renderer runs and is unfocused | Main-side attention for every client |
| Review Changes | `history:list/files/versions` (`changeHistory.ts`) resolve the **focused** checkout; working changes read the live checkout | A remote review must name the checkout and revision it shows (§7.9) |
| Architecture snapshots | Can lag a turn's end while indexing settles (ARCHITECTURE.md) | Review shows "still settling" until settled |
| Map proposals | archd `/api/architecture-proposals/<id>/systems/<id>/decision`, `/finalize` | Ready, through the host |
| Names and read state | Agent and native names in main (`conversationTitles.ts`); the person's names and read watermarks in renderer `localStorage` | Move to the host |
| Remembered agent, model, thinking, access | Renderer `localStorage` | Move to the host |
| Terminals | `terminals.ts`, owned by a renderer `webContents` id | Owner abstraction, later |
| App lifetime | Closing the last window quits on every desktop platform. Quit stops desktop-managed agents and closes the host. The opt-in sleep blocker applies while remote access is listening on AC power. | Availability policy (§7.10) |
| archd exposure | Loopback only, token, non-loopback `Host` refused | **Never expose archd** |

### 4.2 What access levels really mean per route

Main refuses an explicit access level a route does not honour (`main.ts`, "A
level the agent does not offer is refused, never widened"). With no level chosen,
routes that offer none run as they always do:

- **Copilot:** Build passes `--yolo`; other turns allow all tools, paths and URLs
  except `write`.
- **Cursor (Grok Build CLI):** `--force`.
- **Devin:** auto-approves.
- **Antigravity print route:** full access only.
- **Claude Code** (Agent SDK, four levels through `canUseTool` and the desk),
  **native Codex** (Ask me and Full access) and **Antigravity ACP** (asks through
  the desk) enforce what they offer.

This is the input to remote authorization (§7.7).

### 4.3 Two transcript shapes

Ambio chat produces message/part snapshots; CLI runs produce `DeliveryEvent`s per
run. WORK.md's `agent-run-event-contract` asks for "durable ordered events...
replay/reconnect gives the same conversation without duplication or a 400-event
visibility cutoff". The roadmap's "Conversation coordination" facade
([AGENT_WORKSPACE_ROADMAP.md](AGENT_WORKSPACE_ROADMAP.md)) and this plan's
`ConversationService` are the same box. That roadmap also warns against starting
by duplicating entire transcripts. §7.4 does not duplicate them: it moves the
conversation's authority into one store and demotes the run files to the runner's
private launch record, so there is still one copy that clients read.

### 4.4 What is already good

- Launch receipts, process identity checks and "never resend inference after a
  crash" in `DeliveryRunner`. Chat returns an ambiguous result rather than risk a
  second submission.
- The desk fails closed: no answer is a no, and a turn's end cancels its questions.
- Pure shared code the phone can import as is: `deliveryReadiness`,
  `chooseDeliveryHost`, `AGENT_ACCESS`, `effortLabel`, `DESTINATION_GUIDE`,
  `interruptions.ts`.

---

## 5. What moves to the phone

The test for each feature: does a person away from the desk need it to keep
agents moving or to judge their work? Tiers are build order.

### 5.1 The slice (Phase A)

- Pair one machine; one allowlisted project.
- Start a Claude Code turn; follow it live; stop it.
- Answer a permission or question **inside the app**, with the host's deadline
  shown.
- See the turn's architecture claim (systems and relationships it touched) with a
  link to its files and diff.
- Reconnect on cellular (through Tailscale) without losing or duplicating events.

### 5.2 Tier 1: the core loop

| Feature | Desktop source | Notes |
|---|---|---|
| Machines and projects | project registry | Several paired machines; online/offline with last seen |
| One inbox across projects | chat list + runs + work-order threads + team sessions | Unread, working, waiting on you, failed, waiting for usage reset |
| Live transcript | conversation projection | Same presentation rules as `AgentTurnCard` (DECISIONS 2026-11-06, 2026-11-10) |
| New conversation, follow-up | `ConversationService.send` | Agent, model, thinking, access, `/plan`, worktree, team; only routes the device is authorized for (§7.7) |
| Steer, queue, stop | runner steer, main queue | Steer only where `canSteer` |
| Approvals and questions | desk and chat approvals | In the app, with the exact request, scope and deadline; host acknowledges receipt by the engine |
| Notifications | attention center | Generic "Ambio needs you" at first; open the request in the app |
| Usage and resume | `agent:usage`, `ResumeScheduler` | "Resumes at 3:40 PM", Continue now, Cancel |
| Sign-in required | `DeliveryEvent.signIn` | "Sign in on your computer" |
| Dictation | The composer's microphone, on-device recognition only | Live, editable text at the cursor; never sent by itself. Languages the phone cannot transcribe itself are refused rather than sent to a server |

### 5.3 Tier 2: judging the work

| Feature | Source | Notes |
|---|---|---|
| A turn's architectural summary | change history + architecture changes | Bound to the turn's checkout and revision; "still settling" while indexing finishes |
| Files and diffs | `history:files/versions` | Only files in the turn's evidence; revalidated at decision time |
| Map proposals | proposal routes | Per-system keep or dismiss, finalize, with expected revision |
| Sheet proposals | sheet routes | List form |
| Accept or ask for revisions | work-order review (DECISIONS 2026-11-12) | Feedback as a new message |
| Git actions | `/api/checkouts/*` | Ambio's own commit, push, sync, finish worktree buttons, behind the `git` grant |
| Attachments | `electron/attachments.ts` | Photos, screenshots, files, share sheet |

### 5.4 Tiers 3 and 4

- **Context:**
  - Map outline (systems tree, live activity, attach a system to a message).
  - Investigations (read the finding, send to the case).
  - Teams dashboard.
  - Device-code sign-in where a client offers it.
- **Ambient iOS:**
  - Lock-screen Approve/Deny, after real-device testing (§8.5).
  - Live Activities.
  - Widgets, App Intents, the share extension.
  - Watch, later.

### 5.5 What stays on the desktop

| Stays | Why |
|---|---|
| Floor and sheet spatial editing | Needs a large screen; the phone gets list-shaped equivalents |
| Code editor | Out of scope |
| Setup, mapping onboarding | Long desktop flows |
| Agent installers, Settings → Agents, Connections | Touch other apps' config; API keys never leave the computer |
| Investigation recording controls | Act on the local process tree |

A map viewer on the phone is a later decision (D9): reuse the React Flow canvas
through an Expo DOM component (fast to build, performance risk at Kohler scale) or
a native renderer reading archd's saved layout (slow to build, smooth).

### 5.6 Product rules applied

- **Bidirectional:** every phone action is an existing human control; agents see
  who answered ("approved from Max's iPhone").
- **Journaled and attributed:** consequential actions are recorded durably with
  their principal (§7.5).
- **No middle dot (U+00B7) separators** in the app's text.

---

## 6. Business model and the open/closed line

### 6.1 Already decided

- 2026-09-29: stars and reputation now, paid **collaboration** later; the local
  app must stand on its own. No usage analytics. PRIVACY.md: code, file names,
  paths and project names never leave the machine.
- 2026-11-19: MPL-2.0 + CLA; the paid collaboration service in a separate private
  repository.
- WORK.md `paid-tier-definition`: sell reviewing and governing agent output across
  a team.

### 6.2 Where the line falls

| Open, MPL, this repository | Private, `collab-service` |
|---|---|
| `ambio-host`: `ConversationService`, store, attention | Accounts, organizations, roles, SSO/SCIM |
| Remote protocol and crypto (`src/shared/remote`) | Approval routing, policy (who may approve what, two-person rules) |
| Gateway, pairing, device grants | Team review queue of architectural changes, comments |
| The mobile app | Drift and architecture checks as required GitHub/GitLab checks |
| Relay core + self-host package | Audit service, retention, export; billing; hosted hosts |
| Hosted relay for personal use (capped free beta) | |

Why open-source the app and relay:

- **Personal remote is commodity.** A paid personal tier competes with apps that
  are free to the people who already pay their vendor. A free, open, end-to-end
  encrypted one is a reason to choose Ambio.
- **An end-to-end claim from open code can be checked.** From closed code it is a
  promise.
- **Portfolio value:** a React Native app, a Noise-based protocol and a Cloudflare
  relay, all public.
- **The CLA keeps relicensing possible.**

### 6.3 What the hosted relay costs

Cloudflare's published Durable Objects pricing (2026-11):

- Incoming WebSocket messages bill as requests at 20:1. Outgoing messages and
  protocol pings are free.
- A hibernation-eligible object bills no duration.
- The paid plan includes 1 million requests a month, then $0.15 per million, with a
  $5/month minimum.
- Received messages are limited to 32 MiB.

At about 6,000 incoming frames a day for a heavy user, the **message** cost is
about $0.0015 per user per month past the included amount.

That is not the whole operating cost. Not counted:

- connection upgrades;
- duration while an object cannot hibernate;
- storage operations;
- reconnect storms;
- abuse.

So: meter a real pilot before promising anything, ship the hosted relay behind an
**account with a one-time free data allowance, then a subscription** (D4: quotas
per account, a global daily spending limit, App Attest and DeviceCheck), and
stream only while a device is subscribed.

### 6.4 App Store rules

**Guideline 4.2.7, Remote Desktop Clients.** Its wording (as read by the review)
applies to remote desktop apps that mirror specific software or services, and
requires:

- a user-owned host;
- a LAN connection;
- rendering on the host;
- limited client APIs.

A native client for Ambio's structured session and review APIs has a plausible
case for falling outside that category, and the vendor apps above are evidence
that Apple accepts relay-based workflows. The strongest evidence is T3 Code's own
listing ("T3 Code - Remote Claude & more"): an open-source app that pairs with
any user-run server over a LAN, Tailscale or a tunnel, approved on the App Store.
But it is not a guarantee, and a native interface or host-started pairing does
not satisfy 4.2.7 by itself.

Therefore:

- Get an **external TestFlight beta review early** (Phase C), as a signal.
- Prepare a **demo project and a reviewer-reachable host** (a small cloud machine
  running Ambio with a scripted agent) for App Review.
- Keep the personal beta free.

**Other guidelines:**

- **2.5.2:** the app never downloads or executes code that changes its features.
- **3.1.x, payments for teams:**
  - 3.1.3(c) allows selling outside In-App Purchase only to organizations.
  - 3.1.3(b) generally requires an In-App Purchase equivalent for multiplatform
    subscriptions.
  - 3.1.3(f) covers only listed service categories.

  Get a storefront-specific answer (part of `cla-legal-review`) before building
  any purchase flow.
- **4.8:** a third-party login for teams needs Sign in with Apple or an
  equivalent. Personal pairing has no login.
- **Export compliance:** the app uses standard encryption beyond HTTPS. Settle
  App Store Connect's encryption answers before distribution.

---

## 7. Architecture

### 7.1 Principles

1. **The desktop is the source of truth; devices are replicas.** Cached views show
   their age when offline.
2. **One domain service, one wire boundary.**
   - The desktop renderer and devices call the same operations over the same
     protocol. There is no IPC path a remote client lacks, so a feature cannot
     work on the desktop and be missing on the phone.
   - Each connection authenticates its principal; every operation declares the
     grant it needs and is checked centrally.
3. **One authority per fact:**
   - archd: work orders, the map, the permission desk.
   - The host store: conversations (events, projections, command receipts). The
     runner's run files become its private launch and recovery record, and Ambio
     chat's OpenCode history stays the engine's; both are ingested, not read by
     clients.
4. **archd stays loopback.** The host process is loopback-only too, apart from the
   gateway listener (§7.8).
5. **Authorize what will actually happen.** Effective capability of the route,
   not the label (§7.7).
6. **Every mutation is a durable command,** idempotent and attributed (§7.3).
7. **Transport-agnostic security.** The same device identity on every transport;
   the relay is content-blind.
8. **Personal and team share one model.** Device grants become roles.

### 7.2 The pieces

The end state after Phase B. In the slice the host core is loaded inside Electron
main and the renderer is not yet migrated.

```mermaid
flowchart LR
  subgraph Computer["Max's computer"]
    subgraph Electron["Ambio desktop (Electron)"]
      EM[Main: windows, tray, notifications, updates, supervises the host]
      R[Renderer]
    end
    subgraph Host["ambio-host (Node, no Electron)"]
      LP[Loopback protocol listener]
      GW[RemoteGateway]
      CS[ConversationService]
      ST[(Host store: events, projections, receipts, outbox)]
      EW[Effect worker]
      AC[AttentionCenter]
      POL[Policy: route capabilities, grants]
      LP -- desktop principal --> CS
      GW -- device principal --> CS
      CS --> ST
      CS --> POL
      ST --> EW
      CS --> AC
    end
    R -- same protocol, token --> LP
    EM -- spawns, restarts, OS services --> Host
    EW --> DR[DeliveryRunner, AgentChat, TeamEngine, ResumeScheduler]
    EW -- loopback HTTP --> A[archd: work orders, map, permission desk]
  end
  GW -- Phase A-B: Tailscale --> P[iPhone app]
  GW -- Phase C: outbound WSS, Noise frames --> RL[Relay]
  RL --> P
  RL -- APNs, encrypted payload --> P
```

**Why a separate process (D12).** It is how T3 Code is built (§3.1), and each
reason holds for Ambio on its own:

- One boundary for every client, instead of IPC for one and a gateway for the
  others.
- A renderer reload or crash leaves the host running. Electron can reattach to
  work after an unexpected supervisor crash. Remote access requires a live
  desktop supervisor.
- The same host runs in a separately deployed container for hosted workspaces
  and teams (§10.5).
- Electron-only capabilities (notifications, tray, `powerSaveBlocker`,
  `safeStorage`, the updater) stay in main and reach the host through a small
  supervisor channel, which keeps the host honest about what it depends on.

The cost is Phase B's process split and a loopback protocol for the renderer.
Ambio already has the pattern: the renderer talks to archd over loopback with a
token (`archdApi()`, `archdWs()`).

### 7.3 `ConversationService` and command records

The service owns coordination for every conversation:

- **Identity:** thread ids for CLI and work-order threads; `chat:<id>` for Ambio chat.
- **Commands:**
  - `create`, `send`, `steer`, `stop`;
  - `queue.add/update/remove`;
  - `rename`, `markRead`, `retry`;
  - `decide` (permission), `answer` (question), `proposal.decide`, `proposal.finalize`;
  - the Git actions.
- **Callers:** `send` absorbs what `SendToAgentDialog` does today.
  `TeamHost.startTurn` and the resume scheduler call it too, so there is one way a
  turn starts.

**The host store** (`~/.ambio/host/host.sqlite`, through `node:sqlite`; not archd,
whose databases belong to projects). Electron 31's Node has no `node:sqlite`, so
loading the host in Electron main waits on the Electron upgrade (WORK.md
`release-electron-upgrade`); Electron 44 and later have it. The design follows T3 Code's orchestrator
(§3.1), which has carried this load in production:

- **Commands are serialized per conversation.** For each command the service
  decides, from current state and **without I/O**, the events it produces and the
  side effects it intends.
- **One transaction commits** the events, the projections they change, the
  **command receipt** and the **outbox effects**. Subscribers are told after
  commit. An acknowledgement means intent committed, not that the agent started.
- **Receipts** are keyed by `(principal, requestId)` with a payload fingerprint (the
  same id with a different payload is refused) and the stored result. A retry
  returns the stored result, so a lost reply never runs a command twice.
- **The effect worker** runs outbox effects after commit: save the work order in
  archd, prepare the checkout, launch the engine, call archd's desk. Each effect
  is idempotent on its own key, and its result comes back as a command, so every
  step of a turn start is a recorded fact rather than an in-memory state.
- **Recovery:**
  - Unfinished effects are resumed after a crash, except those tied to an engine
    process that is gone: they are retired, never replayed.
  - If a submission to an engine may have succeeded, the turn is recorded as
    **unknown**, with the evidence. Inference is never resubmitted
    automatically, the rule `DeliveryRunner` already follows.
- **Edits and decisions** carry an expected revision; the loser gets `conflict`.
- **The queue and preferences:**
  - A queued send is a command whose launch effect waits for its root to go idle.
    **Policy is rechecked when it actually runs.**
  - Preferences (remembered agent, model, thinking, access per project; the
    person's names; read watermarks per principal) become host settings, imported
    once from `localStorage`.

**The host core imports nothing from Electron** (`BrowserWindow`, `Notification`,
`safeStorage`, `powerSaveBlocker`, `app`), enforced by a test. Those reach it
through a supervisor interface that Electron main implements, which is what lets
the host move into its own process in Phase B and run headless later (§10.5).

### 7.4 Projections and cursors

Engines' output is ingested into the host store as events: `DeliveryRunner`'s
`DeliveryEvent`s and `AgentChat`'s parts become conversation events in the same
transaction as their projection (D13). The first version of this plan kept the
run files authoritative and projected over them; T3 Code's design, and the
fold-then-slice and in-place compaction problems below, argue for one
transactional store. Once ingestion covers a route, the runner stops writing
`<key>.events.jsonl` for it and keeps only its `<key>.json` launch receipt, so
there is one copy. Existing run files are imported lazily when an old
conversation is opened. Clients read **projections**:

- **A change cursor, not an array index.** Each committed change to the projection
  (item created, item updated, attention opened or closed, turn ended) gets a
  per-conversation `rev`. A reader asking "after rev N" gets every change since,
  including updates to old items. This fixes the `events(after)` fold-then-slice
  behaviour for every reader.
- **Snapshot plus tail, atomically:**
  - `open(conversation, afterRev?)` returns either the tail since `afterRev`, or a
    checkpointed snapshot at `rev N` with the tail after it.
  - Cursors expire when compaction drops their history. The client then gets
    `reset` and a fresh snapshot.
  - Gaps are detected by `rev`.
- **Live text is not committed per token.** Streaming deltas go to subscribers as
  ephemeral `append` frames, coalesced to about 250 ms. The committed change is the
  settled item. A reconnecting client gets the item's current text, not every
  delta.
- **Retention:** the projection is the conversation; the event log keeps a bounded
  replay window, as T3 Code's does. A cursor older than the window gets `reset`
  and a snapshot. Large tool output is stored by reference and fetched on demand.
- **The promise:** lossless replay of committed changes within the window, and the
  current state of every conversation always.
- **Per-subscriber budgets.** A subscriber that falls behind by more than a fixed
  number of items or bytes is sent `reset` instead of an unbounded buffer.
- **A per-host feed** (conversation summaries, attention) has its own `rev`. Like
  T3 Code's shell snapshot it may be partial (older conversations load on
  demand), so a missing row never means deleted.
- **Stored events stay decodable across upgrades:** event types are versioned and
  readers skip unknown ones while still advancing the cursor.

### 7.5 Decisions, attention and audit

- **One decision command** for desktop and phone. CLI permissions resolve through
  archd's desk; Ambio chat approvals through `AgentChat`. The desk gains:
  - a `decidedBy` principal on `decide`;
  - an exact-request check (the decision names the request's content hash);
  - its result in the broadcast patch.
- **Two outcomes are distinct:**
  - *recorded*: the desk accepted the decision;
  - *delivered*: the engine received it, from the runner's callback.

  The phone shows which. Allow, deny, expiry and cancellation are one authoritative
  transition; the first wins and later ones get `conflict`.
- **Durable remote audit:**
  - a local append-only log (`~/.ambio/remote/audit.jsonl`, rotated, kept 90 days)
    of every consequential remote command and decision: principal, device,
    command, target, result;
  - surfaced in Settings → Devices.

  `agent:action` stays best-effort activity, not audit.
- **`AttentionCenter`** subscribes to:
  - archd's desk patches, which cover the separate Antigravity ACP path too;
  - `AgentChat` approvals and questions;
  - turn end and failure, sign-in required, usage wait and resume, team task done,
    proposal submitted.

  It drives desktop notifications for every client (replacing the renderer's two
  call sites), the badge, gateway events and push. Ranking reuses
  `src/shared/interruptions.ts`.

### 7.6 Waiting for an answer when away

- Push gets attention; it **cannot establish that anyone is there.** APNs
  acceptance guarantees neither display, timing nor order.
- **Decided (D7, 2026-12-06): no deadline anywhere,** on the desktop and the
  phone, whether or not a device is paired. A request waits until it is
  answered, the turn is stopped, or the turn ends. Built: archd's desk sends the
  status at once and a space every 30 seconds until the decision, so no
  client's idle timeout ends the wait; `expiresAt` is set only when an asker
  passes its own `waitMs`. The desktop and the phone show how long it has
  waited.
- **A client with its own bound** (a print-mode CLI's tool-call timeout) keeps
  it; Ambio raises it where the client allows and otherwise shows the deadline.
  Every route that asks today goes through the desk without one.
- **A host restart ends pending requests** as refused, like T3 Code's
  `pendingRequestsSurviveRestart: false`, and the turn is shown as interrupted.
  Nothing is ever approved by waiting.

### 7.7 Authorization by effective capability

A device's (later a member's) grant is checked against what the command will
**actually** let an agent do.

- **Project allowlist.** A device is granted specific projects. No project means no
  access.
- **Qualified routes.** Each (client, transport) pair declares a **capability
  object**, as T3 Code's adapters do: whether access levels are enforced (§4.2)
  and the effective capability of each level (read only, edit files, run
  commands, network, Git via shell), plus `canSteer`, `canInterrupt`,
  `approvalsSurviveRestart` and the approval wait bound. Policy and clients read
  these, never client names.
  - A device may start or continue a turn only on a route whose effective
    capability is within the device's ceiling.
  - Routes that cannot enforce a lower level (Copilot, Grok Build CLI, Devin,
    Antigravity print) count as **full**, and need the full ceiling.
- **Every path is checked:** start, follow-up, steer, queue dispatch (rechecked when
  it runs), resume, retry and team delegation. A device may steer or approve a
  turn only if it could have started that turn.
- **Grants:**

  | Grant | Allows |
  |---|---|
  | `read` | Projects, conversations, transcripts, review evidence, map outline |
  | `converse` | Start, follow up, steer, queue and stop, up to `ceiling` |
  | `approve` | Answer permissions and questions on turns within `ceiling` |
  | `git` | Ambio's own Git actions (commit, push, sync, finish or discard a worktree). This is not a limit on what an agent's shell may run; that is what `ceiling` governs |

  `ceiling` is the effective capability a device may start or approve: `read-only`,
  `edits`, `commands`, `full`.
- **Defaults at pairing:**
  - `read + converse + approve` on the chosen projects;
  - `ceiling: edits`, so a phone can by default start only turns that ask before
    running commands;
  - raising the ceiling is a desktop choice.
- **Every operation declares its grant** in one table, checked before the handler
  runs, with a test that fails when an operation has none (T3 Code's
  `RpcAuthorization.ts`). Authenticating a connection grants nothing by itself.
- **Said plainly, as T3 Code's `SECURITY.md` does:** a device with `converse` and
  a `full` ceiling can do whatever the computer's user can. The ceiling is the real
  boundary, which is why it defaults to `edits`.
- **User presence:**
  - The slice uses an app-level Face ID check.
  - Before the relay ships, consequential commands (approve, start above `edits`,
    `git`) carry a signature from a **user-presence-gated Secure Enclave P-256
    key** over the exact command. The host verifies it, so a stolen session cannot
    approve.

### 7.8 `RemoteGateway`

- **Listeners** exist only while remote access is on.
  - Phases A-B: a WebSocket listener bound to the **Tailscale interface only**
    (100.64.0.0/10, and the tailnet IPv6 range). No plain LAN listener; LAN users
    run Tailscale too.
  - Phase C adds one outbound connection to the relay.
  - The gateway lives in the host core, so it moves with it in Phase B.
- **Routes are hints, the host key is the identity.** A device keeps every route
  to a machine (Tailscale address, relay, later LAN) in priority order, prefers
  direct routes and falls back to the relay, and switches back when a direct route
  returns, as T3 Code does. Whatever the route, it talks only to the host key it
  pinned at pairing, so no route is trusted for identity.
- **Unused devices expire.** A device not seen for 30 days must pair again (T3
  Code's rule for paired sessions).
- **Device authentication:**
  - Phases A-B: Tailscale's WireGuard already encrypts and authenticates the
    machines, but not which app or person is talking. The gateway authenticates
    the device by a challenge signed with its pairing key (Ed25519) and binds the
    connection to that device.
  - Phase C: the same frames run inside a Noise session (§8.2), so the relay sees
    nothing. This adds a layer; nothing from Phase A is thrown away.
- **Flow control:**
  - Frames are segmented below Noise's 65,535-byte message limit.
  - Large payloads (file versions, attachments) are fetched by reference in chunks.
  - **No compression** of sensitive interactive streams (compression plus secrets
    invites length side channels).
  - Mutations are rate-limited per device.
- **Capabilities** are negotiated at hello: protocol version, features, and per-route
  abilities.
- **Revocation:**
  - kills the device's sessions and subscriptions;
  - rejects its queued and unstarted commands;
  - tells the relay;
  - leaves the phone's cache to be wiped on next contact, or by the person.

### 7.9 Review evidence

Review references are **turn-bound**: checkout path, revision at turn start and
end, change-history id, and the architecture-change set. The gateway serves file
reads only for files in that evidence. A decision (accept, proposal keep) carries
the revision it was made against and is refused if the evidence changed.
Architecture claims are marked settling until indexing for the turn finishes.

### 7.10 Availability (`HostLifecycle`)

- **App lifetime:** remote access requires Ambio to be open. Minimizing keeps
  the app open. Closing the last window or choosing Quit stops the desktop host
  and its agents and disconnects paired devices. Reopening restores the saved
  remote access setting and pairings.
- **Keep awake:** *Keep this computer awake* in Settings → Devices is off by
  default. When selected, it prevents idle system sleep on AC power while the
  remote gateway is listening. The display can turn off. Implemented on Windows
  and macOS. The blocker follows this preference during active turns and
  while devices are connected.
- **Updates:** defer automatic restarts while agents run or devices are
  connected. Installing an update on an explicit quit follows normal shutdown.
- **After the process split (Phase B):** a renderer reload keeps the desktop host
  running. Explicit close or quit shuts down the supervised process. If the
  supervisor exits unexpectedly, the host disables its remote gateway until
  a new desktop supervisor attaches. Clients and hosts negotiate capabilities
  at hello to handle different update schedules.
- **Offline:** a sleeping or rebooted computer is offline until the desktop app
  is open and the computer is awake. Interrupted work is shown after restart.
- **The test matrix** for Phase A on Windows: minimized, locked, idle, display
  off, closed, rebooted, and updating.

### 7.11 Transport

| | Tailscale (Phases A-B) | Relay (Phase C) |
|---|---|---|
| Reach | The user's tailnet; Tailscale's DERP fallback already relays encrypted traffic when direct paths fail | Anywhere, no Tailscale needed |
| Setup | Tailscale on computer and phone | None beyond pairing |
| Security | WireGuard + device signature | Noise + device signature; relay content-blind |

WebRTC is not planned: signaling, ICE and a TURN relay for chat-sized traffic
gain nothing over the relay.

**A tunnel per machine, T3 Connect's design, was considered and rejected.** It
needs no protocol work: each host runs `cloudflared` and clients use HTTPS to a
per-machine hostname. But Cloudflare's edge terminates TLS, so every session
would be readable there, and Ambio's privacy page promises that code, file names,
paths and project names never leave the machine. It also costs a managed tunnel
and hostname per machine. The Noise relay costs protocol work once and keeps the
promise. A plain LAN listener, which T3 Code allows over HTTP, waits until Noise
makes any route safe.

### 7.12 The relay (Phase C)

- **Core:** a TypeScript package (`relay/`) with adapters for Cloudflare Workers +
  one Durable Object per host (WebSocket Hibernation), and Node/`ws` (Docker).
- **What it does:**
  - authenticates the host (signed challenge) and the devices the host registered
    (a key list signed by the host);
  - forwards opaque frames;
  - tracks online state and last seen;
  - forwards push requests the host composes (§8.4) to APNs;
  - stores no content, no history and no per-conversation activity rows. T3
    Code's relay keeps activity rows with titles to decide alerts; Ambio's host
    decides alerts itself.
- **Push, and what self-hosting can do.** APNs pushes for Ambio's App Store app can
  only be signed with Ambio's own APNs key. The three self-host modes, documented:
  1. Live sessions only, no push.
  2. Live sessions on a self-hosted relay, plus the Ambio-operated push broker,
     which receives only encrypted payloads.
  3. A self-signed build of the app with the operator's own push credentials.
- **Metadata:**
  - retention and deletion are published separately from the content promise;
  - frame sizes and timing are visible;
  - optional padding later.
- **Abuse:** per-host quotas, proof-of-work registration, per-IP limits, a kill
  switch per host key.

---

## 8. Security and privacy

### 8.1 Threat model

| Threat | Defence |
|---|---|
| Lost or stolen phone | App lock; per-device project allowlist and ceiling; presence-gated signatures for consequential commands; revoke from the desktop |
| Stolen session (malware on the phone, a token) | Consequential commands need a fresh Secure Enclave presence signature over the exact command |
| Relay operator or breach | Noise end-to-end; relay holds no content or history |
| Network attacker | WireGuard (Tailscale) or Noise, both mutually authenticated |
| Lost reply, retry, two devices at once | Command records, payload fingerprints, per-conversation serialization, expected revisions |
| A phone launching more than intended | Effective-capability ceiling; unqualified routes count as full |
| Pairing interception | One-time secret in the QR, consumed once, 5-minute expiry, bound to protocol version and host key; approval on the desktop |
| Prompt injection rendered on the phone | Markdown without HTML or scripts; links shown before opening |
| Push or Live Activity content | Encrypted alert payloads; Live Activity fields minimal and disclosed (§8.5) |
| Weak host key storage | Refuse to enable remote access where `safeStorage` falls back to a weak backend (as ChatGPT credentials already are) |
| Compromised computer | Out of scope: it runs the agents |

Before the relay ships, this table becomes a `SECURITY.md` section in the shape
T3 Code uses: each principal (desktop, device, relay, agent, scheduler, later
member), how it gets in, what it may do, the boundaries a real finding crosses,
and what is intended rather than a vulnerability (for example, a `full` ceiling
is a shell).

### 8.2 Keys and sessions

- **Host:** an Ed25519 key for device and relay authentication, and an X25519 static
  key for Noise, both in `safeStorage`.
- **Device:**
  - an Ed25519 pairing key (Keychain, `ThisDeviceOnly`);
  - an X25519 Noise key (same);
  - a **Secure Enclave P-256 presence key** (biometry-gated) for consequential
    commands;
  - a **separate** notification key readable by the Notification Service Extension.
    It decrypts push payloads only and can authorize nothing.
- **Pairing:**
  - The QR carries the host's keys, a one-time secret and the protocol version.
  - The phone pins the host key from the QR.
  - The first message proves knowledge of the secret, bound to both keys and the
    version.
  - The desktop approves the device and chooses its projects and ceiling.
  - The secret is consumed.
- **Phase C sessions:**
  - `Noise_XXpsk3_25519_ChaChaPoly_BLAKE2b` for pairing over the relay;
    `Noise_IK_25519_ChaChaPoly_BLAKE2b` afterwards.
  - IK's first payload is replayable, so **no command rides in it**. Commands
    flow only after the handshake completes and the host has authorized the device.
  - Rekey on time and message count.
- **Implementation:**
  - Prefer a maintained Noise implementation that runs in Node and React Native.
    Evaluate candidates in a spike: test vectors (cacophony), maintenance, both
    runtimes.
  - Only if none qualifies, a minimal in-repo implementation over libsodium
    (`libsodium-wrappers` / `react-native-libsodium`), with the same vectors.
  - **An independent review before the public relay**, not just before teams.

### 8.3 On the phone

- App lock after inactivity.
- An encrypted cache with iOS Data Protection; clearing a host wipes it.
- Notification previews follow the person's settings.
- Sensitive screens can be hidden in the app switcher.
- **The revocation rule:** a revoked device keeps nothing it can act on. Its cached
  transcripts are wiped when it next contacts the host or relay. Offline caches are
  a documented residual risk.

### 8.4 Push

- **Push needs the relay.** As in T3 Code, Tailscale alone delivers nothing to a
  backgrounded app, so Phase A has no push.
- **The host decides what alerts.** It has the state, so the relay does not need
  it. Rules taken from T3 Code's `agentActivityAlerts.ts`:
  - alert on transitions into *needs approval*, *needs an answer*, *finished* and
    *failed*;
  - a missing previous state is a replay, not a transition, so reconnects never
    buzz the phone;
  - *finished* and *failed* alert only while fresh (2 minutes);
  - several at once become one alert ("3 agents need you");
  - per-device preferences for each kind;
  - muted while the app is in the foreground on that phone.
- **Text that only the phone can read (Phase C, not later).** The host sends the
  relay an alert kind, a collapse id and an encrypted payload with
  `mutable-content`. The Notification Service Extension decrypts the conversation
  title, project and state with the notification key. If it cannot (no key yet,
  first unlock after a reboot), the generic text stands: "Ambio needs you", "A
  turn finished". This is what makes Ambio's notifications as useful as T3 Code's
  without giving its relay or Apple the titles. Real-device testing of key access
  from the extension (locked, after reboot, after updates) is part of Phase C's
  "Done when"; the extension's time budget is for modifying the notification,
  nothing more.
- **Lock-screen Approve/Deny later:**
  - `authenticationRequired` means the device unlocks;
  - the action still needs the exact request, its current deadline, a presence
    signature and the host's acknowledgement;
  - built only after the in-app flow works on real devices.
- **Token rotation, offline, terminated and post-reboot states** are in the device
  test matrix.

### 8.5 Live Activities

- ActivityKit content goes from whoever sends the push, through APNs, to the
  system, with no extension in between.
- So **any field in a Live Activity is visible to the relay that sends it and to
  Apple.** Policy:
  - Fields are agent client and state only.
  - Elapsed time uses the system-rendered timer, not pushed seconds.
  - Updates on state transitions only, with `stale-date` and a final update.
  - Project or conversation names are opt-in, with that disclosure in the setting.
- Live Activities are off the first daily-use path (Phase E).

### 8.6 PRIVACY.md and DECISIONS

Remote access is opt-in and off by default. Draft wording, specific to the
phone-to-computer connection:

> **Remote access (optional, off by default).** When you pair a phone, Ambio on
> your computer talks to it over your Tailscale network or through Ambio's relay.
> Sessions are end-to-end encrypted with keys created on your devices: the relay
> cannot read your code, file names, paths, project names or conversations, and
> stores no content or history. It does see which of your devices talk to which
> computer, when, and how much, and what kind of notification it is forwarding
> (for example "needs approval"), kept for [N] days to prevent abuse. It keeps
> one number beyond that: how many computers connected each day, which Ambio
> publish. Ambio's hosted relay needs an account, made with Sign in with Apple:
> the relay knows that account's id and how much it has used, for the free
> trial, limits and billing, and not your name or email unless you choose to
> share it with Apple's sign-in. Tailscale and a relay you host yourself need no
> account. The text of a
> notification is encrypted so that only your phone can read it. Live
> Activities are different: anything they show passes through the relay and
> Apple in a form they can read, so by default they show only which agent is
> working and its state. You can host the relay yourself. Your coding agents
> still send content to their own model providers, as described above.

The app keeps the desktop's rule of **no usage analytics**; crash reports are
opt-in and off by default (§10.4.1). The relay itself still needs a DECISIONS row
(D2).

---

## 9. The mobile app

### 9.1 Stack (D3)

| Concern | Choice | Notes |
|---|---|---|
| Framework | Expo SDK 58, React Native, TypeScript | EAS builds iOS on Expo's macOS servers, so Windows is enough. Shares TypeScript contracts |
| Navigation | expo-router | Deep links for notifications |
| State | zustand | Same as the desktop |
| Cache | SQLite with SQLCipher, per host | |
| Keys | Keychain (`ThisDeviceOnly`) via a module that also creates a Secure Enclave presence key and signs (expo-secure-store alone does not) | Validate on device in Phase A |
| Crypto | The chosen Noise implementation; libsodium where needed | Phase C |
| QR, biometrics | expo-camera, expo-local-authentication | |
| Push | expo-notifications; a Notification Service Extension target later | |
| Live Activities, widgets | `expo-widgets` (documents iOS Live Activities; needs a development build; its runtime cannot use app state or async work). T3 Code ships its Live Activities and widgets on it | Phase E |
| WebSocket | React Native's built-in first; T3 Code wrote its own native module, so test suspend, resume and network switches on the device in Phase A before relying on it | |
| Builds | Development, preview and production variants installable side by side, as T3 Code does; iOS 18 minimum (T3 Code's) unless a needed API demands more | |
| Markdown, diffs | A renderer sharing rules with `AgentMessageContent`; a virtualized diff list | |

**Phase A starts by signing and installing a minimal development build on Max's
iPhone through EAS**, before any feature work, to surface Apple-account and
entitlement problems early.

### 9.2 Where it lives

`mobile/` in this repository (D5):

- It imports `src/shared/**` through Metro `watchFolders` and TS paths.
- A test enforces that shared modules the app imports have no `node:`, DOM or
  Electron imports.
- `src/shared/remote/` holds protocol types, validators and the projection reducer.
  The desktop and the phone fold the same changes with the same code.
- `src/shared/remote/client/` is the **client runtime**, modelled on T3 Code's
  `packages/client-runtime`: the phone uses it from Phase A and the desktop
  renderer from Phase B, so reconnect behaviour cannot diverge. Its rules:
  - one owner of retries per host, jittered capped backoff, reset only after the
    connection stays up;
  - on foreground or a network change, probe the existing connection; on iOS
    resume, race a replacement against the probe, because a socket that died
    while suspended gives no close event;
  - transport health and data freshness are separate states; a cached projection
    is readable offline but never shown as live;
  - commit a cached state and its cursor together, only after an update applies;
  - reconnection never replays a mutation; idempotency belongs to each operation
    (§7.3).

### 9.3 Screens

1. Pair.
2. Sessions (machine status, all-project or single-project inbox, *Needs you*,
   and new conversations in the selected project).
3. Conversation (transcript, composer, attention cards with deadlines).
4. Turn review (architecture claim first, then files and diffs).
5. Proposals.
6. Machine (projects, agents and routes the device may use, usage, resume queue, revoke).
7. Settings.

iPad three-column layout in Phase E.

#### Proposed scope for a full iPhone app

The everyday loop is **choose a project → start or continue work → respond when
needed → review what changed**. Keep the project visible before a person sends
a message. The composer needs photo and file attachments with a draft preview,
and a microphone that transcribes on-device where supported. Make the transcript
editable before sending and keep audio local. The keyboard remains available
where on-device recognition is unavailable.

The reference apps establish the baseline. Codex lets the phone switch hosts
and chats, steer work, change models, and review evidence including diffs, tests,
and screenshots. Claude Code's Remote Control carries local context and accepts
photos and files, and its notifications open the ongoing work. T3 Code combines
paired environments and threads with file picking, share-sheet import and
editable on-device dictation. See [Codex Remote connections](https://learn.chatgpt.com/docs/remote-connections),
[Codex mobile](https://openai.com/index/work-with-codex-from-anywhere/),
[Claude Code Remote Control](https://code.claude.com/docs/en/remote-control),
[T3 Code remote access](https://t3.codes/docs/remote-access),
[T3 Code attachments](https://t3.codes/docs/composer) and
[T3 Code voice input](https://t3.codes/docs/voice-input).

| Surface | Proposed iPhone scope | Desktop scope |
|---|---|---|
| Review Changes | First architecture feature after the current turn review. Show project-level architectural claims by agent and turn, with source evidence and the relevant approve, request-revision or undo action when permitted. | Bulk review and spatial comparison on the Floor. |
| Architecture | A searchable project outline with systems, key dependencies and recent changes. Open linked files and attach a system to a conversation. | Spatial Floor and sheet authoring, layout, and large dependency explorations. |
| Infrastructure | Service details in a project, system or change where the service is relevant. Show what uses it and what changed. | The infrastructure canvas, topology editing and configuration. |
| Investigations | Open a finding from its conversation or project. Show the current hypothesis, result and supporting evidence. Reply with a question or ask the agent to follow up. | Case authoring, instrumentation setup and full trace analysis. |

Start with Review Changes and the outline. Try infrastructure and investigation
details when a project already gives the person a reason to open them. Make a
separate tab earn its place through repeated use on a real project.

### 9.4 Testing

- **Shared:** validators, the projection reducer (same input, same transcript in
  Node and React Native), and later Noise vectors. Run in `npm run test:renderer`.
- **Desktop:** a Node device client drives the real gateway, on all three operating
  systems in CI, against **deterministic fixture engines**. It covers:
  - pairing, send, follow, steer, decide, stop;
  - reconnect mid-turn;
  - a duplicate request id;
  - two devices racing;
  - revocation;
  - ceiling refusals;
  - a crash between command steps.

  Installed, authenticated vendor runs are a separate opt-in gate, as the live
  smoke tests are today.
- **Chaos:** a proxy that drops, delays and reorders frames; the folded transcript
  must equal the desktop's.
- **Real devices:** a checklist per phase (locked, background, terminated, after
  reboot, network switch, push token rotation).
- **App:** Jest for logic; Maestro flows on EAS cloud simulators; TestFlight per
  release candidate.
- **Security:** `/security-review` per phase; independent review before the
  public relay.

---

## 10. Teams: how remote sessions become the paid product

Private repository. `collab-service` stays ⏸ until there is recurring personal
use and a tested offer. This section keeps Phases A-F from painting teams into a
corner.

### 10.1 What carries over

- **Principals:** a member is another principal.
- **Command records and the audit log:** org-scale versions of the same records.
- **Effective-capability policy:** org policy adds rules to the same checks.
- **The attention center** routes to people.
- **The relay** gains org rooms.

### 10.2 What teams add

- Accounts (OIDC, Sign in with Apple), SSO/SCIM later.
- Organizations, members, machines that join only by their owner's action on the
  machine.
- **Identity work beyond device grants:**
  - membership expiry;
  - delegated scope;
  - separation of duties (the requester cannot be the approver for policy-gated
    changes);
  - explicit artifact sharing.
- **Group key management.** Adding or removing a member changes future key access.
  Copies already downloaded fall under a separate retention policy. Start with
  sender keys; MLS (RFC 9420) if groups get large.

### 10.3 What teams would pay for (to be tested, not assumed)

The strongest proposition: **a reviewer deciding whether an agent's architectural
change is acceptable,** with the affected systems, the intended change (sheet or
proposal), the actual diff and verification evidence in one view, inside the pull
request workflow they already use:

- **Architecture and drift checks as required GitHub/GitLab checks.** Claude Ship
  already offers path-based approval policies as required checks; Ambio's offer
  must be the architecture layer, not another approval counter.
- **Routed exceptions:** "this turn changes the Payments boundary; Priya must
  approve", answerable from the phone.
- **A team review queue** of agents' architectural claims, with comments and
  accept or revise.
- **Exportable evidence** for audits.
- **Later:** shared visibility of sessions on machines owners choose to share,
  handoff, hosted hosts.

**What teams will not pay for,** because T3 Code gives it away: mode ceilings set
by an administrator (its managed policy), read links to a conversation (guest
links), and agents working across machines (linked environments). Ambio's
versions of these can be free too; the paid line is architecture governance.

The seat prices in `paid-tier-definition` are market references, not a price.
**Test the offer with a few teams before building billing.**

### 10.4 The privacy decision teams force (D8)

Live sessions can stay end-to-end. Server-side features (org search, dashboards,
CI drift checks, content audit) cannot read end-to-end content. Recommendation:
**hybrid.** Live sessions end-to-end; artifacts an org explicitly shares (review
records, comments, maps, audit) stored server-side, encrypted at rest under the
org's control, in a separate teams privacy policy.

### 10.4.1 Measuring the business (decided by Max, 2026-12-05)

**The principle:** count what the service must keep anyway, at the coarsest level
that answers the business question, and say exactly what it is. A metric that
would be embarrassing to list is not collected.

**Where numbers come from.** Only two sources, both on the server:

1. **Billing records:** paying organizations, seats, revenue, churn and trial
   conversion, from the payment provider's records.
2. **The service's own database:** counts of what it stores anyway
   (organizations, connected machines, reviews, routed approvals), read with
   queries.

**Never:**

- analytics SDKs or events sent from any Ambio app (desktop, phone, web),
  paying customers included;
- histories of what a person did (sessions, actions, screens), session replay or
  behaviour models;
- advertising pixels, or selling or sharing data;
- anything derived from code, prompts, file contents, file names or project
  names.

**Per person: one "last active" date per member,** overwritten each time and
visible to the organization's admins. It serves seat billing (no one should pay
for seats nobody uses) and shows when a team is drifting away. There is no
second field per person; adding one would reopen this decision.

**Per organization: milestone dates,** such as first machine connected and first
review finished, stored on the organization's record. They answer "did the trial
deliver value?" without an event stream.

**Disclosure.** The teams privacy policy lists every metric by name: what is
counted, at what level (organization or member), how long it is kept and why;
the outside companies involved (payment processor, hosting); and the
organization's rights to export and delete its data. It is published before the
service takes its first customer.

**The free product reports nothing.** The desktop app, the phone app and the
optional relay send no analytics. The 2026-09-29 telemetry decision stands as it
is: update checks, crash reports opt-in and off by default, no usage analytics.
Paying never changes what the free app sends; team features are a separate
connection an organization turns on.

**The free relay keeps one number:** the count of distinct computers that
connected each day. The identifiers behind it are discarded at the end of the
day, and connection records are kept only for the short abuse-prevention window.
Nothing is linked to an account, because the free relay has none. The daily count
is published openly. With GitHub stars and release downloads, it is the free
product's whole growth signal.

**The marketing website has no analytics at launch.** GitHub's referrer, traffic
and download numbers show whether it works. If page-level numbers are ever
needed, the tool must be cookieless, store no visitor identifiers and need no
consent banner, and the site footer says so. Never Google Analytics or
advertising pixels. Someone inspecting the site's network requests should find
what they find in the app: nothing that tracks them.

### 10.5 Hosted hosts

After Phase B the host is already its own process (§7.2), so a headless Ambio host
(archd + `ambio-host`, no window) can run in a container: for "my laptop is
asleep", team runners and CI. T3 Code's `t3 up` on any server is the precedent,
and it is central to how its users work remotely. Nothing beyond the process
split is built for it now.

---

## 11. Roadmap

Each phase ends with something usable and a "Done when". Estimates are for Max
working with agents and will be revised after Phase A. Items that edit
`electron/main.ts` or the agent panel go one at a time; `src/shared/remote/`,
`relay/` and `mobile/` can run in parallel sessions.

### Phase 0: decisions and accounts (days)

- Decide D1-D7, D11-D13 (§12). Record DECISIONS rows.
- 👤 Apple Developer Program (`apple-developer`), an Expo account, Tailscale on the
  computer and phone.
- Use **T3 Code's iOS app** against the same Windows machine and a real project
  for a few days, over Tailscale, as the baseline for the generic remote loop
  (Happier for an hour if time allows). Note what it does better and worse, and
  what Max misses that only Ambio could show; feed the notes into Phase A.

### Phase A: the vertical slice (2-3 weeks; dogfood)

Scope:

- Windows.
- One allowlisted project.
- Claude Code only. It enforces four access levels and sends questions through the
  desk, so the slice exercises approvals and questions.
- Tailscale only.
- No relay, no push, no Live Activities.

1. `remote-slice-service`: the host core (`host/`, no Electron imports, enforced
   by a test), loaded by Electron main for now, with the host store (events,
   projections, receipts, outbox in one transaction), for `send` (new and
   follow-up), `stop` and `decide`/`answer` on Claude Code, with `rev` cursors.
   - The desktop renderer is not migrated yet. Claude Code runs started from the
     phone are ingested into the store; the desktop keeps reading run files, which
     the runner still writes for every route until Phase B.
   - Claude Code approvals wait until answered while an approving device is
     paired (§7.6).
   - The desk gains `decidedBy`.
   - Durable remote audit.
2. `remote-slice-gateway`: the Tailscale-bound listener, QR pairing in Settings →
   Devices, device signature authentication, project allowlist and ceiling,
   revoke, a Node device client and its CI journey with a fixture engine.
3. `remote-slice-app`:
   - a signed EAS development build on Max's iPhone first;
   - then pair, start, follow, stop;
   - answer an approval or question in the app, with the deadline shown;
   - the turn's architecture claim with its evidence;
   - reconnect.
4. `remote-slice-availability`: remote access while Ambio is open, opt-in keep
   awake on AC power, shutdown on close, update behaviour, and the Windows
   test matrix (§7.10).

**Done when:** for a week, Max uses the phone on cellular through Tailscale to
start and follow real Claude Code work on one project. He answers its approvals in
the app and reads each turn's architecture claim. The CI journey proves no
duplicate sends, no lost events, ceiling refusals and revocation. Then
re-estimate everything after this phase.

### Phase B: one host for every client and the desktop (3-4 weeks)

5. `conversation-service` (absorbs `agent-run-event-contract`):
   - every client and Ambio chat ingested into the store and on the service;
     run files reduced to launch receipts;
   - teams and resumes call it;
   - capability objects for every route (§4.2, §7.7).
6. `agent-preferences-in-host` and `message-queue-in-host`: preferences as host
   settings and the queue as commands; policy rechecked at dispatch.
7. `host-process`: the host core moves into `ambio-host`, a Node process that
   Electron main spawns, restarts with backoff and serves Electron-only
   capabilities to (§7.2); a loopback protocol listener with a token.
8. `renderer-on-host-protocol`: the desktop panel uses the shared client runtime
   over the loopback protocol, exactly as the phone does; no renderer code
   composes turns, and the `agent:*` IPC handlers are deleted.
9. `attention-center`: attention in the host, desktop notifications through main,
   the badge.

**Done when:**

- The desktop runs entirely on the host with the existing journeys passing.
- Running turns survive a renderer crash. The desktop reattaches after an
  unexpected Electron crash, with remote access paused in the interim.
  Explicit close or quit disconnects devices and stops the desktop host.
- A queued message dispatches with the panel closed.
- A background CLI run that finishes or asks permission notifies.
- The phone can use every qualified route its ceiling allows.

### Phase C: relay, end-to-end sessions, push (2-3 weeks)

10. `remote-noise`: the Noise spike and implementation, test vectors, and the
    independent review booked.
11. `remote-relay`: the relay core, Cloudflare and Node adapters, Sign in with
    Apple accounts joined by pairing, quotas per account, the free allowance and
    in-app subscription, a global spending limit, a metered pilot, published metadata retention, self-host modes; devices keep several
    routes per machine and fall back to the relay (§7.8).
12. `remote-push`: alerts decided by the host with T3 Code's transition rules,
    text encrypted for the Notification Service Extension with a generic fallback
    (§8.4); presence signatures
    for consequential commands.
13. An external TestFlight beta review.

**Done when:**

- Without Tailscale, on cellular, the app reaches the computer through the relay.
- A finished or waiting turn produces a notification, showing its conversation
  title on Max's locked phone, that opens the request.
- Inspecting the relay's storage and logs shows no content and no titles.
- The metered pilot gives a real cost per active user.

### Phase D: judging the work (2 weeks)

14. `mobile-review`: Tier 2 (§5.3) with turn-bound evidence and revision checks.

**Done when:** a proposal is approved and a worktree run reviewed and finished
entirely from the phone.

### Phase E: ambient iOS, iPad, Android (2-3 weeks)

15. `mobile-ambient`: lock-screen Approve/Deny (§8.4), Live Activities (§8.5),
    widgets, App Intents, the share extension.
16. `mobile-ipad-android`.

### Phase F: public release (1 week plus review)

17. `mobile-app-store-launch`: privacy labels, export compliance, the demo host for
    App Review, 4.2.7 notes, the support page, PRIVACY.md live.

### Later: teams (private repository)

Test the offer (§10.3) first. Then accounts, orgs and shared machines, policy and
routed approvals, review queue and PR checks, audit, billing, hosted hosts.

---

## 12. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| D1 | Transport | Tailscale first (Phases A-B); add the end-to-end relay in Phase C |
| D2 | Ambio's first hosted service, and the privacy wording | **Decided 2026-12-06:** opt-in, off by default, content-blind relay, wording in §8.6, metadata kept 7 days, no analytics |
| D3 | App stack | Expo + React Native + TypeScript with small native targets |
| D4 | Hosted relay access | **Decided 2026-12-06:** an account (Sign in with Apple on the phone, the computer joins by pairing) for the hosted relay; a one-time free data allowance, then an in-app subscription; quotas per account and a global spending limit; Tailscale and self-hosted relays need no account |
| D5 | Where the app lives, and its licence | `mobile/` here, MPL |
| D6 | Phone permissions | Project allowlist; `read + converse + approve`; ceiling `edits` by default, raised only on the desktop; unqualified routes count as full; presence signatures for consequential commands |
| D7 | Waiting when away | **Decided 2026-12-06:** no time limit anywhere, desktop included; waits until answered, stopped or the turn ends; print-mode clients' own timeouts raised where configurable, else shown; a host restart refuses pending requests |
| D8 | Teams encryption | Hybrid (§10.4), when teams starts |
| D9 | Map viewer on the phone | Not before Phase E; measure the two options on Kohler |
| D10 | Live Activity content | Agent and state only; names opt-in with disclosure |
| D11 | The slice's engine | Claude Code (four enforced levels, questions through the desk). Native Codex is the alternative (Ask me and Full access only) |
| D12 | Where conversations are hosted | A host core with no Electron imports from the slice on, moved in Phase B into `ambio-host`, a Node process Electron main supervises; the renderer and phones use one protocol, no IPC side door (T3 Code's shape). Alternative: keep it inside Electron main for good, which is less work but keeps two entry points and ties agents to the window process |
| D13 | Who owns the transcript | The host store (events, projections, receipts, outbox in one SQLite transaction), with run files reduced to launch receipts. Alternative: the first version's projection over run files, which keeps two places that describe a conversation |

---

## 13. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| A phone starts or approves more than its holder should | Medium | High | Effective-capability ceilings, qualified routes, policy rechecked at dispatch, presence signatures |
| Duplicate or lost commands on flaky networks | High | High | Command records, fingerprints, serialization, unknown-outcome reporting |
| Engines time out long approval waits | Low (protocol routes, given T3 Code's production use); Medium (print-mode) | Medium | Open-ended waits only on protocol routes; print-mode deadlines shown |
| T3 Code makes Ambio's phone app look like a lesser copy | High | High | Do not compete on breadth; lead with the architecture claim, review against work orders, and notifications whose text only the phone can read; use T3 Code as the Phase 0 baseline |
| The host process split (Phase B) destabilizes the desktop | Medium | High | The host core has no Electron imports from day one, so the split is wiring; move it with the journeys green; supervisor restarts with backoff |
| App Review classifies the app under 4.2.7 | Low (T3 Code's app is approved) | High | Early external TestFlight review, native structured API, demo host, review notes |
| Phase B cutover breaks desktop journeys | Medium | High | Slice first proves the service; migrate one responsibility at a time with the journeys green |
| Native pieces (Secure Enclave signing, notification extension) awkward without a Mac | Medium | Medium | Signed build in week one; small native modules; borrow a Mac or a cloud Mac for a hard day |
| Crypto mistakes | Low | Very high | Maintained Noise implementation, vectors, independent review before the public relay |
| Relay cost or abuse | Medium | Medium | Capped beta, quotas, metered pilot, kill switch |
| Host asleep or updating when needed | High | Medium | *Stay available while plugged in*, deferred updates, honest offline state |
| Commodity perception | High | Medium | Lead with architecture-level review |
| Live Activity content visible to relay and Apple | Certain | Low-Medium | Minimal fields, opt-in names, disclosure |

---

## 14. Appendix: draft contracts

Drafts to start from, not final APIs.

### 14.1 Frames

```ts
// src/shared/remote/protocol.ts
export const PROTOCOL_VERSION = 1

export type ClientFrame =
  | { t: 'hello'; v: number; app: string; capabilities: string[] }
  | { t: 'req'; id: string; op: Op; args: unknown; presence?: PresenceProof }   // id is the idempotency key
  | { t: 'sub'; stream: StreamRef; afterRev?: number }
  | { t: 'unsub'; stream: StreamRef }

export type HostFrame =
  | { t: 'welcome'; v: number; host: HostInfo; grants: DeviceGrants; capabilities: string[] }
  | { t: 'res'; id: string; ok: true; result: unknown }
  | { t: 'res'; id: string; ok: false; error: { code: ErrorCode; message: string } }
  | { t: 'snapshot'; stream: StreamRef; rev: number; state: unknown }
  | { t: 'change'; stream: StreamRef; rev: number; change: unknown }
  | { t: 'append'; stream: StreamRef; itemId: string; text: string }       // ephemeral live text, never committed
  | { t: 'reset'; stream: StreamRef; reason: 'cursor-expired' | 'gap' }

export type StreamRef = { kind: 'feed' } | { kind: 'conversation'; workspaceId: string; conversationId: string }

/** A Secure Enclave signature over the canonical request, for consequential commands. */
export interface PresenceProof { keyId: string; signedAt: number; signature: string }

export type ErrorCode = 'forbidden' | 'ceiling' | 'not-found' | 'conflict' | 'unavailable' | 'invalid' | 'version' | 'rate-limited' | 'presence-required'
// Frames are segmented below 65,535 bytes after encryption; large payloads are fetched by reference.
```

### 14.2 Conversation changes

```ts
// src/shared/remote/changes.ts (the shape agent-run-event-contract settles)
export type TurnItem = {
  id: string
  kind: 'text' | 'thinking' | 'tool' | 'error' | 'sent'
  text: string
  tool?: { name: string; target?: string; input?: string; output?: string; diff?: string; exitCode?: number | null; status?: string }
  fileTargets?: AgentFileTarget[]
  failure?: AgentFailure
}

export type ConversationChange =
  | { kind: 'turn.started'; turnId: string; at: number; by: Principal; commandId: string
      request: { text: string; plan: boolean; attachments: AttachmentRef[] }
      route: { client: string; transport?: string }; model?: string; thinking?: string; access?: AgentAccess
      effective: EffectiveCapability; where?: 'here' | 'worktree' }
  | { kind: 'item.settled'; turnId: string; item: TurnItem }           // created or updated; replaces by id
  | { kind: 'attention.opened'; attention: Attention }
  | { kind: 'attention.closed'; id: string; outcome: 'allowed' | 'denied' | 'answered' | 'expired' | 'cancelled'
      by?: Principal; delivered: boolean }
  | { kind: 'turn.ended'; turnId: string; at: number; outcome: DeliveryRun['state'] | 'unknown'
      answer?: string; failure?: AgentFailure; usage?: DeliveryUsage; evidence?: ReviewRef }
  | { kind: 'conversation.updated'; patch: Partial<ConversationSummary> }

export type EffectiveCapability = 'read-only' | 'edits' | 'commands' | 'full'

export interface Attention {
  id: string
  kind: 'permission' | 'question' | 'finished' | 'failed' | 'usage-wait' | 'sign-in' | 'proposal' | 'team-task'
  workspaceId: string; conversationId?: string
  title: string; detail?: string; requestHash?: string
  questions?: AgentQuestion[]
  askedAt: number; deadline?: number
}

export interface ReviewRef { checkout: string; fromRevision: string; toRevision: string; historyId: string; architectureChangeIds: string[]; settling: boolean }
```

### 14.3 Command receipt and outbox

```ts
// host/store: written in the same transaction as the events the command produced
export interface CommandReceipt {
  principal: Principal; requestId: string; fingerprint: string
  op: Op; workspaceId: string; conversationId?: string
  outcome: 'accepted' | 'rejected' | 'conflict'        // intent committed, not side effects finished
  result?: unknown; error?: { code: ErrorCode; message: string }
  createdAt: number
}

export interface OutboxEffect {
  id: string; lane: string                            // e.g. the conversation; effects on a lane run in order
  kind: 'save-work-order' | 'prepare-checkout' | 'launch' | 'steer' | 'stop' | 'open-desk-request' | 'decide' | 'push'
  input: unknown; idempotencyKey: string
  state: 'pending' | 'running' | 'done' | 'failed' | 'retired'   // retired: tied to an engine process that is gone
  attempts: number; createdAt: number; updatedAt: number
}
// The effect worker reports each result as a command (for example `launch.started`, `launch.unknown`),
// so every step of a turn start is an event, and recovery reads state, not memory.
```

### 14.4 Device record, QR and principal

```ts
export interface DeviceRecord {
  id: string                       // hash of the Ed25519 pairing key
  name: string
  keys: { pairing: string; noise?: string; presence?: string }   // public keys
  projects: string[]               // workspace ids this device may use
  grants: { read: true; converse: boolean; approve: boolean; git: boolean; ceiling: EffectiveCapability }
  pairedAt: number; lastSeenAt?: number; revokedAt?: number
}

// QR payload, never logged; secret consumed on first use. The secret rides in the
// fragment, as in T3 Code's hosted pairing links, so it never reaches a server if the link is opened on the web:
// ambio://pair?v=1&h=<hostId>&ik=<host Ed25519 pub>&nk=<host X25519 pub>&e=<expiry>&n=<host name>[&r=<relay url>]#s=<32-byte one-time secret>

export type Principal =
  | { kind: 'desktop' }
  | { kind: 'device'; deviceId: string; name: string }
  | { kind: 'member'; userId: string; deviceId: string; name: string }   // teams
  | { kind: 'agent'; client: string }                                     // e.g. a team lead
  | { kind: 'scheduler' }                                                 // usage-reset resume
```

### 14.5 New modules

| Path | What |
|---|---|
| `host/conversations/conversationService.ts` | Commands, deciding events without I/O, queue |
| `host/store/` | SQLite store: events, projections, receipts, outbox, replay window, migrations |
| `host/effects/` | Effect worker and one effect per kind (work order, checkout, launch, desk, push) |
| `host/conversations/ingest.ts` | Engine output to events (`DeliveryRunner`, `AgentChat`) |
| `host/policy/` | Route capability objects, grants, the per-operation authorization table |
| `host/attention.ts` | Attention center and push decisions |
| `host/remote/gateway.ts`, `pairing.ts`, `devices.ts`, `audit.ts`, `relayLink.ts` | Gateway |
| `host/protocol/loopback.ts` | The desktop's listener (Phase B) |
| `host/main.ts` | The `ambio-host` entry (Phase B); in Phase A, main imports the core directly |
| `host/supervisor.ts` | The interface Electron-only capabilities come through |
| `electron/hostSupervisor.ts` | Spawns and restarts `ambio-host`; implements notifications, keep-awake, `safeStorage` (Phase B) |
| `electron/hostLifecycle.ts` | Tray, keep awake, update deferral |
| `DeliveryRunner`, `AgentChat`, engines | Move from `electron/` to `host/engines/` in Phase B; they already import nothing from Electron |
| `archd-go/internal/api/agent_permission.go` | `decidedBy`, request hash, configurable maximum wait |
| `src/shared/remote/*` | Protocol, changes, reducer, validators, later Noise |
| `src/shared/remote/client/*` | The client runtime the phone and (Phase B) the renderer share (§9.2) |
| `src/renderer/screens/Devices.tsx` | Settings → Devices |
| `relay/` | Relay core and adapters |
| `mobile/` | The Expo app |

---

## 15. Sources

Read on 2026-12-04. The Apple guideline wording is as reported by the review
(it read the live page); the plan's author could not fetch it verbatim. Check it
before App Review.

- Claude Code Remote Control: [code.claude.com/docs/en/remote-control](https://code.claude.com/docs/en/remote-control)
- Codex: [learn.chatgpt.com/docs/remote-connections](https://learn.chatgpt.com/docs/remote-connections),
  [remote-control protocol.rs](https://github.com/openai/codex/blob/main/codex-rs/app-server-transport/src/transport/remote_control/protocol.rs),
  [websocket.rs](https://github.com/openai/codex/blob/main/codex-rs/app-server-transport/src/transport/remote_control/websocket.rs)
- Grok Build (formerly Cursor): [rename announcement](https://forum.cursor.com/t/cursor-is-now-grok-build/179623/1),
  [iOS docs](https://docs.grok.com/build/agents-window/cloud-agent/mobile)
- Claude Ship: [code.claude.com/docs/en/claude-ship](https://code.claude.com/docs/en/claude-ship)
- T3 Code, source read at commit 276d1ee5: [github.com/pingdotgg/t3code](https://github.com/pingdotgg/t3code)
  (`docs/internals/01_architecture.md`, `04_environment-auth.md`, `05_remote.md`,
  `06_t3-connect.md`, `09_connection-runtime.md`; `SECURITY.md`;
  `docs/user/remote-access.md`, `mobile-notifications.md`, `background-service.md`,
  `permission-modes.md`, `faq.md`; `apps/desktop/src/backend/DesktopBackendManager.ts`;
  `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts`, `LiveStreamBudget.ts`;
  `infra/relay/src/agentActivity/agentActivityAlerts.ts`, `agentActivityPayloads.ts`;
  `apps/mobile/package.json`, `apps/mobile/src/features/cloud/dpop.ts`),
  [App Store listing](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824)
- Happy: [github.com/slopus/happy](https://github.com/slopus/happy)
- Happier: [github.com/happier-dev/happier](https://github.com/happier-dev/happier),
  [encryption](https://docs.happier.dev/security/encryption)
- Apple: [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/),
  [ActivityKit push](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications),
  [APNs requests](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)
- Cloudflare: [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/),
  [limits](https://developers.cloudflare.com/durable-objects/platform/limits/),
  [WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- Expo: [expo-widgets](https://docs.expo.dev/versions/latest/sdk/widgets/),
  [EAS Build](https://docs.expo.dev/build/introduction/), [SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/)
- Tailscale: [DERP servers](https://tailscale.com/docs/reference/derp-servers)
- Noise: [noiseprotocol.org](https://noiseprotocol.org/noise.html)
- Electron: [safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)

---

## 16. Review log

On 2026-12-04, GPT-6.2-Sol (Codex CLI, read-only, web search on) reviewed the
first version of this plan and the research notes behind it. It returned 14
findings. Each code claim was checked in the code; the load-bearing web claims
were re-fetched. The plan's author did not accept a finding because the reviewer
made it.

**Accepted as found:**

- **Grants did not bound what agents can do** (critical). Verified: Copilot
  `--yolo`, Cursor `--force`, Antigravity print full-only. Now §4.2 and §7.7:
  effective capability, qualified routes, project allowlist, checks on every path.
- **Request ids need a durable command lifecycle.** §7.3, §14.3.
- **App Review belongs early.** §6.4, Phase C.
- **The permission desk already broadcasts; archd waits 110 s by default, at most
  10 minutes; `decide` records no principal; `agent:action` is best-effort.** All
  verified; the first version was wrong on the broadcast (its search missed
  `broadcastPatch`). §4.1, §7.5.
- **Notifications also come from `sheetStore.ts`,** not only chat. Verified; §4.1.
- **`events(after)` folds then slices; files are compacted in place; chat uses SSE;
  Codex runs push IPC invalidations.** Verified; §4.1, §7.4.
- **Noise:** 65,535-byte messages, IK's replayable first payload, a maintained
  implementation, separate notification key, no compression, independent review
  before the public relay. §7.8, §8.2.
- **Push cannot establish attendance;** generic alerts first; the privacy draft
  contradicted itself on Live Activities, and the relay sees Live Activity content.
  §7.6, §8.4, §8.5, §8.6.
- **Review evidence must be turn-bound;** availability needs a policy for idle
  sleep and updates. §7.9, §7.10.
- **Self-hosted relays cannot push to Ambio's App Store app;** the cost estimate
  covered messages only. §6.3, §7.12.
- **Competitor facts.** Re-fetched and confirmed: Claude Remote Control uses TLS and
  stores transcripts on Anthropic servers; Codex's published remote transport has
  no application-layer encryption; Cursor became Grok Build with a cloud agent
  loop; Claude Ship exists. §3.
- **Estimates were inconsistent:** phases summed to 6-10 weeks against a stated
  6-9. §1, §11.

**Accepted with changes:**

- **"Do a vertical slice before the desktop migration."** Accepted, but the slice
  runs through the real `ConversationService`, command records and projection,
  built narrowly, so nothing in it is a side door to replace later. The reviewer's
  1-2 weeks became 2-3 weeks, because the first signed iOS build, pairing and the
  service skeleton are all first-time work. The reviewer suggested native Codex for
  the slice; this plan picks Claude Code (D11), because it enforces four access
  levels and asks questions through the desk, so the slice exercises the
  approval paths that matter. Native Codex offers only Ask me and Full access.
- **"Treat provider history as authoritative and avoid a second store."** Accepted
  for Ambio chat and native sessions. But print-mode CLIs have no provider history
  Ambio can read, and their run files are the record, so those files remain the
  authority. The projection adds `rev` cursors and checkpoints over them rather
  than copying transcripts (§7.4).
- **"The `git` grant gives little protection when the agent has a shell."** True
  for the agent; the grant is kept, and documented, as the control on the phone's
  **own** Git buttons. The agent's shell is governed by the ceiling (§7.7).
- **"Pilot on Tailscale."** Accepted. In addition, the slice uses device-signature
  authentication over Tailscale's WireGuard instead of building Noise first. The
  relay phase adds Noise around the same frames; nothing is discarded (§7.8).
- **"Use Happier as a baseline."** Accepted as a day of use in Phase 0, not as a
  dependency.

**Not adopted:**

- **"Keep Live Activities and ambient features off the first path"** needed no
  change: they were already Tier 4. They were moved later still (Phase E), behind
  real-device push testing.
- No finding was rejected outright. Where the reviewer's recommendation conflicted
  with the plan's principles (no throwaway work, one authority per fact), the
  recommendation was reshaped as above rather than taken as given.

### 16.1 Second revision: T3 Code

Max asked for the plan to weigh how T3 Code handles remote sessions, since it
runs the same agents and has an iOS app. Its source was read at 276d1ee5 (§3.1,
§15). Its design was taken as evidence from a system in production, not as
instructions; where it conflicts with Ambio's privacy promise or product rules,
Ambio's rules win.

**Changed because of it:**

- **Host process (D12).** The first version put the service in Electron main with
  IPC for the desktop and a gateway for devices, and called a headless host
  "later". T3 Code shows the stronger shape: a separate server the desktop
  supervises, with one boundary for every client. The slice now builds an
  Electron-free host core; Phase B moves it into `ambio-host` and puts the
  renderer on the same protocol. Phase B grows by about a week.
- **Transcript authority (D13).** The first revision kept run files
  authoritative, partly at the first reviewer's urging not to copy history. T3
  Code ingests provider output into one transactional store, and Ambio's own run
  files have fold-then-slice and in-place compaction problems. The host store is
  now the authority; run files shrink to launch receipts. There is still one copy.
- **Command records** became T3 Code's receipt and outbox pattern, replacing a
  hand-written nine-state machine (§7.3, §14.3).
- **Approval waits (D7).** The "qualify each engine" question is answered: T3
  Code waits on the Claude Agent SDK and Codex App Server with no deadline. The
  110 s and 10 min limits on those routes are Ambio's own. Protocol routes now
  wait until answered while an approving device is paired.
- **Push** moved from "generic first, rich later" to text the phone decrypts in
  Phase C, using T3 Code's transition rules but deciding alerts on the host, so
  the relay never sees titles (§8.4).
- **Smaller adoptions:** capability objects per route, a per-operation
  authorization table, a shared client runtime with T3 Code's reconnect rules,
  several routes per machine, 30-day device expiry, the pairing secret in the URL
  fragment, side-by-side build variants, a `SECURITY.md` in its shape.
- **Product:** T3 Code joins the landscape as the closest competitor and replaces
  Happier as the Phase 0 baseline. Teams will not pay for what it gives away
  (mode ceilings, guest links, linked machines). App Store risk is lower given
  its approved listing.

**Not taken from it:**

- Cloudflare Tunnel as the remote route, plain HTTP on the LAN, and titles in
  push or relay storage: each would break PRIVACY.md's promise.
- A default full-scope grant: the phone keeps the `edits` ceiling.
- Its breadth on the phone (terminals, device and browser streaming, linked
  machines, thread moves).
