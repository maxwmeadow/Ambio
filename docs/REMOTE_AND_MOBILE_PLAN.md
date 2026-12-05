# Remote sessions and the Ambio mobile app - plan

Status: proposed, nothing built. Requested by Max on 2026-12-04: "plan out
everything I would need to build an iOS app so I can have remote agent sessions
with my computer", then "look into extreme detail on remote sessions, figure out
what parts of Ambio could move over to a mobile experience", with the business
frame that the local app is open source and the money is in teams working
together through paid cloud services, including the app for remote sessions.

Revised the same day after an independent review by GPT-6.2-Sol through the
Codex CLI, at Max's request. Every claim it made about the code was checked
before being accepted. What changed, what was modified and what was rejected is
in §16.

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
  teams. Happier also spans many agents, so this alone is not unique. What is
  unique is the combination with the map and the work-order record.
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
   not be open. Conversation ownership has to move into Electron main.
2. **Access levels are not uniformly enforced across clients.** Copilot Build runs
   with `--yolo`, Cursor with `--force`, and Antigravity's print route only at full
   access. A phone's permissions must be decided on what the chosen route will
   **actually** be able to do, not on a label.

**Sequencing (revised):** do not make a desktop-wide migration the price of the
first phone session. Build a **vertical slice through the real architecture**:

- Windows, one allowlisted project, Claude Code, Tailscale only.
- A `ConversationService` in main as the only path the phone uses, built from the
  start for the operations the slice needs.
- Pairing and device authentication.
- An Expo app that can start, follow and stop a turn, answer an approval in the
  app, and show one turn's architecture claim with its evidence.

Then widen the service and move the desktop renderer onto it, then add the
end-to-end relay and push.

**Recommended shape (unchanged in substance):**

- One `ConversationService` in Electron main, independent of `BrowserWindow`, with
  two authenticated entry points: IPC for the desktop, and the remote gateway for
  devices.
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
| Desktop cutover | 2-3 weeks |
| Relay and push | 2-3 weeks |
| Personal product that works anywhere | about 8-12 weeks |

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
3. Nothing in the desktop gets worse; the migration makes it better: every client
   notifies, the queue survives reloads, closing the window keeps agents running.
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
- **Happier already covers much of the cross-agent remote loop.** Before building
  the generic parts, use it for a day as a baseline (§11, Phase A). Do not wrap it:
  it would bring its own session, approval and work-order authorities into
  conflict with Ambio's.
- **Claude Ship shows where team money is:** policy-defined approvals as required
  GitHub checks. Ambio's team offer has to integrate with the pull-request workflow
  too, and win on architecture-level judgment (§10).

---

## 4. How Ambio runs agents today, and what that means for remote use

Read against `origin/main` at 450665f5 (2026-12-04), corrected by the review.

### 4.1 Where each piece lives

| Capability | Lives in | Remote consequence |
|---|---|---|
| Ambio chat runtime | `electron/agentChat.ts` (`AgentChat`), main. Consumes OpenCode's SSE stream for live parts; a 1 s monitor keeps running turns current; snapshots (`ChatSnapshot`) are what the renderer reads | Main-side already; needs an event projection |
| CLI runs (8 clients) | `electron/agentDelivery.ts` (`DeliveryRunner`), main. Per-run `<key>.json` receipt and `<key>.events.jsonl`; `events(after)` folds by item id **then** slices the folded array, so an earlier item updated later is missed by an `after` reader; the file is compacted in place past a size threshold | These files are the only history for print-mode clients; the remote stream needs a real change cursor (§7.4) |
| Composing a turn | `SendToAgentDialog.tsx`: `saveDelivery` posts `/api/canvas/send`, `launchDelivery` calls `agent:deliver` | Must move to main |
| Queue and dispatch | `localStorage` + a React effect in `SendToAgentDialog.tsx` | Must move to main |
| Following runs | `useAgentDelivery` polls (1 s live, 3 s idle with the panel open; 1.5 s / 5 s folded) and refreshes on `agent:delivery-updated` IPC invalidations | Main pushes instead |
| Headless turn start | `TeamHost.startTurn` in `main.ts` (canvas/send, then `deliver()`); scheduled resumes have their own path | Proof that main can start turns; these paths join the service |
| CLI permissions and questions | archd `permissionDesk`, in memory. Default wait **110 s**, maximum **10 min** in archd; the runner's HTTP timeouts are 115 s and 605 s. archd **broadcasts** patches (opened, resolved, expired, cancelled); the renderer hydrates with GET and applies them. Antigravity's ACP route asks the desk from `main.ts`, separately from `DeliveryRunner.askPermission` | The desk is the right authority for CLI decisions. `decide` records **no deciding principal**; longer waits need an archd change |
| Ambio chat approvals | `AgentChat.approve/answer` | A second decision path to unify behind one command |
| Activity record | `agent:action` (`internal/api/agentlog.go`), best-effort by design | Not an audit log; consequential remote actions need a durable record |
| Notifications | Renderer only: Ambio chat replies (`AgentChatPanel.tsx`) and work-order notices (`sheetStore.ts` via `workOrderNotice.ts`), both only while the renderer runs and is unfocused | Main-side attention for every client |
| Review Changes | `history:list/files/versions` (`changeHistory.ts`) resolve the **focused** checkout; working changes read the live checkout | A remote review must name the checkout and revision it shows (§7.9) |
| Architecture snapshots | Can lag a turn's end while indexing settles (ARCHITECTURE.md) | Review shows "still settling" until settled |
| Map proposals | archd `/api/architecture-proposals/<id>/systems/<id>/decision`, `/finalize` | Ready, through main |
| Names and read state | Agent and native names in main (`conversationTitles.ts`); the person's names and read watermarks in renderer `localStorage` | Move to main |
| Remembered agent, model, thinking, access | Renderer `localStorage` | Move to main |
| Terminals | `terminals.ts`, owned by a renderer `webContents` id | Owner abstraction, later |
| App lifetime | `window-all-closed` quits on Windows and Linux; `before-quit` stops all agents; the updater can quit; a tray exists; no `powerSaveBlocker` | Availability policy (§7.10) |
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
by duplicating entire transcripts, and §7.4 follows that.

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
| Dictation | iOS keyboard | No Whisper port |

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
| `ConversationService`, projections, attention (desktop) | Accounts, organizations, roles, SSO/SCIM |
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

So: meter a real pilot before promising anything, ship the hosted relay as a
**capped free beta** (per-host frame, connection and push quotas), and stream only
while a device is subscribed.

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
that Apple accepts relay-based workflows. But it is not a guarantee, and a native
interface or host-started pairing does not satisfy 4.2.7 by itself.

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
2. **One domain service, separate authenticated entry points.**
   - The desktop renderer (IPC) and devices (gateway) call the same commands.
   - Each entry point authenticates its principal.
   - The service authorizes every command.
3. **Authorities stay where they are:**
   - archd: work orders, the map, the CLI permission desk.
   - `DeliveryRunner` run files and `AgentChat` history: transcripts.
   - The service coordinates them and keeps **projections**, not copies.
4. **archd stays loopback.**
5. **Authorize what will actually happen.** Effective capability of the route,
   not the label (§7.7).
6. **Every mutation is a durable command,** idempotent and attributed (§7.3).
7. **Transport-agnostic security.** The same device identity on every transport;
   the relay is content-blind.
8. **Personal and team share one model.** Device grants become roles.

### 7.2 The pieces

```mermaid
flowchart LR
  subgraph Computer["Max's computer"]
    R[Renderer] -- IPC, desktop principal --> CS
    subgraph Main["Electron main"]
      CS[ConversationService]
      CMD[(Command records)]
      PJ[(Projections + cursors)]
      AC[AttentionCenter]
      POL[Policy: effective capability]
      GW[RemoteGateway]
      HL[HostLifecycle]
      GW -- device principal --> CS
      CS --> CMD
      CS --> PJ
      CS --> POL
      CS --> AC
    end
    CS --> DR[DeliveryRunner + run files]
    CS --> CH[AgentChat]
    CS --> TE[TeamEngine / ResumeScheduler]
    CS -- loopback HTTP --> A[archd: work orders, map, permission desk]
  end
  GW -- Phase A-B: Tailscale --> P[iPhone app]
  GW -- Phase C: outbound WSS, Noise frames --> RL[Relay]
  RL --> P
  RL -- APNs --> P
```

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

**Command records** (`~/.ambio/conversations/commands.sqlite`, or a table in a
small local store; not archd, which belongs to projects):

- **The key** is `(principal, requestId)`, holding:
  - a payload fingerprint (the same id with a different payload is refused);
  - the stable work-order and turn ids the command creates;
  - its state (`accepted`, `work-order-saved`, `checkout-ready`, `claimed`,
    `launching`, `launched`, `done`, `failed`, `unknown`);
  - the stored result.
- **A retry returns the stored result.** A lost reply never runs a command twice.
- **Starts are serialized per conversation.** Edits and decisions carry an expected
  revision, and the loser gets `conflict`.
- **Each step is an explicit recovery step across archd and the provider:**
  - After a crash, the service reconciles from the record, launch receipts and
    provider history.
  - If a submission may have succeeded, the outcome is reported as **unknown**,
    with the evidence. It is never resubmitted automatically. This is the same
    rule `DeliveryRunner` already follows.
- **The queue and preferences:**
  - The queue moves into these records: a queued send is a command in `accepted`
    waiting for its root to go idle. **Policy is rechecked when it actually runs.**
  - Preferences (remembered agent, model, thinking, access per project; the
    person's names; read watermarks per principal) move to
    `~/.ambio/agent-preferences.json`, imported once from `localStorage`.

The service has no dependency on `BrowserWindow`, `Notification`, `safeStorage` or
`powerSaveBlocker`. Those sit behind small interfaces, which keeps a headless host
possible later (§10.5).

### 7.4 Projections and cursors

The run files and chat history stay authoritative. The service maintains a
**projection** per conversation that clients read:

- **A change cursor, not an array index.** Each committed change to the projection
  (item created, item updated, attention opened or closed, turn ended) gets a
  per-conversation `rev`. A reader asking "after rev N" gets every change since,
  including updates to old items. This fixes the `events(after)` fold-then-slice
  behaviour for remote readers.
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
- **Retention is by size and age:** checkpoints plus a bounded tail; old
  conversations are projected lazily from their sources when opened.
- **The promise:** lossless replay of committed changes within retention. Not a
  second permanent copy of every transcript, tool output and delta.
- **A per-host feed** (conversation summaries, attention) has its own `rev`.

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
- So the wait is an **explicit host setting**, *Wait for my answer when I'm away*:
  2 min (today's behaviour), 10 min, 1 hour.
  - It applies only while at least one device with the `approve` grant for that
    project is paired.
  - It is capped by what the engine supports.
- **The phone shows the host's deadline** on the request.
- **No answer is still a no.**
- **Needs work in two places:**
  - archd's `permissionWaitMax` (10 min) and the runner's HTTP timeouts must move
    together.
  - Each engine must be qualified: whether Claude Agent SDK `canUseTool`, Codex App
    Server approvals and ACP permission requests can be held that long without
    their own timeout or keep-alive failing.

### 7.7 Authorization by effective capability

A device's (later a member's) grant is checked against what the command will
**actually** let an agent do.

- **Project allowlist.** A device is granted specific projects. No project means no
  access.
- **Qualified routes.** For each (client, transport) pair, Ambio knows whether
  access levels are enforced (§4.2) and what the effective capability of each
  level is: read only, edit files, run commands, network, Git via shell.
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

- **Keep running:** with remote access on, or agents working, closing the window
  hides to the tray on all platforms. Quit still stops agents.
- **Keep awake:**
  - While a turn runs or a device is connected:
    `powerSaveBlocker('prevent-app-suspension')`.
  - An explicit *Stay available while plugged in* setting also prevents idle system
    sleep on AC power, so the phone can **start** work. Off by default.
- **Updates:** never auto-restart for an update while agents run or devices are
  connected. Defer, and say so in the tray.
- **Honest limits:** a sleeping or rebooted computer is offline. Interrupted work
  after a restart is shown as interrupted, as the runner does today.
- **The test matrix** for Phase A on Windows: locked, idle, display off, rebooted,
  updating.

### 7.11 Transport

| | Tailscale (Phases A-B) | Relay (Phase C) |
|---|---|---|
| Reach | The user's tailnet; Tailscale's DERP fallback already relays encrypted traffic when direct paths fail | Anywhere, no Tailscale needed |
| Setup | Tailscale on computer and phone | None beyond pairing |
| Security | WireGuard + device signature | Noise + device signature; relay content-blind |

WebRTC is not planned: signaling, ICE and a TURN relay for chat-sized traffic
gain nothing over the relay.

### 7.12 The relay (Phase C)

- **Core:** a TypeScript package (`relay/`) with adapters for Cloudflare Workers +
  one Durable Object per host (WebSocket Hibernation), and Node/`ws` (Docker).
- **What it does:**
  - authenticates the host (signed challenge) and the devices the host registered
    (a key list signed by the host);
  - forwards opaque frames;
  - tracks online state and last seen;
  - stores no content and no history.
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

- **First version:** generic alerts ("Ambio needs you", "A turn finished") that open
  the request in the app, where the exact request, scope and deadline are shown and
  answered.
- **Rich previews later:**
  - encrypted payloads with `mutable-content`, decrypted by the Notification Service
    Extension with the notification key;
  - only after real-device testing of key access from the extension (locked,
    after reboot, after updates);
  - the extension's time budget is for modifying the notification, nothing more.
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
> computer, when, and how much, kept for [N] days. Notifications show no content
> unless you turn previews on; their content is encrypted so that only your phone
> can read it. Live Activities are different: anything they show passes through
> the relay and Apple in a form they can read, so by default they show only which
> agent is working and its state. You can host the relay yourself. Your coding
> agents still send content to their own model providers, as described above.

The app keeps the desktop's rule of **no usage analytics**; crash reports are
opt-in. This needs a DECISIONS row (D2).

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
| Live Activities, widgets | `expo-widgets` (documents iOS Live Activities; needs a development build; its runtime cannot use app state or async work) | Phase E |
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

### 9.3 Screens

1. Pair.
2. Inbox (*Needs you*, *Working*, *Recent*; machine status).
3. Conversation (transcript, composer, attention cards with deadlines).
4. Turn review (architecture claim first, then files and diffs).
5. Proposals.
6. Machine (projects, agents and routes the device may use, usage, resume queue, revoke).
7. Settings.

iPad three-column layout in Phase E.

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

The seat prices in `paid-tier-definition` are market references, not a price.
**Test the offer with a few teams before building billing.**

### 10.4 The privacy decision teams force (D8)

Live sessions can stay end-to-end. Server-side features (org search, dashboards,
CI drift checks, content audit) cannot read end-to-end content. Recommendation:
**hybrid.** Live sessions end-to-end; artifacts an org explicitly shares (review
records, comments, maps, audit) stored server-side, encrypted at rest under the
org's control, in a separate teams privacy policy.

### 10.5 Hosted hosts

Because the service has no Electron dependency in its core (§7.3), a headless Ambio
host (archd + service + gateway, no window) can later run in a container: for "my
laptop is asleep", team runners and CI. Nothing is built for it now.

---

## 11. Roadmap

Each phase ends with something usable and a "Done when". Estimates are for Max
working with agents and will be revised after Phase A. Items that edit
`electron/main.ts` or the agent panel go one at a time; `src/shared/remote/`,
`relay/` and `mobile/` can run in parallel sessions.

### Phase 0: decisions and accounts (days)

- Decide D1-D7, D11 (§12). Record DECISIONS rows.
- 👤 Apple Developer Program (`apple-developer`), an Expo account, Tailscale on the
  computer and phone.
- Use Happier for a day on the same machine, as a baseline for the generic
  remote loop. Note what it does better and worse; feed the notes into Phase A.

### Phase A: the vertical slice (2-3 weeks; dogfood)

Scope:

- Windows.
- One allowlisted project.
- Claude Code only. It enforces four access levels and sends questions through the
  desk, so the slice exercises approvals and questions.
- Tailscale only.
- No relay, no push, no Live Activities.

1. `remote-slice-service`: a `ConversationService` in main with command records,
   for `send` (new and follow-up), `stop` and `decide`/`answer`, and the
   conversation projection with `rev` cursors for Claude Code runs.
   - The desktop renderer is not migrated yet; it keeps working as today, and the
     service reads the same run files.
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
4. `remote-slice-availability`: hide to tray while remote access is on or a turn
   runs; keep awake during turns; defer updates; the Windows test matrix (§7.10).

**Done when:** for a week, Max uses the phone on cellular through Tailscale to
start and follow real Claude Code work on one project. He answers its approvals in
the app and reads each turn's architecture claim. The CI journey proves no
duplicate sends, no lost events, ceiling refusals and revocation. Then
re-estimate everything after this phase.

### Phase B: one service for every client and the desktop (2-3 weeks)

5. `conversation-service` (absorbs `agent-run-event-contract`):
   - every client and Ambio chat on the service and projection;
   - teams and resumes call it;
   - effective-capability profiles for every route (§4.2, §7.7).
6. `agent-preferences-in-main` and `message-queue-in-main`: preferences and the
   queue as command records; policy rechecked at dispatch.
7. `renderer-on-conversation-service`: the desktop panel subscribes to projections
   and sends commands; no renderer code composes turns.
8. `attention-center`: notifications from main for every client; the badge.

**Done when:**

- The desktop runs entirely on the service with the existing journeys passing.
- A queued message dispatches with the panel closed.
- A background CLI run that finishes or asks permission notifies.
- The phone can use every qualified route its ceiling allows.

### Phase C: relay, end-to-end sessions, push (2-3 weeks)

9. `remote-noise`: the Noise spike and implementation, test vectors, and the
   independent review booked.
10. `remote-relay`: the relay core, Cloudflare and Node adapters, quotas, a metered
    pilot, published metadata retention, self-host modes.
11. `remote-push`: generic alerts through the relay; the away-wait setting with
    archd and engine qualification (§7.6); presence signatures for consequential
    commands.
12. An external TestFlight beta review.

**Done when:**

- Without Tailscale, on cellular, the app reaches the computer through the relay.
- A finished or waiting turn produces a notification that opens the request.
- Inspecting the relay's storage shows no content.
- The metered pilot gives a real cost per active user.

### Phase D: judging the work (2 weeks)

13. `mobile-review`: Tier 2 (§5.3) with turn-bound evidence and revision checks.

**Done when:** a proposal is approved and a worktree run reviewed and finished
entirely from the phone.

### Phase E: ambient iOS, iPad, Android (2-3 weeks)

14. `mobile-ambient`: rich notification previews, lock-screen Approve/Deny (§8.4),
    Live Activities (§8.5), widgets, App Intents, the share extension.
15. `mobile-ipad-android`.

### Phase F: public release (1 week plus review)

16. `mobile-app-store-launch`: privacy labels, export compliance, the demo host for
    App Review, 4.2.7 notes, the support page, PRIVACY.md live.

### Later: teams (private repository)

Test the offer (§10.3) first. Then accounts, orgs and shared machines, policy and
routed approvals, review queue and PR checks, audit, billing, hosted hosts.

---

## 12. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| D1 | Transport | Tailscale first (Phases A-B); add the end-to-end relay in Phase C |
| D2 | Ambio's first hosted service, and the privacy wording | Opt-in, off by default, content-blind relay, wording in §8.6, no analytics |
| D3 | App stack | Expo + React Native + TypeScript with small native targets |
| D4 | Hosted relay access | Free capped beta for personal use, no account; quotas; reassess after the metered pilot |
| D5 | Where the app lives, and its licence | `mobile/` here, MPL |
| D6 | Phone permissions | Project allowlist; `read + converse + approve`; ceiling `edits` by default, raised only on the desktop; unqualified routes count as full; presence signatures for consequential commands |
| D7 | Waiting when away | Host setting 2 min / 10 min / 1 h, only with an approving device paired, capped by the engine; no answer is a no; deadline shown on the phone |
| D8 | Teams encryption | Hybrid (§10.4), when teams starts |
| D9 | Map viewer on the phone | Not before Phase E; measure the two options on Kohler |
| D10 | Live Activity content | Agent and state only; names opt-in with disclosure |
| D11 | The slice's engine | Claude Code (four enforced levels, questions through the desk). Native Codex is the alternative (Ask me and Full access only) |

---

## 13. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| A phone starts or approves more than its holder should | Medium | High | Effective-capability ceilings, qualified routes, policy rechecked at dispatch, presence signatures |
| Duplicate or lost commands on flaky networks | High | High | Command records, fingerprints, serialization, unknown-outcome reporting |
| Engines time out long approval waits | Medium | Medium | Qualify per engine; show the host deadline |
| App Review classifies the app under 4.2.7 | Low-Medium | High | Early external TestFlight review, native structured API, demo host, review notes |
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
      request: { text: string; mode: 'propose' | 'build' | 'ask'; attachments: AttachmentRef[] }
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

### 14.3 Command record

```ts
export interface CommandRecord {
  principal: Principal; requestId: string; fingerprint: string
  op: Op; workspaceId: string; conversationId?: string
  state: 'accepted' | 'work-order-saved' | 'checkout-ready' | 'claimed' | 'launching' | 'launched' | 'done' | 'failed' | 'unknown'
  workOrderId?: string; turnId?: string; runKey?: string
  result?: unknown; error?: { code: ErrorCode; message: string }
  createdAt: number; updatedAt: number
}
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

// QR payload, never logged; secret consumed on first use:
// ambio://pair?v=1&h=<hostId>&ik=<host Ed25519 pub>&nk=<host X25519 pub>&s=<32-byte one-time secret>&e=<expiry>&n=<host name>[&r=<relay url>]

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
| `electron/conversations/conversationService.ts` | Commands, routing to engines, queue |
| `electron/conversations/commands.ts` | Command records and recovery |
| `electron/conversations/projection.ts` | Projections, `rev` cursors, checkpoints |
| `electron/conversations/policy.ts` | Effective-capability profiles and checks |
| `electron/conversations/attention.ts` | Attention center, notifications |
| `electron/remote/gateway.ts`, `pairing.ts`, `devices.ts`, `audit.ts`, `relayLink.ts` | Gateway |
| `electron/hostLifecycle.ts` | Tray, keep awake, update deferral |
| `archd-go/internal/api/agent_permission.go` | `decidedBy`, request hash, configurable maximum wait |
| `src/shared/remote/*` | Protocol, changes, reducer, validators, later Noise |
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
