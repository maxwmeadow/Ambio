# Remote sessions and the Ambio mobile app - plan

Status: proposed, nothing built. Requested by Max on 2026-12-04: "plan out
everything I would need to build an iOS app so I can have remote agent sessions
with my computer", then "look into extreme detail on remote sessions, figure out
what parts of Ambio could move over to a mobile experience", with the business
frame that the local app is open source and the money is in teams working
together through paid cloud services, including the app for remote sessions.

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

---

## 1. Summary

**Phone control of a local coding agent is no longer a differentiator.** Since
spring 2026, Anthropic (Remote Control in the Claude app), OpenAI (the ChatGPT
app controlling Codex on a paired Mac or PC), and Cursor (an iOS app with
Remote Control) all ship it, and Happy/Happier ship it open source and end-to-end
encrypted for many agents. Ambio's mobile app is worth building only if it does
what none of them can:

- **One inbox for every agent.** Eight CLIs, Ambio chat and agent teams, with one
  approval desk and one notification stream. Every vendor app shows only its own
  agent.
- **Architecture-level review on the go.** "What did this turn change in the
  architecture?" before "which lines changed", plus approving or rejecting an
  agent's map proposal from the phone. This is PRODUCT.md's design law that
  "review units are architectural claims, never raw events", carried to a small screen.
- **Safer access levels become practical.** Today *Ask me* only works if you sit
  at the desk: a permission card is refused after about two minutes. With
  approvals reaching your phone, people can stop running agents at *Full access*
  just to get unattended work done.
- **Teams.** The same machinery, with accounts and organizations, is the paid
  collaboration product: a teammate's agent asks, a reviewer approves from their
  phone, and everything is audited.

**The engineering truth that shapes everything:** Ambio's conversations are
orchestrated by the **renderer**. The React panel composes each turn, writes the
work order, calls `agent:deliver`, polls runs every 1-3 seconds, keeps the
message queue in `localStorage`, and fires the only desktop notification. A phone
cannot talk to a renderer that may not be open. So the first and largest phase
moves conversation ownership into the Electron main process. The desktop is
better for it whether or not a phone ever connects: queued messages survive a
reload, every client notifies, agents keep running when the window closes, and
there is one event history instead of two transcript shapes.

**Recommended shape:**

- A `ConversationService` in Electron main owns all conversations, exposed by
  one typed protocol over two transports: IPC (the desktop renderer) and an
  encrypted remote session (phones, later teammates).
- Pairing by QR code, Noise-protocol sessions, and a content-blind relay
  (Cloudflare Worker + Durable Objects) that also sends push notifications.
  Direct LAN/Tailscale connections use the same encrypted session.
- An Expo (React Native + TypeScript) app in this repository, open source,
  sharing `src/shared` contracts. EAS builds it in the cloud, so Max's Windows
  machine is enough.
- **Open and free:** the gateway, the protocol, the app, and a self-hostable relay.
  **Paid and private:** accounts, organizations, shared machines, review routing,
  audit, policy and hosted agents, in the `collab-service` repository the
  2026-11-19 decision already calls for.

Rough size, building with agents: Phase 1 (desktop foundations) is the biggest,
at 2-3 weeks. The personal remote product, through push notifications, is about
6-9 weeks in total. Teams is a separate, later program.

---

## 2. Goals and non-goals

**Goals**

1. Max can run, steer, approve and review agent work on his own computer from his
   iPhone, from anywhere, daily.
2. Remote use is safe by construction: paired devices only, end-to-end encrypted,
   scoped grants, instant revocation, every remote action attributed.
3. Nothing in the desktop gets worse; most of Phase 1 makes it better.
4. The design extends to teams without a rewrite: the identity, authorization and
   event model chosen for one person and one phone is the same one an
   organization uses.
5. It stays true to the product rules: every artifact stays writable by human and
   agent (PRODUCT.md §1), changes are journaled and attributed, and PRIVACY.md stays
   honest.

**Non-goals (for now)**

- Editing the Floor or sheets by drag and drop on a phone. Reading the map is in
  scope; spatial authoring is not (see §5.4).
- A code editor on the phone.
- Running agents in the cloud for individuals. Hosted agents are a teams-phase
  question (§10.5).
- Controlling agents Ambio does not run (Claude Desktop, Cursor IDE, VS Code
  extensions). Their Ambio tool activity is visible read-only; their sessions are
  not Ambio's to drive.
- Android and iPad in the MVP. Both are cheap follow-ups with Expo (Phase 6).

---

## 3. The landscape in December 2026

| Product | Topology | Encryption | Agents | Notes |
|---|---|---|---|---|
| Claude Code Remote Control (Claude app) | Outbound HTTPS from the CLI to Anthropic's relay; phone in the Claude app's Code tab | TLS to the relay; end-to-end is not claimed in Anthropic's materials found | Claude Code only | Paid plans; `claude remote-control` or `/remote-control` |
| Codex remote (ChatGPT app) | ChatGPT desktop app on Mac/Windows paired by QR ("Settings > Connections > Control this Mac or PC"); "a secure relay layer" | Not described | Codex only | Host must stay awake and signed in; approve commands, review diffs, notifications |
| Cursor for iOS | Cloud agents, plus Remote Control of local Cursor sessions | Not described | Cursor only | Direct and review, no editing or terminal; paid plan to start runs |
| Happy (slopus/happy, MIT) | CLI wrapper + relay server + Expo app + Cloudflare push worker | TweetNaCl, content encrypted before the relay; relay sees ids, timestamps, push tokens | Claude Code, Codex, Antigravity, ACP | Relay stores encrypted history "indefinitely until you delete"; PostHog analytics |
| Happier (MIT) | Daemon on each machine + relay (hosted or self-hosted Docker) | Keys created on device; server sees ids, timestamps, turn status, usage | Claude, Codex, OpenCode, Cursor, Grok, Antigravity, Copilot, Devin and more, any ACP agent | Accounts; inbox for permissions and questions; voice approvals |
| Remodex (unofficial, open source) | Local bridge + iOS app for Codex on a Mac | Paired secure session | Codex | |

What this tells us:

- **Table stakes:** QR pairing, outbound-only connections from the computer, a
  relay, push notifications for "finished" and "needs you", approvals, steering,
  diffs, and "your computer must be awake" as an accepted limit.
- **Happier is the closest competitor to "one inbox for every agent"**, and it is
  free and MIT. Ambio cannot win on breadth of agents alone. It wins on what
  only Ambio has: the map, architecture-level review, proposals, teams with
  usage failover, investigations, and a desktop app that already owns those agent
  processes, so nothing has to be wrapped.
- **Vendors keep content readable on their relays.** End-to-end encryption by
  default is a real trust advantage for a tool whose privacy page promises code
  never leaves the machine (§8).

---

## 4. How Ambio runs agents today, and what that means for remote use

Read against `origin/main` at 450665f5 (2026-12-04).

### 4.1 Where each piece lives

| Capability | Lives in | Remote-ready? | Change needed |
|---|---|---|---|
| Ambio chat runtime (OpenCode per project, approvals, questions, stop) | `electron/agentChat.ts` (`AgentChat`), main | Mostly: `send/snapshot/stop/approve/answer` are main-side | Transcript is a polled `ChatSnapshot`; needs to emit events |
| CLI runs (8 clients, steer, stop, receipts, events) | `electron/agentDelivery.ts` (`DeliveryRunner`), main | Mostly: `start/steer/stop/events(after)` | Events are an append-only JSONL per run with upserts by id; needs one per-conversation sequence |
| Composing a turn (work order + delivery request) | `src/renderer/components/SendToAgentDialog.tsx` (`saveDelivery` posts `/api/canvas/send`, then `launchDelivery` calls `agent:deliver`) | **No** | Move to main |
| Message queue and dispatch | `localStorage` + a React effect in `SendToAgentDialog.tsx` | **No** | Move to main |
| Following runs | `useAgentDelivery` polls runs every 1-1.5 s while one is live, 3-5 s otherwise, and re-reads events | **No** | Main pushes events |
| Headless turn start | `TeamHost.startTurn` in `electron/main.ts` (canvas/send, then `deliver()`) | Yes, already headless | Generalize into the service; teams then use it too |
| Teams, usage-reset resume | `electron/agentTeams.ts`, `electron/resumeScheduler.ts`, main | Yes | Expose over the protocol |
| Permission and question cards for CLI runs | archd `permissionDesk` (`internal/api/agent_permission.go`), in memory; the runner long-polls `POST /api/agent/permission`; the renderer polls `GET` | Partly: decide is an HTTP call | Main already knows when it asks; no broadcast exists |
| Permission wait | 115 s for a permission, 600 s for a question, then refused (`agentDelivery.ts`) | **No** for someone away from the desk | Policy for remote attendance (§7.6) |
| Notifications | Only `AgentChatPanel.tsx` calls `window.ambio.notify`, only for Ambio chat replies, only while the renderer is alive | **No** | Main-side attention center for every client |
| Review Changes | `electron/changeHistory.ts` behind `history:list/files/versions` | Yes | Expose |
| Map proposals review | archd `/api/architecture-proposals/<id>/systems/<id>/decision` and `/finalize` | Yes (HTTP) | Expose through main |
| Conversation names | Agent and native names in main (`electron/conversationTitles.ts`); the person's own names in renderer `localStorage` | Split | Move person-given names to main |
| Read state (unread badge) | Renderer `localStorage` (`store/conversationPreferences.ts`) | **No** | Main, per principal |
| Remembered agent, model, thinking, access per project | Renderer `localStorage` (`projectLocalState.ts`, `AgentAccess.tsx`, `AgentModelMenu.tsx`) | **No** | Main |
| Integrated terminals | `electron/terminals.ts`, owned by a renderer `webContents` id | No | Owner abstraction, later |
| App lifetime | On Windows and Linux `window-all-closed` quits the app and `before-quit` stops every agent; a tray icon exists; no `powerSaveBlocker` | **No** | "Keep running" mode |
| archd network exposure | Loopback only, token, non-loopback `Host` refused | Correct as is | **Never expose archd.** The phone talks to Electron main |

### 4.2 Two transcript shapes

Ambio chat produces `ChatMessage { parts: ChatPart[] }` snapshots; CLI runs
produce `DeliveryEvent[]` per run. The renderer folds both into `AgentTurnCard`.
WORK.md already has `agent-run-event-contract`: "normalize identity, capabilities,
durable ordered events... replay/reconnect gives the same conversation without
duplication or a 400-event visibility cutoff". The phone is the strongest reason
to do it, and this plan makes it Phase 1's core. The roadmap's proposed
"Conversation coordination" facade
([AGENT_WORKSPACE_ROADMAP.md](AGENT_WORKSPACE_ROADMAP.md) "Proposed architecture")
is the same box as the `ConversationService` here: one design, not two.

### 4.3 What is already good news

- Idempotent sends exist for chat (`ChatSendInput.requestId`, `sendReceipts`).
  Mobile networks retry, so every mutation in the protocol carries a request id.
- Launch receipts, process identity checks and "never resend inference after a
  crash" in `DeliveryRunner` are exactly the guarantees remote use needs.
- `deliveryReadiness`, `chooseDeliveryHost`, `AGENT_ACCESS`, `effortLabel` and
  `DESTINATION_GUIDE` are pure shared code the phone can import as is.
- Every Ambio tool call is already recorded with attribution (`agent:action`).
  Remote actions slot into the same idea.

---

## 5. What moves to the phone

The test for each feature: does a person away from the desk need it to keep
agents moving or to judge their work? Tiers are build order, not importance.

### 5.1 Tier 1: the core loop (MVP)

| Feature | Desktop source | Notes |
|---|---|---|
| Machines and projects list | project registry | Several paired machines; online/offline with "last seen" |
| One inbox of conversations across projects | chat list + runs + work-order threads + team sessions | Unread, working, waiting on you, failed, waiting for usage reset |
| Conversation transcript, live | normalized events | Prose, collapsed thinking and tool steps, final answer once, same rules as `AgentTurnCard` (DECISIONS 2026-11-06, 2026-11-10) |
| New conversation | composer | Project, agent, model, thinking, access level, `/plan`, worktree, team; defaults from the project's remembered choices |
| Follow-up, steer while working, queue, stop | `DeliveryRunner.steer`, queue, stop | Steer only where `canSteer` |
| Approve or deny permissions; answer questions | permission desk, chat approvals | Biometric confirmation per grant (§8.4); from the notification itself |
| Push notifications | attention center | Finished, needs you, failed, usage reset reached, team task done, proposal submitted |
| Usage and resume state | `agent:usage`, `ResumeScheduler` | "Resumes at 3:40 PM", Continue now, Cancel |
| Sign-in required notice | `DeliveryEvent.signIn` | Says "sign in on your computer"; device-code sign-in from the phone is Tier 3 |
| Dictation | iOS keyboard dictation | Free; no Whisper port |

### 5.2 Tier 2: judging the work

| Feature | Desktop source | Notes |
|---|---|---|
| A turn's architectural summary | change history + archd architecture changes | Lead with systems touched and relationships added or removed, then files |
| Review Changes: files and diffs | `history:list/files/versions` | Virtualized diff, unified on phone, split on iPad; big files listed, not shown (same 4 MB cap) |
| Map proposals: per-system keep or dismiss, finalize | architecture proposal routes | A list review, the compact grouped form from DECISIONS 2026-10-29; no canvas needed |
| Sheet proposals: approve | sheet routes | Same list form |
| Accept a submission or ask for revisions | work-order review (DECISIONS 2026-11-12) | Sends feedback as a new message, as the desktop does |
| Branch and worktree status; commit, push, finish worktree | `/api/checkouts/*` | Behind the `git` grant; Git's own refusals shown in plain words (DECISIONS 2026-10-28) |
| Attachments from the phone | `electron/attachments.ts` | Photos, screenshots, files, the share sheet |

### 5.3 Tier 3: context and reach

- **Map outline:** systems tree, hosts and infrastructure, live activity
  ("Claude is reading Billing"), recent changes per system. Tap a system to
  attach it to a message, as selections attach today.
- **Investigations:** read the case's current finding and evidence; send to an
  investigation.
- **Teams dashboard:** the lead, its tasks, which agent each one runs, failovers,
  cancel or message a task (`team-task:*`).
- **Device-code sign-in** for agents that offer it (Codex's App Server device code),
  completed in the phone's browser.
- **Read-only terminal output** of agent commands (already in tool steps), and later
  a limited remote terminal under its own grant.

### 5.4 Tier 4: ambient iOS

- **Live Activity / Dynamic Island** for running turns: agent, state, elapsed, Stop.
- **Widgets:** agents working, waiting on you, per machine.
- **App Intents / Shortcuts / Siri:** "Ask Ambio to run the tests in Helios."
- **Share extension:** share a screenshot, crash log or link into a conversation.
- **Apple Watch:** approve or deny, and "finished" taps. Later.

### 5.5 What stays on the desktop, and why

| Stays | Why |
|---|---|
| Floor and sheet spatial editing | Precision drag, nest and route needs a large screen; the phone gets list-shaped equivalents (proposal decisions, attach a system) |
| Code editor | Out of scope; Open in Editor is a desktop action |
| Project setup, mapping onboarding, Map with agent | Long, finite, desktop-first flows |
| Agent installers, Settings → Agents, Connections | Touch other apps' config files; API keys **never leave the computer** (PRIVACY.md) |
| Investigation recording controls (launch, inject, watch) | Runtime adapters act on the local process tree |
| Dictation models | iOS has its own |

A full map viewer on the phone is a later, separate decision (§12, D9). The two
options: an Expo DOM component reusing the React Flow canvas, which is fast to
build but has real performance risk on phones at Kohler scale; or a native
Skia renderer reading archd's saved layout, which is slow to build but smooth.
Neither is needed to deliver the value above.

### 5.6 Product rules applied

- **Bidirectional:** every phone action is an existing human control. Nothing new
  becomes one-way. Agents see who answered: "approved from Max's iPhone".
- **Journaled and attributed:** remote mutations record a principal (§14.4) in
  change history, agent activity and the permission desk's outcome.
- **No middle dot (U+00B7) separators** in the app's text, as in the desktop.

---

## 6. Business model and the open/closed line

### 6.1 What is already decided

- 2026-09-29: audience is all developers; "GitHub stars and reputation now; paid
  **collaboration** features later. The local app must stand on its own."
- 2026-09-29: no usage analytics; PRIVACY.md promises code, file names, paths and
  project names never leave the machine.
- 2026-11-19: MPL-2.0 + CLA; "the paid collaboration service stays in a separate
  private repository".
- WORK.md `paid-tier-definition`: "sell reviewing and governing agent output
  across a team, not viewing a map"; seat norms $6-15 team, $25-45 business.

### 6.2 Where the line falls

| Open, MPL, this repository | Private, `collab-service` |
|---|---|
| `ConversationService`, event log, attention center (desktop) | Accounts, organizations, members, roles, SSO/SCIM |
| Remote protocol and crypto (`src/shared/remote`) | Org relay features: shared machines, routing approvals to reviewers |
| Remote gateway, pairing, device grants | Team inbox across members' machines, handoff, presence, comments |
| The mobile app (iOS, later Android) | Policy engine (who may approve what, from where; two-person rules) |
| Relay core + self-host package (Node/Docker) | Audit log service, retention, export |
| Hosted relay and push for personal use (free) | Hosted agents (cloud hosts), billing, admin console |

Why open-source the app and the relay:

- **Remote control of your own machine is free everywhere else.** The Claude app,
  ChatGPT app and Happy cost nothing for it. A closed or paid personal tier loses to
  them; a free, open, end-to-end encrypted one is a reason to choose Ambio.
- **Trust is verifiable.** An end-to-end claim from a closed client is a promise;
  from an open one it is a fact anyone can check.
- **Reputation.** A polished React Native app, a Noise-based protocol and a
  Cloudflare relay, all public, is strong portfolio work beside the Go daemon and
  the Electron app.
- **The CLA keeps options open.** Relicensing or commercial terms stay possible
  (CLA §2).

What teams pay for is collaboration and governance, where the mobile app is the
surface: "your teammate's agent wants to run the migration; approve?"
(§10.3).

### 6.3 Does the free hosted relay cost anything?

It costs almost nothing, by design. With Cloudflare's published Durable Objects
pricing (2026-11): incoming WebSocket messages bill at 20:1 as requests,
outgoing and pings are free, and a hibernated object bills no duration. A heavy
user streaming about 6,000 frames a day from the computer is about 300 billed
requests a day, roughly 10,000 a month. The paid plan includes 1 million a month,
then $0.15 per million, so about 100 heavy users fit in the included amount and
each one after costs about $0.0015 a month. APNs is free. The real costs are the
$5/month Workers minimum, a domain, and abuse prevention (§8.6). The gateway
streams only while a device is subscribed (§7.5), which keeps this true.

### 6.4 App Store rules that touch the business

These come from a summary of Apple's guidelines, not their verbatim text.
**Check the live page before relying on them.**

- **4.2.7 Remote Desktop Clients**, as summarized, requires a user-owned host and
  LAN-only connections. Anthropic, OpenAI, Cursor and Happy all ship relay-based
  apps, which suggests a native client with its own interface is not judged as a
  remote desktop client. Mitigations: a native interface that does not mirror the
  desktop; pairing started from the host (matching 4.2.7(c)); no purchasing
  inside the app. Raise it in App Review notes on first submission.
- **2.5.2:** the app must not download or execute code that changes its features.
  It never does; code runs on the user's computer.
- **3.1.1 / 3.1.3:** personal remote is free, so there is no In-App Purchase issue.
  For the teams tier, sell to organizations on the web (3.1.3(c) enterprise
  services) and keep the app a companion with no purchase interface, or offer the
  same subscription through In-App Purchase (3.1.3(b)). Get the legal review WORK.md
  already lists (`cla-legal-review`) to cover this too.
- **4.8 Login services:** if the app ever offers third-party sign-in (GitHub, Google)
  for teams, it must also offer Sign in with Apple or an equivalent. Personal
  pairing has no login, so this does not apply until teams.
- **Export compliance:** the app uses standard encryption beyond HTTPS. Answer
  App Store Connect's encryption questions accordingly (mass-market,
  self-classification); confirm the current filing requirements at submission.

---

## 7. Architecture

### 7.1 Principles

1. **The desktop is the source of truth; devices are replicas.** A phone shows
   what the computer says, cached and marked with its age when offline. It never
   holds state the computer lacks.
2. **One service, two transports.** The desktop renderer and the phone use the
   same typed commands and events. The renderer over IPC, the phone over an
   encrypted session. Behaviour cannot drift between them, because there is one
   implementation.
3. **archd stays loopback.** Its threat model (token file, loopback host check)
   is right for a local daemon. Remote reach goes through Electron main, which
   already proxies everything a conversation needs.
4. **Transport-agnostic security.** The same end-to-end session runs over LAN,
   Tailscale or the relay. The relay is a dumb, content-blind pipe.
5. **Every mutation is idempotent** (client request ids) **and attributed** (a
   principal).
6. **Personal and team share one model.** A device grant today is a team role
   tomorrow.

### 7.2 The pieces

```mermaid
flowchart LR
  subgraph Computer["Max's computer"]
    R[Renderer] -- IPC --> CS
    subgraph Main["Electron main"]
      CS[ConversationService]
      EL[(Event log)]
      AC[AttentionCenter]
      GW[RemoteGateway]
      HL[HostLifecycle]
      CS --> EL
      CS --> AC
      GW --> CS
      GW --> AC
    end
    CS --> DR[DeliveryRunner]
    CS --> CH[AgentChat]
    CS --> TE[TeamEngine]
    CS -- HTTP loopback --> A[archd]
  end
  GW -- E2E over LAN or Tailscale --> P[iPhone app]
  GW -- outbound WSS, E2E frames --> RL[Relay: Worker + Durable Object]
  RL -- E2E frames --> P
  RL -- APNs: encrypted payload --> P
```

### 7.3 `ConversationService` (Electron main)

It owns every conversation of every client:

- **Identity.** A conversation id is today's thread id for CLI and work-order
  threads, `chat:<id>` for Ambio chat (already the team engine's convention).
- **Commands.** `create`, `send`, `steer`, `stop`, `queue.add/edit/remove/reorder`,
  `rename`, `markRead`, `delete`, `retry`. `send` contains what
  `SendToAgentDialog` does today: post the work order (`/api/canvas/send`, with
  selection, sheet, attachments and mode), then `deliver()` with agent, model,
  thinking, access, worktree, command and team. Or `AgentChat.send` for chat.
  `TeamHost.startTurn` becomes a call to it.
- **The queue,** persisted in `~/.ambio/conversations/queue.json`, dispatched in
  main when the conversation's root is idle. It is the same rule as today's
  effect, now independent of any window.
- **Preferences** moved from renderer `localStorage` into
  `~/.ambio/agent-preferences.json`: remembered agent, model, thinking and access
  per project and per agent; the person's conversation names; read watermarks per
  principal. A one-time migration imports the renderer's values on first launch.
- **Events.** Normalizes `DeliveryEvent`s and `ChatSnapshot` changes into one
  `TurnEvent` stream per conversation (§14.2), appended to the event log, and
  publishes them to subscribers (IPC and gateway).

The renderer becomes a view: it subscribes to events instead of polling, sends
commands instead of composing turns, and keeps only presentation state (open
panel, scroll, drafts).

### 7.4 The event log

- **One append-only log per conversation,** `~/.ambio/conversations/<workspace>/<id>.events.jsonl`,
  with a monotonic `seq`. Existing per-run `events.jsonl` files and chat history
  are adapters feeding it, not deleted; old conversations are imported lazily the
  first time they are opened.
- **Upsert semantics** by item id, matching what `DeliveryRunner.events()` already
  does. Live text is sent as `item.append` deltas, coalesced to 250 ms as the
  runner already flushes, and settled by a final `item.upsert`.
- **Snapshots:** `open(conversation, fromSeq?)` returns a folded snapshot at
  `seq N` plus the tail. A client that knows `seq` asks for "everything after N".
  Reconnects never lose or duplicate an event.
- **A per-host feed** (conversation list changes, attention items) with its own
  `seq`, so the inbox updates without opening every conversation.
- Retention follows change history's 30 days for full detail. The final answer and
  turn metadata are kept as long as the conversation.

### 7.5 `AttentionCenter` (Electron main)

It is the single source of "something wants the person":

- **Inputs:**
  - `DeliveryRunner.askPermission`: main is the asker, so it knows the moment a
    CLI permission or question opens, with no polling and no new archd broadcast.
  - `AgentChat` approvals and questions.
  - Turn end, failure, sign-in required, usage wait and resume, team task done,
    proposal submitted.
- **Outputs:**
  - Desktop notifications for **every** client, replacing the renderer-only
    `notify`.
  - The badge.
  - Gateway events.
  - Push to devices that are not connected.
  - Live Activity updates.
- **Ranking** reuses `src/shared/interruptions.ts`'s rule (decision > failure >
  invitation > progress > notice).
- **Answering** from anywhere goes through the same calls the desktop uses
  (`/api/agent/permission/decide`, `AgentChat.approve/answer`) with the
  principal recorded. The first answer wins; later ones get "already answered by
  the desktop".

Optional follow-up: archd broadcasts `agent:permission` on its WebSocket so the
renderer can stop polling `GET /api/agent/permission`. Not needed for mobile.

### 7.6 Remote attendance and approval waits

Today an unanswered permission is refused after about 115 s and a question after
600 s. That is right when the person is at the desk and wrong when their phone
just buzzed. Proposal:

- A setting, *Wait for my answer when I'm away*, with values 2 min (today),
  15 min, 1 hour. It applies only when at least one device with the `approve`
  grant is paired and push delivery to it succeeded.
- No answer is still a no. Time never turns into a yes.
- Per-client verification is needed (WORK item): Ambio holds the wait for the
  Claude Agent SDK's `canUseTool`, Codex App Server approvals and ACP permission
  requests, but each client may have its own timeout or keep-alive behaviour.

### 7.7 `RemoteGateway` (Electron main)

- **Listeners** exist only while remote access is on:
  - (a) a WebSocket listener bound to LAN and Tailscale interfaces only, never
    `0.0.0.0` on a public interface, advertised over Bonjour (`_ambio._tcp`);
  - (b) one outbound WebSocket to the relay.
- **The Noise session layer** sits on top of either (§8.2). After the handshake,
  every frame is a protocol message (§14.1).
- **Authorization:** each op checks the device's grants and maximum access level
  before it reaches the service. Grants are enforced here, never trusted from the
  phone.
- **Flow control:**
  - Stream only to subscribed devices.
  - Cap frame size (for example 256 KB) and chunk large payloads (file versions,
    attachments).
  - Compress before encrypting.
  - Rate-limit mutations per device.
- **Capabilities** are negotiated at hello: protocol version, feature flags,
  and per-client abilities (steer, access levels, thinking). Older apps degrade;
  newer apps hide what the desktop cannot do.
- **Audit:** every mutation is recorded with its principal in the existing
  agent activity record (`agent:action` style) and the turn's history.

### 7.8 `HostLifecycle`

- **Keep running:** when remote access is on (or agents are working), closing the
  window hides it to the tray instead of quitting, on all platforms. The tray menu
  shows "Remote access on, 2 devices" and offers Quit, which still stops agents
  as today.
- **Keep awake:** `powerSaveBlocker.start('prevent-app-suspension')` while a turn
  runs or a device is connected. Display sleep is allowed.
- **Launch at login,** optional and off by default.
- **Honest limits** in the app: a sleeping laptop is offline. macOS lid-closed
  needs power and a display, as Codex documents for its own remote. Wake-on-LAN
  from a device that stays on is parked.

### 7.9 Transport

| | Direct (LAN or Tailscale) | Relay |
|---|---|---|
| When | Phase 2, and always tried first | Phase 4, fallback and away from home |
| Reach | Same network, or the user's tailnet | Anywhere; no inbound ports; works behind NAT and corporate firewalls |
| Discovery | Bonjour; QR carries hints; Tailscale MagicDNS names work | Relay URL in the QR |
| iOS | Needs `NSLocalNetworkUsageDescription` and `NSBonjourServices`; the system shows a local-network prompt | Plain outbound WSS |
| Security | Same Noise session | Same Noise session; the relay sees only routing metadata |

The app tries direct first, falls back to the relay, and migrates when the network
changes (Wi-Fi to cellular), resuming from the last `seq`. WebRTC peer-to-peer is
not planned; the relay's cost does not justify it.

### 7.10 The relay

- **Core:** a small TypeScript package (`relay/`) with two adapters: Cloudflare
  Worker + one Durable Object per host ("host room") using WebSocket Hibernation,
  and a Node/`ws` server for self-hosting (Docker image).
- **The host room:**
  - Accepts the host's socket (challenge signed with the host's relay key) and the
    socket of each device the host registered (its key list is pushed signed by
    the host).
  - Forwards opaque frames between them.
  - Tracks host online state and last-seen.
  - Holds **no content and no history.** The computer's event log is the
    history, and phones resync from it.
- **Push:** the host sends `push(deviceId, ciphertext, collapseId, priority)`; the
  relay holds the device's APNs token and the APNs `.p8` key, and sends.
- **Abuse:**
  - Rate limits per host key and per IP.
  - Frame and connection caps.
  - Anonymous host registration with proof of work, or tied to an account once
    accounts exist (D4).
- **Live Activity pushes** go through the relay to APNs as well (§8.5).

---

## 8. Security and privacy

### 8.1 Threat model

| Threat | Defence |
|---|---|
| Lost or stolen phone | App lock with Face ID; per-device grants; revoke from the desktop, which drops the key and tells the relay |
| Relay operator or breach | End-to-end encryption; relay holds no content or history; routing metadata only |
| Network attacker | Noise sessions with mutual authentication and forward secrecy |
| Replayed or duplicated commands | Noise nonces; request ids make mutations idempotent |
| Pairing interception | One-time secret in the QR, 5-minute expiry, mixed into the handshake as a PSK; approval on the desktop |
| Prompt injection in transcripts | The app renders Markdown safely: no HTML, no scripts, links shown before opening; tool output is plain text |
| A phone launching risky work | Grants cap the access level a device may start (for example, no *Full access* from phones by default) |
| Push content leaking to Apple | Notification payloads encrypted; decrypted on the phone by a Notification Service Extension |
| Compromised computer | Out of scope: it already runs the agents |

### 8.2 Keys and handshakes

- **Host identity:** an X25519 static key for Noise and an Ed25519 key for relay
  authentication. Generated once and stored with `safeStorage` (OS keychain),
  like ChatGPT credentials today.
- **Device identity:** an X25519 static key in the iOS Keychain with
  `ThisDeviceOnly` accessibility (never synced to iCloud). The Secure Enclave
  supports only P-256, so it is not used for the Noise key. Biometric gating is an
  app-level `LocalAuthentication` check before sensitive operations (§8.4).
- **Pairing:** `Noise_XXpsk3_25519_ChaChaPoly_BLAKE2b`, with the QR's one-time
  secret as the PSK. Both sides learn and authenticate each other's static key.
  The desktop then shows "Max's iPhone wants access" with the grants to give,
  and stores the device record (§14.3).
- **Sessions:** `Noise_IK_25519_ChaChaPoly_BLAKE2b`. The phone knows the host key;
  the host checks the device key against its list. A new session gives forward
  secrecy; rekey after a set number of messages or time.
- **Libraries, not hand-rolled crypto:** libsodium on both sides
  (`libsodium-wrappers` in Electron main, `react-native-libsodium` on iOS, which
  mirrors its API) so one shared TypeScript Noise implementation runs on both.
  That implementation must pass the Noise test vectors (cacophony). An external
  review is required before the teams launch.

### 8.3 Grants

| Grant | Allows |
|---|---|
| `read` | Machines, projects, conversations, transcripts, history, map outline |
| `converse` | New conversations and follow-ups, `/plan`, steer, queue, stop |
| `build` | Turns that change code (and the maximum access level, below) |
| `approve` | Answer permission cards and questions |
| `git` | Commit, push, sync, finish or discard a worktree |

Plus `maxAccess` (an `AgentAccess` level, default `auto`) and per-grant
"require Face ID" (default on for `build`, `approve`, `git`). Pairing defaults to
read + converse + approve, with build and git ticked on the approval screen when
wanted. Teams turn these into roles and policies (§10).

### 8.4 On the phone

- App lock after inactivity (Face ID).
- The cache is an encrypted SQLite database protected by iOS Data Protection
  (`Complete`); clearing a host wipes its cache.
- Notification previews show content only if the person allows it (iOS
  setting plus an Ambio setting).
- Sensitive screens can be hidden in the app switcher.

### 8.5 Push and Live Activities

- **Alert notifications** carry an encrypted payload with `mutable-content`. The
  Notification Service Extension decrypts it with a key shared through an App
  Group Keychain item, and shows "Codex finished in Helios: Fix the login race".
  If decryption fails it shows "Ambio needs your attention".
- **Actionable notifications:** Approve / Deny (with `authenticationRequired`).
  The app wakes in the background, opens a session through the relay and
  answers. iOS gives the app roughly 30 s, so the handshake and decision must be
  quick.
- **Live Activities cannot be decrypted on the phone:** their content state goes
  from APNs straight to the system, with no extension in between. So their content
  is visible to Apple in transit. Policy: Live Activities show the agent client,
  the state and the elapsed time only. Project and conversation names appear only if
  the person opts in, with that trade-off explained. Updates are coalesced to state
  changes and about one a minute, to stay inside Apple's undisclosed budget.

### 8.6 PRIVACY.md and DECISIONS

Remote access is opt-in and off by default. When it is on and the relay is used,
encrypted content does leave the machine, and the promise must be restated
truthfully. Draft wording for PRIVACY.md:

> **Remote access (optional, off by default).** When you pair a phone, Ambio on
> your computer talks to it directly on your network or through Ambio's relay.
> Everything is end-to-end encrypted with keys created on your devices: the relay
> and Apple's push service cannot read your code, file names, paths, project names
> or conversations. The relay sees which of your devices talk to which computer,
> when, and how much. It stores no content and no history. You can host the relay
> yourself. Live Activities on the lock screen show only the agent and its state
> unless you choose to include names.

The mobile app keeps the desktop's rule: **no usage analytics.** Crash reports are
opt-in. This needs a DECISIONS row (D2).

---

## 9. The mobile app

### 9.1 Stack (recommended, D3)

| Concern | Choice | Why |
|---|---|---|
| Framework | Expo SDK (58 at the time of writing) + React Native + TypeScript | Max builds on Windows: EAS builds iOS on Expo's macOS servers. Shares TypeScript contracts with the desktop. Android for little extra |
| Navigation | expo-router | File-based, deep links (`ambio://conversation/...`) for notifications |
| State | zustand | Same as the desktop renderer |
| Cache | SQLite (expo-sqlite or op-sqlite with SQLCipher) per host | Offline reading, fast inbox |
| Crypto | react-native-libsodium | Same API as the desktop's libsodium |
| Secrets | expo-secure-store (Keychain, `ThisDeviceOnly`) | |
| QR | expo-camera | |
| Biometrics | expo-local-authentication | |
| Push | expo-notifications + a native Notification Service Extension target | The extension decrypts payloads |
| Live Activities, widgets | `expo-widgets` (documented for iOS Live Activities in SDK 58) | Fall back to `@bacons/apple-targets` if needed |
| Markdown | A renderer sharing parsing rules with `AgentMessageContent` (map links, no HTML) | One set of rules for both |
| Diffs | Virtualized list; syntax colour via shared grammars where cheap | |

A native Swift app is the alternative. It is better for Live Activities, widgets
and Watch, but it needs a Mac and shares no code. Expo with a few small Swift
targets gets most of both.

### 9.2 Where it lives

`mobile/` in this repository (D5):

- It imports `src/shared/**` modules through Metro `watchFolders` and TS paths.
- A test enforces that every shared module the app imports is portable: no
  `node:` imports, no DOM, no Electron.
- `src/shared/remote/` holds the protocol types, validators, Noise and the
  event-folding reducer. Desktop and phone fold events with the same code, so
  the same log produces the same transcript on both.

### 9.3 Screens

1. **Pair:** scan the QR shown in the desktop's Settings → Devices; wait for desktop approval.
2. **Inbox:** all conversations across machines and projects, filtered by
   *Needs you*, *Working*, *Recent*; machine status chips.
3. **Conversation:** the transcript, the composer (agent, model and access chosen
   in one control, like `AgentSetupMenu`), steer and queue, stop, attention cards inline.
4. **Turn review:** architecture summary, files, diff viewer, accept or ask for revisions.
5. **Proposals:** list review with per-system decisions and finalize.
6. **Machine:** projects, agents and their readiness, usage, resume queue,
   remote settings, revoke this device.
7. **Settings:** notifications, previews, Face ID rules, cache, about, licences.

iPad gets a three-column layout (inbox, conversation, review) in Phase 6.

### 9.4 Testing

- **Shared:** protocol validators, event-folding, Noise against test vectors. These
  run in the existing `npm run test:renderer` suite.
- **Desktop:** a Node "phone" client drives the real gateway over loopback and an
  in-process relay. It covers pairing, send, steer, approve, stop, reconnect
  mid-stream, duplicate sends, revoked device, and grant refusals. It runs in
  CI on Linux, macOS and Windows, like `test:mcp`.
- **Chaos:** a test proxy drops, delays and reorders frames. The folded
  transcript must equal the desktop's.
- **App:** Jest for logic. UI flows with Maestro on EAS cloud simulators, which
  need no Mac. A TestFlight build for each release candidate.
- **Security gate:** `/security-review` on every remote phase, and an external
  review before teams.

---

## 10. Teams: how remote sessions become the paid product

Private repository; not before launch (`collab-service` stays ⏸ until Max
starts it). This section exists so that Phases 1-6 do not paint teams into a
corner.

### 10.1 What carries over unchanged

- The **protocol** and the **ConversationService**: a teammate is another
  principal, not a new kind of client.
- **Grants** become **roles** (viewer, collaborator, reviewer, admin) with the same
  checks in the gateway, plus policy from the organization.
- The **attention center** routes to people, not just devices.
- The **relay** gains org rooms.

### 10.2 What teams add

- **Accounts:** OIDC sign-in (GitHub, Google, plus Sign in with Apple for iOS
  rules), then SSO/SCIM for business. Personal pairing keeps working without an
  account.
- **Organizations, members, machines:** a machine joins an org only by its
  owner's action on that machine, and leaves the same way.
- **Group encryption:** the host encrypts each session's content key to every
  authorized member device (sender keys). MLS (RFC 9420) is the later
  option if groups get large.

### 10.3 What teams pay for (feeds `paid-tier-definition`)

- **Shared visibility:** a team inbox of agent sessions on machines the owner
  shared with the org.
- **Approval routing and policy:** "Build turns in `payments/` need a reviewer";
  "no Full access from phones"; two-person approval for migrations. A reviewer
  approves from their phone.
- **Review queue across the team:** each agent turn's architectural claims and
  diffs, with comments and accept or revise, from any device.
- **Handoff:** pass a running conversation to a teammate with its history.
- **Audit:** who approved what, from which device, kept and exportable.
- **Shared maps and rules, drift checks in CI.** These connect to `committed-maps`
  and the rules work.
- **Hosted agents:** a cloud host that is the same `ConversationService` running
  headless (§10.5).

### 10.4 The privacy decision teams force (D8)

Live sessions can stay end-to-end encrypted in teams. Server-side features cannot
read end-to-end content: search across the org, dashboards, drift checks in CI,
audit of content. Choose per feature:

- (a) **End-to-end everything.** Server features limited to metadata.
- (b) **Hybrid.** Live sessions end-to-end; artifacts the org explicitly shares
  (review records, comments, maps, audit) stored server-side, encrypted at rest
  under the org's control.
- (c) **Server-readable.**

Recommendation: (b), stated plainly in a separate teams privacy policy.

### 10.5 Hosted agents: the long lever

Once `ConversationService`, `AttentionCenter` and `RemoteGateway` depend on
interfaces rather than Electron (`safeStorage`, `Notification`,
`powerSaveBlocker`, `BrowserWindow`), a headless "Ambio host" can run in a
container: archd plus the service plus the gateway, no window. That is the
same product for "my laptop is asleep", for team runners, and for CI. Phase 1
should keep Electron behind small interfaces to leave this door open; nothing
more is built for it now.

---

## 11. Roadmap

Each phase ends with something usable and a "Done when". Effort is a rough
estimate for Max working with agents. Lanes that touch different files can run in
parallel sessions (WORK.md rules); `electron/main.ts` is the hot spot, so desktop
items that edit it go one at a time.

### Phase 0: decisions and accounts (days)

- Decide D1-D7 (§12). Record DECISIONS rows; update PRIVACY.md wording before
  any relay ships.
- 👤 Apple Developer Program (already `apple-developer`), an Expo account, a
  Cloudflare account, a relay domain, an APNs key.

### Phase 1: desktop foundations (2-3 weeks; valuable with no phone)

1. `agent-preferences-in-main`: remembered agent, model, thinking, access, the
   person's conversation names and read watermarks move to main, with a one-time
   import.
2. `conversation-service` with `agent-run-event-contract`: the service,
   normalized `TurnEvent`s, the per-conversation log with `seq`, the per-host
   feed; the renderer subscribes instead of polling; `TeamHost.startTurn` uses it.
3. `message-queue-in-main`: the queue and its dispatch.
4. `attention-center`: notifications for every client from main; badge.
5. `keep-running-for-agents`: hide to tray while agents work or remote access is
   on; keep awake while a turn runs.

**Done when:** the desktop runs entirely on the service and events with no
behaviour change in the existing journeys. A queued message dispatches with the
panel closed. A Codex run that finishes while Ambio is in the background raises a
notification. Closing the window on Windows leaves a running turn running. All
`AGENTS.md` checks pass.

### Phase 2: protocol, gateway and pairing, direct only (1-2 weeks)

- `remote-protocol`: `src/shared/remote/` with types, validators, version and
  capabilities, Noise with test vectors, and the shared event reducer.
- `remote-gateway`: LAN/Tailscale listener, Bonjour, pairing (QR in Settings →
  Devices), device list with grants, revoke, audit, the remote-access switch and
  tray state.
- A Node reference client and the CI journey (§9.4).

**Done when:** the Node client in CI pairs, starts an Ambio chat turn and a Claude
Code turn, streams them, steers, answers a permission, stops, reconnects
mid-turn without loss or duplication, and is refused after revocation, on all
three operating systems.

### Phase 3: iOS app MVP, direct (2-3 weeks)

- `mobile-app-mvp`: the Expo project in `mobile/`, Tier 1 (§5.1) except push;
  EAS development builds; TestFlight internal.

**Done when:** on his home network, Max starts a Build from his phone on a real
project, approves a permission, steers it, and reads the answer, and the desktop
shows the same conversation attributed to the phone.

### Phase 4: relay and push (1-2 weeks)

- `remote-relay`: the relay core with Cloudflare and Node adapters, deployment,
  self-host docs, abuse limits.
- `remote-push`: APNs through the relay, the Notification Service Extension,
  actionable Approve/Deny, the remote-attendance wait (§7.6) with its per-client
  verification.

**Done when:** on cellular with the computer at home, a turn finishing produces a
readable notification, Approve from the lock screen unblocks a waiting agent, and
the relay's stored data contains no content (checked by inspecting its storage).

### Phase 5: judging the work (2 weeks)

- `mobile-review`: Tier 2 (§5.2): architecture summary, Review Changes, diffs,
  proposals, sheet approvals, accept or revise, Git actions, attachments.

**Done when:** a proposal from a mapping or `/plan` turn is approved entirely from
the phone and lands on the Floor, and a worktree run is reviewed and finished from
the phone.

### Phase 6: ambient iOS, iPad and Android (2-3 weeks)

- `mobile-ambient`: Live Activities, widgets, App Intents, the share extension.
- `mobile-ipad-android`: the iPad layout; the Android build with FCM through the
  relay.

### Phase 7: public launch of remote (1 week plus App Review)

- `mobile-app-store-launch`: privacy labels, export compliance, App Review notes
  (4.2.7), a support page; announce with the desktop release that turns the
  feature on.

### Phase 8 and later: teams (private repository)

Accounts → orgs and shared machines → approval routing and policy → team inbox
and review queue → audit → billing → hosted hosts. Starts when Max un-parks
`collab-service`.

### Parallel lanes

| Lane | Files | Can run beside |
|---|---|---|
| Desktop service (Phase 1 items 1-5) | `electron/main.ts`, `electron/*`, renderer agent panel | Protocol, relay, app shell |
| Protocol and crypto | new `src/shared/remote/` | Everything |
| Relay | new `relay/` | Everything |
| App shell and design | new `mobile/` | Everything (stubs until Phase 2) |

---

## 12. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| D1 | Transport: direct only, relay only, or both | Both: direct first, relay fallback, same end-to-end session |
| D2 | Ambio's first hosted service, and the privacy wording | Accept, opt-in and off by default, content-blind relay, PRIVACY.md text in §8.6, no analytics |
| D3 | App stack | Expo + React Native + TypeScript with small native targets |
| D4 | Hosted relay access | Free for personal use without an account; proof-of-work registration and rate limits; accounts only for teams |
| D5 | Where the app's code lives, and its licence | `mobile/` in this repository, MPL, like the desktop |
| D6 | Default phone permissions | Pairing grants read + converse + approve; build and git opt-in at pairing; `maxAccess` auto; Face ID for build, approve, git |
| D7 | Approval wait when away | The *Wait for my answer when I'm away* setting (2 min / 15 min / 1 h), only with a reachable approving device; no answer is still a no |
| D8 | Teams encryption model | Hybrid (§10.4); decide when teams starts |
| D9 | A map viewer on the phone | Not before Phase 6; choose between DOM-component reuse and a native renderer by measuring on Kohler |
| D10 | Lock-screen and Live Activity content | Agent and state only by default; names opt-in |

---

## 13. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Phase 1 refactor of `main.ts` and the agent panel breaks existing journeys | Medium | High | Move one responsibility at a time behind the service; keep the renderer's tests green at each step; e2e journeys before and after |
| Clients' own approval timeouts defeat long waits | Medium | Medium | Measure per client (§7.6); show "this agent stops waiting after N" in the card |
| App Review treats the app as a remote desktop client (4.2.7) | Low-Medium | High | Native interface, host-initiated pairing, no purchases, precedent, clear review notes |
| Expo native targets (NSE, Live Activities) are painful without a Mac | Medium | Medium | `expo-widgets` first; EAS cloud builds; borrow a Mac or use a cloud Mac for the hardest day |
| Crypto mistakes | Low | Very high | libsodium + Noise + test vectors + external review; no custom primitives |
| A phone action does something irreversible by mistake | Medium | High | Grants, Face ID, confirmations on Git actions, idempotent request ids |
| Desktop and phone versions drift | High | Medium | Capability negotiation, version gate with a clear "update Ambio on your computer" message |
| Commodity perception ("Claude's app already does this") | High | Medium | Lead with one inbox for every agent and architecture review, not "remote control" |
| Relay abuse | Medium | Medium | Rate limits, proof of work, frame caps, kill switch per host key |
| Live Activity content visible to Apple | Certain (by design) | Low-Medium | Minimal content by default; opt-in names |

---

## 14. Appendix: draft contracts

Drafts to start from, not final APIs.

### 14.1 Frames

```ts
// src/shared/remote/protocol.ts
export const PROTOCOL_VERSION = 1

export type ClientFrame =
  | { t: 'hello'; v: number; app: string; capabilities: string[] }
  | { t: 'req'; id: string; op: Op; args: unknown }          // id doubles as the idempotency key
  | { t: 'sub'; stream: StreamRef; fromSeq?: number }
  | { t: 'unsub'; stream: StreamRef }

export type HostFrame =
  | { t: 'welcome'; v: number; host: HostInfo; grants: DeviceGrants; capabilities: string[] }
  | { t: 'res'; id: string; ok: true; result: unknown }
  | { t: 'res'; id: string; ok: false; error: { code: ErrorCode; message: string } }
  | { t: 'snapshot'; stream: StreamRef; seq: number; state: unknown }
  | { t: 'event'; stream: StreamRef; seq: number; event: unknown }

export type StreamRef = { kind: 'feed' } | { kind: 'conversation'; workspaceId: string; conversationId: string }

export type Op =
  | 'projects.list' | 'agents.list' | 'usage.get'
  | 'conversation.create' | 'turn.send' | 'turn.steer' | 'turn.stop'
  | 'queue.add' | 'queue.update' | 'queue.remove'
  | 'conversation.rename' | 'conversation.markRead'
  | 'attention.decide' | 'attention.answer'
  | 'resume.now' | 'resume.cancel'
  | 'history.list' | 'history.files' | 'history.versions'
  | 'proposals.list' | 'proposals.get' | 'proposals.decide' | 'proposals.finalize'
  | 'checkouts.status' | 'checkouts.commit' | 'checkouts.sync' | 'checkouts.finish'
  | 'attachments.put'

export type ErrorCode = 'forbidden' | 'not-found' | 'conflict' | 'unavailable' | 'invalid' | 'version' | 'rate-limited'
```

### 14.2 Turn events

```ts
// src/shared/remote/events.ts (the shape agent-run-event-contract settles)
export type TurnItem = {
  id: string
  kind: 'text' | 'thinking' | 'tool' | 'error' | 'sent'
  text: string
  live?: boolean
  tool?: { name: string; target?: string; input?: string; output?: string; diff?: string; exitCode?: number | null; status?: string }
  fileTargets?: AgentFileTarget[]
  failure?: AgentFailure
}

export type TurnEvent =
  | { kind: 'turn.started'; turnId: string; at: number; by: Principal
      request: { text: string; mode: 'propose' | 'build' | 'ask'; attachments: AttachmentRef[] }
      client: string; model?: string; thinking?: string; access?: AgentAccess; where?: 'here' | 'worktree' }
  | { kind: 'item.upsert'; turnId: string; item: TurnItem }
  | { kind: 'item.append'; turnId: string; itemId: string; text: string }
  | { kind: 'attention.opened'; attention: Attention }
  | { kind: 'attention.closed'; id: string; outcome: 'allowed' | 'denied' | 'answered' | 'expired' | 'cancelled'; by?: Principal }
  | { kind: 'turn.ended'; turnId: string; at: number; outcome: DeliveryRun['state']; answer?: string; failure?: AgentFailure; usage?: DeliveryUsage; historyId?: string }
  | { kind: 'conversation.updated'; patch: Partial<ConversationSummary> }

export interface Attention {
  id: string
  kind: 'permission' | 'question' | 'finished' | 'failed' | 'usage-wait' | 'sign-in' | 'proposal' | 'team-task'
  workspaceId: string; conversationId?: string
  title: string; detail?: string
  questions?: AgentQuestion[]
  askedAt: number; expiresAt?: number
}
```

### 14.3 Device record and QR

```ts
export interface DeviceRecord {
  id: string                 // hash of the device's static public key
  name: string               // "Max's iPhone", editable on the desktop
  publicKey: string          // X25519, base64url
  grants: { read: true; converse: boolean; build: boolean; approve: boolean; git: boolean; maxAccess: AgentAccess; faceId: Array<'build' | 'approve' | 'git'> }
  pushToken?: string         // held by the relay, mirrored here for revocation
  pairedAt: number; lastSeenAt?: number; revokedAt?: number
}

// QR payload, never logged:
// ambio://pair?v=1&h=<hostId>&k=<host X25519 pub>&s=<32-byte one-time secret>&e=<expiry>&r=<relay url>&n=<host name>
```

### 14.4 Principal

```ts
export type Principal =
  | { kind: 'desktop' }
  | { kind: 'device'; deviceId: string; name: string }
  | { kind: 'member'; userId: string; deviceId: string; name: string }   // teams
  | { kind: 'agent'; client: string }                                     // e.g. a team lead
```

### 14.5 New modules

| Path | What |
|---|---|
| `electron/conversations/conversationService.ts` | Commands, queue, preferences, adapters |
| `electron/conversations/eventLog.ts` | Per-conversation and feed logs |
| `electron/conversations/attention.ts` | Attention center, notifications |
| `electron/remote/gateway.ts`, `electron/remote/pairing.ts`, `electron/remote/devices.ts`, `electron/remote/relayLink.ts` | Gateway |
| `electron/hostLifecycle.ts` | Tray, keep awake |
| `src/shared/remote/*` | Protocol, events, reducer, Noise, validators |
| `src/renderer/screens/Devices.tsx` | Settings → Devices (pair, grants, revoke) |
| `relay/` | Relay core, Cloudflare and Node adapters |
| `mobile/` | The Expo app |

---

## 15. Sources

Read on 2026-12-04. Third-party descriptions are marked as such in §3; the
Apple guideline text was summarized, not quoted, and must be checked.

- Claude Code Remote Control:
  [cybersecuritynews.com](https://cybersecuritynews.com/claude-code-remote-control-from-phone/),
  [caprock.dev guide](https://caprock.dev/guides/claude-code-on-your-phone/),
  [tryupskill.app deep dive](https://tryupskill.app/blog/claude-code-remote-control-interview-guide)
- Codex remote connections: [learn.chatgpt.com/docs/remote-connections](https://learn.chatgpt.com/docs/remote-connections),
  [Codex on mobile](https://learn.chatgpt.com/docs/mobile)
- Cursor: [Cursor for iOS docs](https://cursor.com/docs/cloud-agent/mobile),
  [Remote Control forum thread](https://forum.cursor.com/t/remote-control-for-local-cursor-desktop-sessions-from-mobile/161296)
- Happy: [github.com/slopus/happy](https://github.com/slopus/happy) and its PRIVACY.md
- Happier: [github.com/happier-dev/happier](https://github.com/happier-dev/happier),
  [docs.happier.dev/security/encryption](https://docs.happier.dev/security/encryption)
- Remodex: [github.com/Emanuele-web04/remodex](https://github.com/Emanuele-web04/remodex)
- Apple: [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/),
  [ActivityKit push notifications](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications)
- Cloudflare: [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/),
  [WebSockets and hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- Expo: [expo-widgets](https://docs.expo.dev/versions/latest/sdk/widgets/),
  [EAS Build](https://docs.expo.dev/build/introduction/),
  [working without a Mac](https://docs.expo.dev/eas/simulators/how-to/work-without-a-mac/)
- Noise Protocol Framework: [noiseprotocol.org](https://noiseprotocol.org/noise.html)
