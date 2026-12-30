# Decisions

Status: living record. Every product, business and engineering decision, with
the date and the reasoning, so nobody (human or agent) re-litigates a settled
question or quietly reverses one. Open work lives in [../WORK.md](../WORK.md);
what the product is lives in [PRODUCT.md](PRODUCT.md).

Add a row to §1 whenever a decision is made. If a decision is reversed, keep the
old row and add a new one that says so.

Legend: ✅ done · 🚧 in progress · ⬜ not started · ❓ needs a decision

---

## 1. Decisions

| Date | Decision |
|---|---|
| 2026-12-29 | **Agents finish the sheets they built (Max: "while they do actually get built, they never get resolved by the agent").** `edit_sheet` `resolve` is back in the agents' tool and part of building a sheet: it works only when everything on the sheet is built and approved, and the person can restore the sheet. Reverses leaving it to the person (2026-11-19). |
| 2026-12-29 | **Notifications belong to the window, never to the map (Max: "you can have a session open and completely close the map now… having notifications fully based on the map is a horrible idea").** One lane, over every panel and every screen; it sits over the map only while the map has room for it. An agent's question goes from its pointer to the lane when the map is too narrow or closed. |
| 2026-12-29 | **A plan can be approved all at once, or by saying yes in the conversation (Max: "there's no approve all button"; "I also can't just tell it in the chat that I've approved it").** Approve all decides everything that waits on a sheet, together or not at all. An agent records a yes with `edit_sheet` `approve`, which needs the person's words and journals them. Replaces approval only through the sheet, never through an agent tool. |
| 2026-12-29 | **An agent's question to the person is always a card.** One that blocks it is asked with `screen` `ask` too, and its turn ends; the answer starts the next. Replaces asking blocking questions only in the reply, where Max missed them. |
| 2026-12-28 | **Versions are `0.MILESTONE.RELEASE`, and releases are about weekly (Max: "we're going up by versions way too quickly"; "I don't want it to be at 1").** Every ordinary release raises the last number, without limit. Only Max raises the middle one, for a milestone named in advance, or declares 1.0, against a checklist written beforehand. Sooner than weekly only for lost work, an app that will not open or cannot run an agent, or when Max asks. Replaces following Semantic Versioning. Rules: [RELEASING.md](RELEASING.md#version-numbers). |
| 2026-12-26 | **No connection pulses (Max: "Those were meant to be fully removed").** A connection added, removed or touched by an edit draws nothing on the map; Review Changes shows it. The daemon reports only connections that appear or go. Replaces the living-flow part of 2026-11-29 and 2026-11-30. |
| 2026-12-26 | **A finished team task shows where it came back (Max: "It should show the executor agent finishing inline when it happened within the work section. It doesnt always have to be after a turn").** While it runs, its line is under the turn that handed it out; one that finishes while that turn still works moves into the work, at that point. |
| 2026-12-28 | **One pointer per conversation, always at one place (Max: the cursor "feels gimmicky and incomplete"; "I really like the single pointer").** An arrow and one short label, from a turn's start to its end. No trail, threads, folding cards, journey home or thought bubble. Several files at once put it on the system that holds them; work that is not a place changes only its words. Files are read from shell commands too, since agents do much of their work there. Replaces the drawing in the 2026-11-24, 2026-11-29, 2026-11-30 and 2026-12-22 cursor rows; that changes wait for their pointer, that agents ask from it, and that each branch's map shows only its own stay. |
| 2026-12-28 | **A map clash can be handed to an agent, and placing the file settles it (Max: "I don't want to do it myself").** Clashes are a table in the map button's own style, a thing a message can carry, and something agents can list and settle when asked to. A clash is over once someone has placed the file or both branches agree; nobody has to also press a choice. Revises the 2026-11-24 row, where only the person resolves clashes. |
| 2026-12-26 | **A notice is one quiet line, and an agent asks from its own cursor (Max: "I hate the styling of the notifications… put that on the agents cursor if you're on that agents map… And leave the notification only for other maps").** No pill, title and subtitle stack: a sign, what happened, why, and the buttons beside it. An agent's question outranks everything, and a request to change a running value is one like any other. Failures say why in plain words and leave once read; Done is only for what was done. |
| 2026-12-26 | **A team's delegation is a conversation, mentioned in one line (Max: it was "pinned on the bottom forever" and opened "the FULL session in the chat").** The lead's chat has one still line per delegation, under the turn that handed it out, which opens its conversation. Running ones share the Running now button with background tasks. Sessions shows a team as one count line that unfolds, over a tinted block. Replaces the inline task cards and the dock. Phone titles are one line and rows use the screen's width. |
| 2026-12-26 | **The minimap has the shape of the map on screen (Max: "that way we don't have black bars").** 100px tall, 56 to 200px wide, following the sidebars frame by frame. |
| 2026-12-26 | **Map edits follow the code to whichever branch gets it (Max: "Fix all five map problems").** A branch's map comes into the nearest map below it whose branch holds its commits, not only its parent. An edit counts as arrived once the branch committed the file it was about, also when the file changed again before that commit; the receiving branch's later work never holds it back. Replaces the rule that both branches had to hold identical versions, which left real merges waiting for good. A system made on both sides under one name in one place is one system. Approving a plan stays with the person, on the sheet: an answer in chat does not approve it. |
| 2026-12-26 | **The branch control is quiet and keeps its tools (Max: "more of a clean up of the mess instead of a total overhaul… spam subtitles and red and stuff is too much").** The toolbar shows the branch, a light (green all committed, gold uncommitted changes, red needs a merge) and ↓/↑ commits to pull and push when there are any (Max picked this over counts or words). A worktree's row is its name, all its tools and one grey note; "on the Floor", "Ambio run", systems changing and "shared with another branch" are gone from the menu. Properties still lists a system's changes on other branches. |
| 2026-12-26 | **One unread mark, a small dot on Sessions (Max: "we need to unify and choose one"; a number there "is too big").** Green for a new reply, gold when an agent waits for you. Message Agent has none. Replaces the 2026-11-12 Message Agent badge. |
| 2026-12-25 | **Other branches are never drawn on the map (Max: "remove it entirely. It is nothing but messy and buggy and makes no sense").** The branch tabs under systems, the branch badge in a system's title and the Off / Agents only / All setting are gone, not turned off. The branch menu and Properties still say what other branches change, and any branch's map can still be shown. Supersedes, in the 2026-11-24 row on branch maps, "other branches' work shows on a map as marks on the systems they touch", and the live overlays of 2026-10-20 (Q5). |
| 2026-12-25 | **An open conversation follows its team, and can leave it (Max: "I just edited a team that im using and when I came back to the chat it's being used in it hasn't updated at all… I can't change it").** Saving a team reaches the conversations using it from their next message; tasks already handed out keep their agents. The client menu in a team's conversation offers other teams and single agents. One agent can take it back once the team's tasks have ended. The phone does all of this too (Max, same day: "Everything you do must work on mobile as well."). Supersedes the frozen copy of 2026-12-01 and, in the row on teams taking over open conversations (2026-12-24), "a conversation a team leads stays with that team". |
| 2026-12-25 | **Every tool line in a turn is one row, cut to fit (Max: tool lines "differ a ton", "long tool calls jump to be multiple lines long").** A call alone and a run of them share one height, type and set of columns, and a run's rows start under its title. Opening a row shows all of it. Replaces "lines wrap rather than ellipsize" of 2026-11-06 for tool lines only; messages, thinking and errors still wrap whole. |
| 2026-12-24 | **A turn's work on the phone is the desktop's working section (Max: "Id like to use the same working thing we do on desktop that closes once the final output is done").** Open while the agent works, with its thinking and grouped tool calls inside, then folded above the answer. Replaces the three recent steps with check marks; a separate list of every step was turned down. |
| 2026-12-24 | **Agents can start sessions with the person's saved teams (Max: "Add teams").** The rules of 2026-12-22 hold for everyone on the team, backups included: no more access than the session that started it, and a card where one cannot go that low. The team keeps its own agents and models. |
| 2026-12-24 | **The phone gets notifications only it can read, and follows its work in the Dynamic Island by itself (Max: "Yes build both for real").** Alerts when an agent needs an answer or approval, finishes or fails; the person turns them on. The relay and Apple see the kind, never the title or words. The Live Activity, chosen per turn until now, starts for work begun or opened on the phone and shows status only; a setting turns that off, and another adds titles and questions. |
| 2026-12-24 | **Ambio's entry in another app is that person's setting: Ambio changes one entry, keeps the rest of the file as written, and says so when it cannot.** Follows Max's request to make external client setup bulletproof. Nothing about one computer is written into project files, which teams commit; entries earlier versions put there are removed. Adding Ambio turns it on; a launch never turns it back on. An Ambio rule someone edited is theirs and counts as set up. Copilot's CLI and VS Code are one setup, since both read the CLI's file. |
| 2026-12-24 | **A team can take over an open conversation (Max: "you should be able to swap from a singular client to a team without starting a new chat… That should be an easy swap").** The lead continues the same conversation, whichever agent Ambio runs had it. A conversation moves between Ambio chat and those agents only as a new one, as before. A conversation a team leads stays with that team, since its tasks belong to it. The host, not the phone, says which team leads a conversation. |
| 2026-12-24 | **An agent's color says whether it can be messaged now (Max: "I really like the green, yellow, red, but I feel like it doesn't truly map to what is happening").** Green: ready. Yellow: a step is left. Red: it cannot start. Grey: not installed. State is said in words on the pill and card, with no status dots. Using Ambio in an agent's own sessions is a separate, optional switch that never affects the color and starts off (Max). This replaces the 2026-10-15 default of adding Ambio for the person's own sessions, and the 2026-12-08 pill colors by install state. |
| 2026-12-24 | **Setting an agent up is separate from mapping (Max: "we should have some kind of dedicated agent setup thing").** Setup opens from the Agent menu at any time, uses the Agents page's design, includes Ambio chat, and says how to map from the person's own terminal or another app. A map drafted there is offered for review the same way as one Ambio ran. |
| 2026-12-24 | **Ambio keeps the CLIs it runs up to date, on by default, and names the exact model (Max: "I don't want to have to remember to go into the CLI and update it every single time").** They run without their own interactive updaters, so nothing else would update them, and new models often need a new version. Ambio updates idle agents through whatever installed them and only shows the command when another package manager owns the install. T3 Code checks but leaves updating off and waits a day after a release; Conductor bundles its own CLIs. Ambio does neither, so the person's own CLI, sign-in and settings stay in use and a new model is there the day it is released. Settings, Agents turns it off. |
| 2026-12-23 | **Two token budgets for Ambio's tools (Max).** Under 1,000 tokens at the start of a session where the client defers tools (Claude Code, Codex, Antigravity), and under 6,000 with every tool loaded (Copilot, Ambio chat). Measured, they were about 800 and 4,000. Replaces the separate limits of 3,900 for the core tools, 400 for `team` and 650 for `sessions` ([MCP_SURFACE.md](MCP_SURFACE.md)). |
| 2026-12-22 | **Agents find, start and follow up on the person's sessions (Max).** One `sessions` tool for every client Ambio runs, apart from `team`. At Ask me and Allow edits, starting a session asks the person; at Auto and Full access it does not ("The agents are typically smart enough to check in with the user"). An agent reads its own project's sessions when told to; another project's need the person's approval on a card. A started session may start sessions of its own, unlike a team's task, and never has more access than the one that started it. |
| 2026-12-22 | **One drawer on the left for everything a person picks from (Max: "It feels weird having so many different buttons and versions").** Drawings, Sessions and Infrastructure on the map, and Systems, Files and Sessions in Code, share one drawer whose title bar starts with one button for each. The button opens its list and the lit one closes it; closed, only the buttons remain. **The left side picks and starts, the right side is only the open conversation** (Max: with both, "you can start sessions on both sides which is a little weird feeling"), so the agent panel lost its `+` and title menu. This replaces the session strip beside the map ("strip B", 2026-11-24), the Infrastructure tab and the Drawings toggle. Sessions nest under the one that started them, to any depth. Rejected: stacks on the strip (a logo does not say which session it is), a list beside the chat, and vertical or folder tabs. |
| 2026-12-22 | **Ambio can start Grok Build’s own sign-in (Max).** It runs the installed `grok login` on the profile the terminal shares, in the browser or with a code, and only when the person asks: a signed-out turn never opens a browser. Grok stores the login. An API key is left alone. |
| 2026-12-22 | **Ambio can start GitHub Copilot’s own sign-in (Max).** It runs the installed `copilot login` on the profile the terminal shares, in the browser or with a code. Copilot stores the login. Sign-out covers only Copilot's own account, never the GitHub CLI's or an access token. |
| 2026-12-22 | **Antigravity runs only over ACP; its print mode is gone (Max: "I think its time to go full acp. I dont want the confusion of print mode in the code base").** Print mode was kept only because agy's ACP server did not offer Claude. Max reports that it does now. Every Antigravity conversation uses `agy acp`; older print conversations reopen there with what was said. This supersedes the 2026-11-04 *joint, model-driven connection* row, the print half of the 2026-11-19 sign-in row, and the Antigravity part of the 2026-12-01 team endpoint row. Ambio's tools are given to each ACP session, so Antigravity no longer needs Ambio added to its settings first (narrows 2026-10-20 *An agent that cannot work without Ambio installed*; Cursor still does). |
| 2026-12-22 | **Muse offers the four access levels through its own profiles (Max: "add all of muses access levels").** Ask me: `:ask-me`. Allow edits: `:ask-me` with the stricter `promptUnmatched` mode, which asks about each command. Auto: `:auto-review`. Full access: `:unrestricted`, without Muse's sandbox. Muse has no setting that asks before edits inside the project, and its own Ask me runs ordinary sandboxed commands, so the descriptions say so. A version that cannot apply a level stops the turn. The phone offers Muse's and Grok's levels too, each counted as full access until checked on a real install. This replaces "Muse keeps full access" below. |
| 2026-12-22 | **Copilot, Grok and Antigravity offer the four access levels, each through its own controls (Max approved as part of the shared ACP fixes).** Antigravity: its modes `default`, `accept-edits`, `auto`. Copilot: its `allow_all` option, plus allow and deny rules for file writing. Grok: its session permission flags. Requests below full access go to the person; Ambio's own tools never ask; a level the installed agent lacks stops the turn, never widens it. An agent's own questions reach the person at every level. Devin and Muse keep full access. This narrows the 2026-10-19 full-access default for these clients. |
| 2026-12-21 | **Every client keeps its own memory system, turned on; Ambio shows it and lets the person edit it (Max: "All clients should have access to their own memory system, that is part of ambios philosophy (such as how each client uses its own harness…)").** Codex's memory is off in Codex by default; Ambio turns it on for the sessions it starts (Max: "We should turn codexs memory on"), unless Codex's own config turns it off or the person does in Memory. Agents save without asking; what they save is shown under the reply, editable and undoable. A phone also sees instruction files that apply to every project, within what it is allowed to do. Memory stays on this computer; export or Ambio Pro sync may come later. |
| 2026-12-20 | **One project and one map for a folder of repositories (Max).** Group systems by what the product does. A system may span Git roots. Hide empty automatic repository frames on the Floor and preserve authored structure. This updates the frame visibility rule of 2026-12-01. Group Git actions by repository in Source Control and retain the branch picker, review, folder and editor actions. Selecting a repository never changes projects. |
| 2026-12-19 | **Manual Git sharing is free. Automatic private map sync belongs to Ambio Pro.** A project can opt into sharing a reviewed text representation of map intent under `.ambio/`. Use the same intent format for device-encrypted sync. Each machine keeps its local SQLite store and rebuilds its own index. No account is needed for local editing or manual transfer. This resolves `committed-maps` in §7. See [Cloud map sync](CLOUD_MAP_SYNC.md) for the first implementation and the remaining work. |
| 2026-12-14 | **Running out of relay finishes the running turn, then carries nothing until the reset, while the computer still shows as connected (amends 2026-12-12 *Running out*; Max: "it shouldn't become fully read only until the reset. It should continue streaming your laptop session back until end of turn, then transfer 0 data until the reset... But no matter what we should show when things are connected still").** Past the monthly allowance the phone may follow, stop and answer the turns running at that moment, and nothing else crosses the relay: no new messages and no other reading. When the last of those turns ends, the computer closes its relayed phone links with 4416 and refuses new ones until the allowance resets or the account gets Pro; the phone still shows the computer as connected, with the relay paused. It is told once, in an alert, and never by a banner. Far past the allowance (four times it) the relay stops altogether. Home Wi-Fi and Tailscale are untouched. | Reading over the relay after the allowance would still cost the hosted relay money, and a phone that showed its computer as offline would look broken. |
| 2026-12-15 | **Agents browse in a profile of their own by default (Max asked to catch up with T3 Code, Codex and Cursor on everything that matters).** The Browser panel holds the person's sign-ins, and a page an agent reads can carry instructions aimed at it, so an agent's tab starts signed out of everything in a separate profile. Settings, Privacy & Data, Agents in the browser offers Their own profile (default), Your sign-ins, or Off. An agent asks before it reads or acts in one of the person's tabs, once per tab, and before every upload. The person's first click or key in an agent's tab takes control, and the agent waits until they hand it back. Page dialogs never wait for an agent: they are dismissed unless the agent asked for accept, and reported to it. |
| 2026-12-14 | **Pairing a phone asks nothing: it may use every project, and each chat's access is chosen on the phone (amends D6 of 2026-12-05; Max: "We shouldn't be configuring specific access here in the settings… That should be a per chat thing.").** A phone paired from Settings, Devices gets all projects Ambio knows, including ones opened later, and a ceiling of full access; the access pill on each chat sets what that agent may do. Removing the device stays the way to cut a lost phone off. Ambio's relay is the setup Devices leads with; Tailscale and a relay of one's own are under Other ways to connect. |
| 2026-12-12 | **Ambio accounts and Ambio Pro: one account and one growing plan for everything Ambio hosts; Ambio itself stays fully local and free (amends D4; Max: "You can always use Ambio just locally and not pay for the subscription. That's kind of the entire point.").** *Local first:* the desktop app, Tailscale and self-hosted relays never need an account or a plan; only hosted services do, the relay first. *Identity:* an Ambio account, signed in on both the desktop (through the browser) and the phone to use the hosted relay; this reverses D4's "the computer never signs in". Sign-in with Apple, Google and email (a one-time code or passkey), plus GitHub because it is cheap to add. *Linking:* an account holds several sign-ins, each stored as provider plus that provider's user id; a sign-in is linked only while signed in to the account, by completing that provider's sign-in; never merged automatically by matching email (a takeover risk, and Apple's private relay emails do not match); the last sign-in cannot be removed. *Payments:* Apple in-app purchase on iPhone (Apple is the seller and handles tax), Paddle as merchant of record for desktop and web (it is the seller, collects and remits sales tax and VAT worldwide, handles receipts and chargebacks; about 5% + $0.50), Google Play when Android ships. Every provider goes through an adapter that turns its purchases and notices into one record (provider, product, status, period end); a plan bought anywhere works everywhere. *Price:* the same everywhere (Max: "Just make it easier for the consumer"); the iPhone app does not point to outside purchases. Ambio Pro at $4 a month or $36 a year to start (estimated relay cost about $0.40 a month for a heavy user, so fees, not running costs, set the floor). *Plans:* Free and Pro only; Pro grows with new hosted features, never separate subscriptions. Plans grant named entitlements with limits (`relay` first); products from each provider map to plans. Free: everything local plus a 250 MB monthly relay allowance (replaces D4's one-time trial) and a 14-day Pro trial through Apple and Paddle. Pro: the relay under a generous fair-use ceiling (about 20 GB a month) that only stops runaway use. *Running out:* only the relay stops. Desktop sessions and agents keep running; the phone keeps what it last received, read-only, with a banner naming the reset date and Pro; home Wi-Fi and Tailscale keep working fully; a warning at 80%. *Teams later:* every user gets a personal organization and plans belong to organizations, so team plans are an organization with more members. *Infrastructure:* a separate `ambio-accounts` Cloudflare Worker using Better Auth (open source, in our Worker, users in our database) with D1; it holds users, sign-ins, organizations, members, subscriptions, entitlements and the payment adapters (the App Store checks built for the relay move here). It issues short-lived signed entitlement tokens the relay and later services check without a lookup; the relay stays content-blind and reports usage in batches through Cloudflare Queues. Email through Resend or Postmark. Chosen over AWS (API Gateway WebSockets cost about 130 times as much per message, plus transfer fees) and over managed sign-in (Auth0, Clerk, Cognito: per-user pricing and lock-in; WorkOS stays an option for company single sign-on later). D1 moves to Postgres through Hyperdrive if ever outgrown. *Data and admin:* the service keeps account id, linked sign-ins, plan, usage totals and payment provider ids, no content; deleting an account in the app (Apple requires it); a published privacy policy; an admin page behind Cloudflare Access. |
| 2026-12-08 | **Remote access requires the desktop app to be open (Max).** Closing the last window or choosing Quit shuts down the desktop host, ends remote connections, stops desktop-managed agent runs, and releases the sleep blocker. Minimizing keeps the app open. The off-by-default *Keep this computer awake* option applies while the app is open, the remote gateway is listening, and the computer is plugged in. This replaces the remote plan's close-to-tray, automatic keep-awake, and local sign-in service proposals. The separately launched headless MCP daemon in §4 and the future hosted workspace are separate from desktop remote access. |
| 2026-12-08 | **A turn records /plan as a flag, not a mode, and the lowest access level is `confirm` (Max: "I dont care about old stored turns, ambio is predev. We need to make our backend and data work correctly and be futureproof, not leave holes.").** Finishes 2026-11-23, whose last sentence (stored turns keep their mode) this replaces. archd stores `canvas_outbox.plan`; schema 23 folds `propose` into it and drops `mode`, and `/api/canvas/send` refuses `mode`. Drivers receive `readOnly` (a /plan turn, Codex's /review, a probe) instead of a mode. The remote protocol's `turn.started` carries `plan`, and the phone has no mode picker. The access level `ask` is renamed `confirm`, so "ask" no longer names both a retired turn kind and an access level; its label stays Ask me. The routes table moved to `src/shared/remote/routes.ts`, so the phone offers exactly the levels the desktop defines. Older stored turns are not kept compatible. |
| 2026-12-06 | **Hosted relay access: an account for anything Ambio pays to run; a free data trial, then a subscription (D4; Max: "Accounts should be required for anything that I am getting billed for. If they self host... they can do that without an account" and "allow a free trial up to a certain amount of data... then if they want to continue having that convenience they have to pay").** Replaces the plan's recommendation of a no-account free beta: keys are free to mint, so they cannot hold a person to a limit, bill them or support them. The hosted relay needs an account, made on the phone with Sign in with Apple (Google with Android); the computer never signs in and joins the account through QR pairing. Usage is counted per account across all its computers and phones. Each account gets a one-time free allowance of relayed data; after it, the hosted relay needs a subscription bought in the app (App Store in-app purchase). Tailscale and a self-hosted relay need no account and cost nothing. Cost protection is built in, not assumed: the relay enforces each account's quota itself, a global daily spending limit refuses new sessions when reached, Cloudflare billing alerts back it up, App Attest admits only the real app, and DeviceCheck marks a phone whose trial is used so a new Apple ID does not start another. The trial size and price are set from the metered pilot. The relay therefore sees an account id and usage counts, still no content; D2's wording changes accordingly ([REMOTE_AND_MOBILE_PLAN.md](REMOTE_AND_MOBILE_PLAN.md) §8.6). |
| 2026-12-06 | **Waiting for an answer has no time limit, on the desktop and the phone (D7; Max: "your agent should wait until you return and make a decision. There's no real reason to have a time limit except for it to be annoying").** Goes further than the plan's recommendation, which kept 110 s without an approving device. A permission request or question waits until someone answers it, the turn is stopped, or the turn ends, whether or not a phone is paired. archd's desk drops its 110 s default and 10 min maximum; the runner stops holding one HTTP request open and waits on the desk's broadcast. Where a client's own tool-call timeout ends the wait whatever Ambio does (print-mode routes), Ambio raises it where the client lets it be configured and otherwise shows that deadline, and no answer by then is still a no. A host restart refuses pending requests and shows the turn as interrupted; nothing is ever approved by waiting. Plan: [REMOTE_AND_MOBILE_PLAN.md](REMOTE_AND_MOBILE_PLAN.md) §7.6. |
| 2026-12-06 | **The relay is Ambio's first hosted service: opt-in, off by default, content-blind (D2; Max: "Agree fully").** Nothing reaches the relay until remote access is on and a device is paired. Sessions are end-to-end encrypted with keys made on the devices; the relay cannot read code, file names, paths, project names, conversations or notification text, and stores no content or history. It sees which devices talk to which computer, when, how much, and the kind of notification it forwards, kept for 7 days to prevent abuse; beyond that only the published count of computers per day. No analytics in the relay or the apps. The relay can be self-hosted. The draft wording is [REMOTE_AND_MOBILE_PLAN.md](REMOTE_AND_MOBILE_PLAN.md) §8.6, with the account from D4. |
| 2026-12-05 | **Remote sessions and the mobile app: the decisions Phase A needs, plus the app stack (Max: "This all sounds good… Whatever the better long term option is").** Settles D1, D3, D5, D6, D11, D12 and D13 of [REMOTE_AND_MOBILE_PLAN.md](REMOTE_AND_MOBILE_PLAN.md) §12 as recommended there. Transport (D1): Tailscale first, the end-to-end relay in Phase C. Stack (D3): Expo + React Native + TypeScript with small native targets, not Swift, even though Max has an Intel iMac. Reasons: the app shares `src/shared/remote` (protocol, projection reducer, client runtime) with the desktop instead of keeping a second copy in Swift; Android comes later at little cost; EAS builds from Windows so work is not tied to one office machine; and macOS Tahoe 26 is the last macOS for Intel Macs, so that iMac's Xcode will stop meeting App Store SDK requirements within a release or two. The iMac is still useful for the iOS Simulator, debugging native modules and local builds. Where the app lives (D5): `mobile/` in this repository, MPL, with its own `package.json`; only `collab-service` gets a private repository. Phone permissions (D6): a project allowlist, `read + converse + approve`, an effective-capability ceiling of `edits` by default raised only on the desktop, routes that cannot enforce levels counted as full, presence signatures for consequential commands. The slice's engine (D11): Claude Code. Where conversations are hosted (D12): a host core in `host/` with no Electron imports, loaded by Electron main in the slice and moved into its own `ambio-host` process in Phase B; the renderer and phones speak one protocol with no IPC side door. Who owns the transcript (D13): the host's SQLite store (events, projections, command receipts, outbox in one transaction), with run files reduced to launch receipts. D2, D4 and D7 stay open until Phase C. |
| 2026-12-05 | **Measuring the business: count what the service must keep anyway, at the coarsest level that answers the question, and say exactly what it is (Max: "I don't want to lie or be a parasite modeling behavior or selling data. Just basic analytics so we can grow as a business").** The free product reports nothing: the desktop app, phone app and optional relay send no analytics, and the 2026-09-29 telemetry decision stands (update checks, crash reports opt-in and off by default, no usage analytics). Paying never changes what the free app sends. The paid service measures only from billing records and its own database, on the server: paying organizations, seats, revenue, churn, trial conversion, counts of stored items, one overwritten "last active" date per member (visible to the organization's admins) and milestone dates per organization. Never: analytics SDKs or events from any Ambio app (paid users included), histories of what a person did, session replay or behaviour models, advertising pixels, selling or sharing data, or anything derived from code, prompts, file contents, file names or project names. The free relay keeps one published number, distinct computers per day, with identifiers discarded daily. The marketing website has no analytics at launch; any later tool is cookieless with no visitor identifiers. The teams privacy policy lists every metric by name before the first customer. Plan: [REMOTE_AND_MOBILE_PLAN.md](REMOTE_AND_MOBILE_PLAN.md) §10.4.1. |
| 2026-12-02 | **Each team member runs at the access level the person set for its agent (Max: "when you create a team it uses clients that you already should have configured… Setting a thinking agent to auto then having executors be ask me is a MASSIVE pain").** Supersedes the access part of teams D3 (2026-12-01), which capped a task at the lead's level. A member uses its client's remembered level (Settings → Agents, or that agent's guide), sent with the team's first message; a client with none set uses the lead's. Where a member's route lacks that level (Antigravity's Gemini connection has no Auto), it runs at the most that route offers below it and its card says so; a level is never widened. |
| 2026-12-01 | **Teams: a lead that thinks and agents that execute, with backups (Max: preset orchestration pairs, selectable in clients, universal across clients, flawless usage-limit handling).** A team is a lead and roles, each an ordered list of agents (client, model, thinking). The lead delegates by role through one `team` MCP tool, never by model (D1); children start in the lead's checkout or a worktree of their own, never applied automatically (D2); at most the team's limit of tasks at once (1 to 6, default 3), no grandchildren, and a task's access never exceeds the lead's (D3); an agent out of usage hands over to the next in its list, in the same conversation for CLI clients, and when all are out the task waits for the earliest reset (D4); any client Ambio runs and Ambio chat on any connection can lead or execute, agents in other apps cannot (D6); the lead is woken with results by a new turn, or a steer where its client takes one (D7); teams are global, `~/.ambio/teams.json` (D8). One conversation shows the whole team. Plan: [AGENT_TEAMS_PLAN.md](AGENT_TEAMS_PLAN.md). |
| 2026-12-01 | **Ambio continues a conversation after a usage reset, by default, for every client (Max).** Out of usage is a state, not an error: the turn says when it resets and Ambio resumes then (Settings → Agents switch; Stop or a new message cancels). Detection uses each client's own signal where it has one (Claude `rate_limit_event`, Codex `usageLimitExceeded`, Antigravity's refusal) and one shared classifier over every other client's errors and stderr (D5). |
| 2026-12-01 | **A lead's Ambio server finds its team whichever way it was started.** Ambio gives the team endpoint to the servers it configures per turn; a server started from the client's own MCP settings (Cursor, Antigravity's print route) reads `~/.ambio/team-endpoint.json` and is told which lead it serves only when exactly one turn of that client runs in its folder and it is a lead's. Servers Ambio started for a turn never ask, so a task cannot take its lead's tool. Team calls never carry the daemon's token. |
| 2026-12-01 | **Folder opens enter mapping setup when unmapped; file opens enter Code directly and leave any active project open (Max).** Opening an unmapped folder (Home's Open Codebase / Open Folder / Clone from Git, File → Open Folder, folder drops, or CLI `ambio <dir>`) enters `ProjectSetupScreen`, even if the folder was previously quick-opened via a file (`openedForCode`). Double-clicking or launching a file enters Code: a file inside a registered project opens that project in Code (with Unsorted and Map Project on Map) when no project is open; a loose file with no open project opens in the standalone Code-only editor with no Map access; a file outside the active project (including another registered project's files) opened while a project is open adds an external standalone tab without closing the active project. Revises the 2026-11-29 outside-folder rule and narrows 2026-11-23's folder-in-Code rule. |
| 2026-11-30 | **An agent's work is told by its cursor (Max: dots and labels on cards do not communicate what it is doing; tie it into the cursor).** A file card has no change label and there are no change dots; the agent's cursor says what it is doing. An agent's work plays on its session's timeline: each file step and map call is a beat; the cursor flies to it, the changes it brings show there (new nodes placed veiled, then materialising), then it moves on. Behind a fast agent the cursor flies faster and reads fold together, but no change ever shows away from its cursor; the agent itself is never slowed. Agents are told to update the map right after each change, not in batches. A new system's id comes from the call's result, and a file being created takes the cursor to the system holding its folder. |
| 2026-11-30 | **Ambio chat uses the same single composer menu as other clients (Max).** Insert Connection between Client and Model. The closed button shows the chosen model, as it does for other clients. |
| 2026-11-30 | **Ambio chat is one client (Max).** Choose the connection and then a model from its catalog. Keep existing conversations on their original connection. Move ChatGPT subscriptions, usage and API keys to Settings → Connections. Supersedes the 2026-10-15 placement of model services under Agents. |
| 2026-11-30 | **Show snap feedback on the divider.** Use a short edge pulse on capture with a steady highlight while snapped. Keep the workbench edges moving during the drag and rewrap conversation history on release. |
| 2026-11-30 | **Sidebar drags keep snapping and drop the guide overlay (Max).** The divider and workspace follow the pointer. Save the width and fit the terminal on release. |
| 2026-11-30 | **Sidebar snapping gives visible drag feedback.** Show reachable marks during a drag and highlight the engaged mark. Keep the 12 px capture range and release beyond 24 px. When the other sidebar's width blocks both marks, show how to make room. |
| 2026-11-30 | **The right sidebar dividers snap to two positions (Max).** While dragging, the divider snaps within 12 px of the window midpoint or two-thirds mark. A snap respects the dragged sidebar's width limits and keeps any other sidebar's width. |
| 2026-11-29 | **Setup mapping is not a conversation (Max: a finished mapping session should not linger in the conversations or on the canvas).** The mapping turn, its run and an Ambio chat mapping conversation stay out of the agent panel's conversations and the session strip, and mapping work draws no agent cursor on the Floor. The daemon marks the turn (`InboxItem.mapping`) and the mapping run's actions (`AgentAction.mapping`); the desktop marks its steps. |
| 2026-11-29 | **Opening a project in Ambio goes through mapping; only launches from outside open straight in Code (Max: opening in Code is for quickly editing a file from the file manager, not a reason to skip mapping).** Home's Open Folder and Open Codebase, File → Open Folder and Open Recent start the full journey: scope, agent mapping and review. A file, a folder or the command line launching Ambio from outside opens in Code, and Map Project maps it later. Narrows 2026-11-23's "Opening a folder supports everyday editing before mapping". |
| 2026-11-29 | **Terminal and Message Agent use matching headers (Max).** The panels stay in opening order. Remove the swap controls, use the same header height and action icons, and let Terminal narrow to 180 px when space permits. Terminal scrollback has no visible vertical scrollbar. |
| 2026-11-29 | **Message Agent and Terminal can share the workbench side by side (Max).** Each opens on the right of any sidebar already open and closes independently. Each remembers its own width, and either header can swap their positions. The Map and Code workspaces follow the combined sidebar edge. This revises the shared slot and width from November 10 and November 17. Resize snapping will be decided separately. |
| 2026-12-01 | **Agents author architecture from indexed evidence (Max).** Scanning, watching and reopening code never create semantic systems or assign files. Agents can draft a map for review or make attributed live edits. People can still edit the map. Git repository frames show discovered boundaries without assigning files. Upgrade removes unconfirmed guesses and keeps authored systems. This supersedes the automatic grouping described in the 2026-10-21 repository decision. |
| 2026-11-24 | **Each branch has its own map (Max: the map should branch and merge the way the code does).** A branch or worktree's map starts from the map of the branch it was cut from (main, dev or any other), and agents working there edit that map live; the parent's map does not change until the code is merged. Merging the code merges the maps: edits that do not clash apply on their own, and clashes (the same system renamed two ways, a file moved to different systems, a system deleted on one side and edited on the other) are listed for the person to resolve. Stored as a layer of map edits over the parent's map, not a copy, so a branch keeps receiving the parent's later changes. Only authored meaning branches (systems, membership, names, notes, infrastructure edits); files and dependencies already come from each checkout's code, and camera and panel state never branch. Sessions on the same branch share its map; selecting a session in the chat's session strip shows its branch's map, and other branches' work shows on a map as marks on the systems they touch. Maps stay in Ambio's store for now (`committed-maps` stays open). Supersedes the 2026-10-20 "one map, many checkouts" row's "systems, layout and history belong to the project, not to a branch" and its overlays as the place branch edits appear; worktrees of one repository are still one project. Answers GIT_WORKFLOW Q3. |
| 2026-11-24 | **Agents run side by side everywhere (Max: no modern client forces one agent per folder; the agents handle shared files themselves).** Any number of Ambio chat conversations and agents Ambio runs may work at once, in the same folder or in their own worktrees, and neither kind waits for the other. Only moving or removing a project waits for the agents working in it, and a chat harness left behind by a crash must be stopped first. Supersedes the roadmap's "one managed writer per checkout by default". |
| 2026-11-23 | **No Ask, Propose or Build: a message is just the request (Max: agents are smart enough to know whether you want an answer, a plan or a change, and forcing them down one path is against their nature).** Supersedes the per-turn modes of the 2026-10-13 and 2026-10-15 rows. The message box has no mode menu and the prompt carries no mode line (the Build line had agents writing "What was done / Decisions made / Anything could not do" reports). What an agent may do is its access level alone. `/plan` asks for a plan first, for the next message only: the agent is told to plan without changing files, uses its own plan mode or a read-only sandbox where it has one, and the turn is labelled Plan. Ambio chat sends every turn to the chat directly (no work order), asks before anything that changes the project, and may draw on the map freely; a /plan turn may only read and draw. An agent's own command with an Ambio command's name is not listed. Stored turns keep their mode ('build', 'propose', older 'ask'); Codex's /review still runs read-only. |
| 2026-11-23 | **Opening a folder supports everyday editing before mapping (Max).** Open Folder and Open Codebase start in Code with Files and run the local index in the background. Unplaced source waits in Unsorted on the unmapped Floor. Map Project starts scope selection, agent mapping and review for the current workspace. File, CLI and desktop entry points open the requested text file in Code. Ambio offers itself as an alternate editor for common text and source types. |
| 2026-11-23 | **One open Working disclosure while agents run (Max).** Use the finished turn's timeline layout while work streams. Working opens automatically, thinking is inline, and consecutive tools keep their own groups. When the reply is ready, close the work with an animation and reveal the final reply below it. Keep Worked for available to reopen. This replaces the earlier default of collapsing live thinking. |
| 2026-11-20 | **One activity disclosure for finished agent turns (Max).** Every client shows one final answer and, when activity was recorded, one Worked for disclosure. The first click shows the full timeline. Reasoning and progress updates keep their own rows and their reported order. Consecutive tool calls fold into a group, and single calls show directly. Use the same presentation for Ambio chat and each CLI, preserving what each provider reports. Refines the finished-turn presentation of 2026-11-06 and 2026-11-10. |
| 2026-11-20 | **Message agent gives the composer one primary action (Max).** An empty composer during a turn shows Stop in the Send slot. During a turn, Send queues the follow-up below the active turn. The queued message offers Steer now beneath its text. Hosts with live steering receive the correction in that turn. Other hosts stop and continue in the same conversation. A new CLI turn shows Starting as soon as Send is pressed. Stopping keeps whatever the agent streamed in its own turn, with a quiet status in the card. Code and map evidence belong in Review Changes. Feedback is a follow-up message in the conversation. Sheet snapshots and previously saved feedback are readable in Turn details. This supersedes the inline View changes and per-turn review actions from 2026-11-12. |
| 2026-11-19 | **Antigravity shares its Google sign-in with the terminal (Max).** Ambio uses the installed CLI and runs `agy acp --login` on the person's default profile. The ACP and print routes both use that profile. |
| 2026-11-19 | **Ambio can start Claude Code’s own sign-in (Max).** Use the person's installed `claude auth login` on its normal profile and Anthropic's own browser flow. Only Claude Code manages the account and stores the login. Offer account status and sign-out through the same CLI. |
| 2026-11-19 | **Ambio keeps what agents are told current, and says it once (Max).** At launch Ambio replaces every known project's unedited rule block with today's one-line rule and removes the retired ambio-build and ambio-inbox skills; edited blocks are left for setup to repair. Ambio chat no longer repeats the guide in its prompt, since OpenCode passes the MCP server instructions to the model. `get_architecture` `infra` is an outline (path opens one node) and `cross_dependencies` gives totals between systems (path: one system's, with file links); `edit_infra` takes a node's name. |
| 2026-11-19 | **Map and sheet reads are small and addressed by path (Max).** `get_architecture` defaults to an outline that shows as many levels as fit about 1,500 tokens, with counts on what is folded; `path` opens a system or host, `find` looks up a word or which system owns each file, `system` gives one system with what it uses and what uses it. Systems are named by path ("Platform API > Billing") in results and accepted as input, so agents never handle IDs. `edit_sheet` `get` returns only what the sheet changes, with approvals, and the names of what it shows for context; `compare` returns only its differences; a sheet sent with a request goes into the prompt as its frozen build plan, notes and context names. Results are sent once, as compact text. |
| 2026-11-19 | **Each Ambio tool advertises only what an agent at work uses (Max).** `edit_systems` shows map edits only; a mapping session gets its own `edit_systems` with the drafting ops, which still route for the ambio-map skill. `investigation` shows run, conclude and note: run opens the case and states the hypothesis, conclude records the verdict and saves it. `get_architecture` lists ten scopes; the others still route. `debug_runtime` and the debug profile are deleted. |
| 2026-11-19 | **Ambio's tools cover only what agents can't do themselves (Max).** `search_symbols`, `get_symbols`, `trace_calls` and `get_data_flow` are removed: agents read and search code with their own tools. Canvas animation of what an agent explores should come from watching what it does, not from a tool it has to call. Sheets are one tool: `edit_sheet` `draw` replaces `plan_element`, `get` returns the approved build plan in place of `get_build_plan`, and one `note` op replaces four. `compare`, `bind` and `apply_nesting` stay agent ops, since automatic matching of planned items to code would be unreliable; the guide tells agents to use them after building. Restore, resolve, reopen and Markdown export and import are left to the person. Ask and Propose requests no longer have instructions prepended; the turn's mode rule covers them. |
| 2026-11-19 | **The guide lives only in the MCP server instructions, and a turn's prompt is just the request (Max).** Project rule files hold one line telling the agent to follow the Ambio server's instructions. A turn's prompt is the request with its mode rule, plus what came with it (attachments, a sent sheet, requested changes). The conversation so far is sent only when the agent's own session can't be resumed. The "since you last worked here" map briefing and the project location line are removed: the agent already runs in the right folder. Propose may draw a sheet when it helps but needn't; Build reports what it did, what it couldn't do and decisions nobody asked for. |
| 2026-11-19 | **Codex sign-in uses its own App Server (Max).** Ambio calls `account/login/start` for browser login and device code fallback. Codex owns the login and shares it with the terminal CLI. Ambio chat continues to use its separate ChatGPT connection. |
| 2026-11-18 | **Agents get one short Ambio guide, not a procedure (Max: "we should put as little overhead in the agents as possible").** The same few lines go in the MCP server instructions, Ambio chat's prompt and the project rule file. They say what Ambio is, to check the map before a change that crosses systems, and to keep the map matching the code. They say to draw a sheet unprompted for substantial design work, then stop for approval, but not for small or contained changes. They also say to debug with investigations and to refer to things by name. How to use a tool belongs in its description. The `ambio-build` skill, the workflow copy in `ambio-map` and the per-turn reply guidance are removed. This replaces the five-step draw-first workflow. Agent proposals still wait for the person (2026-10-20). |
| 2026-11-18 | **Ambio opens and closes each turn's work session; `start_work` and `update_work` are gone (Max).** The session starts and ends with the turn Ambio runs, its goal is the request and its report is the agent's answer. The map briefing goes in the turn's prompt. A verdict given mid-turn reaches the agent on its next turn, which narrows the 2026-10-01 mid-flight approval. Agents run outside Ambio no longer open sessions. |
| 2026-11-17 | **Review Changes is a history, not a queue (Max).** It lists what each agent turn changed, in both the map and the code, with commits and uncommitted work in between, grouped by day. It is there when you want it, like the diff at the end of a turn in Claude Code or Codex: nothing is marked reviewed, deferred or counted, and nothing invites or waits for review. Turns are snapshotted at start and end, so shell and script edits count. This replaces the Morning Delta watermark and acknowledgement model and the 2026-10-29 wording about pending changes. |
| 2026-11-17 | **Map and Code share one project search beside Terminal (Max).** Keep the same toolbar position, size, shortcut and full project results across views. Map results reveal the map, symbols open their source, and conversations open beside the current view. This replaces separate searches for Map and Code. |
| 2026-11-17 | **Code puts the tabs against the editor (Max).** Move open files out of the project toolbar and align the tab strip with the Systems / Files header. Replace the repeated filename, line count, breadcrumb and action row with context menu actions and a compact status bar. Add a Map icon, show the open-files chevron only on overflow, let the Code explorer resize, and use a flat divider beside Code for the agent and terminal. This refines the preceding Code workspace decision. |
| 2026-11-17 | **Code occupies the full workspace and shares the existing right sidebar (Max).** Map / Code switch the main workspace below the application chrome. Code replaces Drawings with the Systems / Files explorer and replaces canvas toolbar tools and wide search with open file tabs, an open-files menu and compact file search. Project/Git controls and Terminal / Message agent remain in the same toolbar; those panels keep their existing shared slot, width and sessions. Switching views preserves the measured map, editor tabs, unsaved text and sidebar state. Ask agent keeps Code open beside the conversation. Escape belongs to the focused editor, menu, search or terminal; returning to Map is explicit. Closing the last tab leaves an empty Code workspace. This refines the November 10 toolbar and November 3–4 source-editor presentation decisions; CodeMirror and the shared sidebar remain. |
| 2026-11-16 | **No inbox: agents get the request directly, and other apps are prompted in their own app (Max).** An agent Ambio runs (Ambio chat and every CLI it starts) is given the request, its attachments, any sheet and, when its own session does not continue, the conversation so far, in its prompt. Ambio holds the turn for it and records the agent's final streamed answer as the reply when the turn ends; there is no work-order ID, inbox claim, lease renewal or reply tool in the agent's turn. Build review shows what Ambio observed (recorded changes, map changes), not a list of checks the agent reports. Chats in other apps (Claude Desktop, Cursor, VS Code, the Codex and Antigravity apps) are no longer a delivery route: people prompt there, Ambio's tools stay available and Ambio shows the map changing beside it. `get_inbox` and `reply_to_canvas` leave the MCP surface, and with them watching, pasted handoffs and editor deep links. This is still bidirectional: both sides read and write the same sheets, architecture and infrastructure, and a person can point any agent at a sheet by name. Why: the inbox existed because no host lets Ambio write into an existing chat, but it never solved that (it became copy and paste), and it cost every turn of the agents Ambio runs: a claim preamble, extra round trips, the answer written twice and invented checks. Reverses the delivery part of the 2026-09-30 routes and the "hands earlier turns to whichever agent claims" part of 2026-10-13; the conversation model, per-turn modes and Ambio keeping the history stand. Stored work orders and replies stay readable. |
| 2026-12-01 | **Getting Started includes short guided exercises (Max).** The Harbor tour teaches the Floor, an agent turn and proposal review by asking the person to move one file, send one practice message and approve one proposal. Next unlocks when the current exercise is complete. Skip is available during setup, and Exit tour stays available during exercises, transitions, and opened panels or dialogs. The practice message runs a local script through the normal agent cursor layer. The other stops explain the major surfaces using Harbor’s sample data. This revises the November 16 decision about advancing every stop freely. |
| 2026-11-16 | **The tutorial is a tour of a bundled sample project (Max).** Getting Started explains every major part of Ambio one stop at a time, and each stop lets the person try the part it spotlights while holding everything else; nobody has to do anything to continue. It runs in Harbor, a small sample project that ships with Ambio with its map already made (systems, sheets, an agent conversation and work order, Review Changes history, a pending proposal, a saved investigation), so the tour never touches the person's own code or map. The first launch opens Harbor with a welcome; Help reopens it. Reverses the 2026-09-29 "Sample/demo project: not now" row and settles `demo-project`. Replaces the first-increment guide, which made people create a sheet, draw and dispatch before it would move on. |
| 2026-11-13 | **Secret stores are a role, from direct evidence only (Max).** Vault, AWS Secrets Manager and Parameter Store, Azure Key Vault, Google Secret Manager, Doppler and Infisical are `secrets` nodes when code calls the store, infrastructure as code creates it, or a cluster injects from it (Vault Agent annotations, consul-template files); a variable named for a store proposes nothing. The secrets read by name are the node's contents and requirements of kind `secret` (names only, never values). Refines "configuration is not a role": environment variables stay requirements. Found on Delta Dental DSLSV, whose sponsor chart reads Postgres credentials from Vault. |
| 2026-11-13 | **A facade needs a folder dedicated to its role (Max).** A file beside an SDK adapter that imports it implements the role only when no other file there loads another service's package and at most two files there import the adapter; in a flat app package the modules use the adapter. A facade must itself be imported (an entry point beside the adapter uses it), and a stand-in is code loaded only from within the role, never a UI component. Found on cse-498-kohler and NetJets, where every app module was shown implementing the LLM, and on Magna, where React components were shown as stand-ins for ROS. |
| 2026-11-12 | **Agent work is available for review on demand (Max).** An answer completes the turn in every mode. View changes shows available code and architecture evidence, and a user can optionally accept a submission or request revisions. (Unread mark: see 2026-12-26.) Sheet proposals still use their own approval controls. |
| 2026-11-11 | **Attachments from outside the map travel by path (Max).** Files and folders go with a message where they are; pasted screenshots and long pasted text (20 lines or 1,500 characters) are saved to Ambio's app-data folder, not `~/.ambio` (agents must not read Ambio's data there), and attached the same way. Every agent reads a path, so this works with all of them; native images, slash commands and serving attachments through Ambio's tools come later (WORK `composer-attachments`). |
| 2026-11-11 | **The Agent Log panel is retired; what agents do shows in Message agent (Max).** The log listed every Ambio tool call with no detail, few clickable rows and stale summaries, and duplicated the steps Message agent now shows for agents Ambio runs. Its recording stays (read highlights, automatic investigations, attribution). Outside agents' calls appear as steps: in a turn they took, or as one line per stretch of work at the top of the panel. Each step opens to its input and result and can show its targets on the map. Agent Log, its menu entries and `CmdOrCtrl+Shift+A` are removed. |
| 2026-11-11 | **Sheet names only in the left rail (Max):** the toolbar no longer shows the open sheet's name; the rail already marks it. Supersedes "Open sheets retain their toolbar name" (2026-10-20). |
| 2026-11-10 | **An agent's steps read as plain lines, the same for every agent (Max: status lights "just everywhere", pills and "done" that "don't communicate", Ambio calls you "can't even expand").** No status lights anywhere in a turn, the header's Working for included. Each step is one line: a word for what it did (Read, Run, Edit, Search, Ambio…) as plain text, not a pill, then what it acted on, said once. A finished step says nothing; a running or failed one says so in words. Every step with more to it opens in place to what it was asked and what came back, Ambio's calls included, for Claude Code, Codex and Antigravity alike. A failed tool stays a step, marked failed. Thinking is in full contrast. The Details box says each work session as its goal, then who, where and whether it is still going, and lists map changes as sentences. The answer and its Worked for disclosure are unchanged. This refines 2026-11-06. |
| 2026-11-10 | **The toolbar is laid out the way the screen is (Max: the bar felt "kind of empty", with Lasso "all on its own").** Left to right: where you are (project, branch, open sheet) above the sheet rail; one Select / Lasso / Note tool switch, where Note places a note at the next canvas click; Review Changes and Investigations; Search centred; Terminal / Message Agent joined as the one right-hand panel slot. Fit moves to a button under the minimap. No Infrastructure button: it keeps its left tab. This refines the 2026-10-20 quiet project chrome decision for placement only; the canvas still shows no zoom buttons. |
| 2026-11-06 | **Inside an agent's turn, what it says leads and its steps fold (Max: "the main focus is on what you're actually doing and your responses", with everything readable in full).** Refines the turn row below. The agent's messages stay in front; each run of steps between them (thinking and tool calls) is one summary line ("Thought, ran 3 commands and read 2 files") that opens to every step. The run under way is open while the agent works. Thinking is labelled as thinking. Nothing a person reads is cut short: drivers keep messages, thinking and errors whole with their line breaks (64,000-character runaway guard), tool targets up to 1,000 characters, and lines wrap rather than ellipsize. The conversation follows a growing turn while the person is at the bottom. |
| 2026-11-06 | **An agent's turn is one card in the conversation, for every agent (Max: the separate "is working" box "feels like you're using Claude Code separately and then reporting it into the chat").** While an agent works, what it says (as rendered prose), its reasoning, tool calls and the person's corrections stream into the same reply card its answer will fill, headed by the agent's name and "Working · time". When it answers, that work folds into one "Worked for …" line above the answer, with usage and the run's output inside. A turn that ends without an answer keeps its work open and says how it ended. Delivery runs and Ambio chat share the component; agents in other apps, which report no events, keep the waiting line and handoff. Supersedes the six-event status box and the separate "Activity and usage" disclosure. |
| 2026-11-06 | **The message box looks the same for every agent Ambio runs (Max: Claude Code's is "clean"; Codex's options panel "looks horrible", Antigravity's status line "just isn't needed").** Remove the Codex options panel: new Codex conversations always use the native App Server, the Exec compatibility choice is gone from the UI (existing exec conversations keep exec), and native review is started by sending `/review`. Remove Antigravity's connection/access line under the message box; choosing a model on the other connection inside a conversation is still refused with an error when sending. Narrows the 2026-11-04 Codex App Server row's user-selectable exec route. |
| 2026-11-05 | **An agent Ambio runs gets no access level until the person chooses one, and the choice leaves the message box (Max: the access menu beside Ask/Propose/Build "makes it confusing for the user").** Supersedes the "still full access until changed" default of the 2026-11-04 Claude Code row and the composer placement of the 2026-11-04 shared-controls row. The agent's first-use guide asks for a level with nothing preselected, recommending Auto where the agent has it and Full access otherwise, and cannot be confirmed (nor a message sent) until one is chosen; this also asks people who were on the old full-access default. The level stays per agent and is changed in that agent's guide (opened from the info button on its row in the agent menu, which replaces the info button in the message box) or in Settings → Agents under the client. A remembered level the agent no longer offers asks again; it is never widened. |
| 2026-11-05 | **Windows Codex honours the shared Ask me / Auto / Full access controls (Max: "I want to be consistent in functionality across clients").** Supersedes the 2026-10-20 rule requiring full access in every Windows mode for selected Ask me and Auto. Both use the tested unelevated restricted-token sandbox: workspace-write for Build, read-only for Ask/Propose, with network and temporary-directory exceptions disabled. Ask me routes requests for additional access to the human permission desk; Auto routes them to Codex's native reviewer. Full access remains available with its existing default/platform policy. Codex 0.162.1 supplied live evidence of inside writes, denied outside/read-only writes, manual denial, native Auto review and scoped mapping; the default elevated helper still failed initialization. Use semantic version >= 0.162.1 as the compatibility baseline, refuse unknown/older versions for these Windows profiles, and require effective sandbox/reviewer confirmation before sending input. Failures never widen access. Other clients retain their own native enforcement; shared labels offer only functionality each can honour. Evidence: [CODEX_APP_SERVER.md](testing/CODEX_APP_SERVER.md). |
| 2026-11-04 | **Claude Code and Codex share one set of chat controls (Max: "I don't want them to feel like completely different chats").** Transports stay native (Claude stream-json, Codex App Server, Antigravity ACP) but the composer is one: one access menu remembered per agent, offering only the levels an agent honours (native Codex: Ask me and Full access, its approval policy derived from the level; exec Codex none); one correction path while a run accepts one, recorded as a `sent` event; one activity format with stable item identities, also used for Claude's live text; expandable activity and usage after every reply. Supersedes the separate Codex access option. Feature gaps between agents are listed in WORK.md `agent-client-controls-unification`, not hidden. |
| 2026-11-04 | **Claude Code runs at an access level the user chooses (Max: "permissions is a pretty big deal for people in their security").** Narrows 2026-10-19 for Claude Code only: beside the request type, *Ask me* (Claude's `default` mode), *Allow edits* (`acceptEdits`), *Auto* (Claude's own `auto` classifier) or *Full access* (`bypassPermissions`), remembered per agent and still full access until changed. Below full access Claude's permission prompts go to `approve_action` and appear as the conversation's permission card; Ambio's own tools never ask; Ask/Propose still lose file editing at every level; mapping turns stay full access. Other agents keep full access until each has its own mapping (WORK.md `agent-permission-modes`); a level an agent cannot honour is refused, never widened. Claude Code now also loads the user's own MCP servers beside Ambio's (`--strict-mcp-config` only for mapping), because the flag-named Ambio server wins over a same-named one in their settings. |
| 2026-11-04 | **Antigravity uses a joint, model-driven connection (Max).** New CLI conversations use native `agy acp` for models its signed-in session offers and print mode for other models; Default stays on print when its model is unspecified. Keep each conversation on its original transport, including old print conversations, with no automatic cross-route retry. ACP requests use the existing human permission desk; print retains its disclosed full-access behavior. This refines the 2026-10-19 full-access default for Antigravity ACP only. Preserve the installed-MCP prerequisite for the hybrid CLI until its replacement is qualified; do not impersonate an editor to obtain models. Codex and Claude stay unchanged in this implementation. |
| 2026-11-04 | **Replay card footer is navigation only (Max).** Remove its duplicate Play control and read-only caption. Center the pagination dots between nearby, cleaner chevron arrows; retain playback controls in the timeline and live-case follow/chat actions. |
| 2026-11-04 | **Saved investigation cards and timeline share playback (Max).** Opening a recording exposes its complete reader deck immediately, rather than only the events already played. Carousel navigation seeks the timeline/map and timeline navigation selects the card, using one shared play/pause and position controller. Keep event-time snapshots and distinct finding/fix cards; distinguish raw bookkeeping event counts from reader steps. Restore pagination dots with an elongated active indicator in compact controls. |
| 2026-11-04 | **Investigation space and following are explicit (Max).** Expand the card to the available height above floating canvas controls. Consolidate title/status/step information into one header and browsing/following/chat/replay into one bottom bar; show descriptions in full. Hover, focus and content interactions must not pause or reset following. Only explicit Pause or step browsing stops it; Resume advances queued work immediately. This supersedes the earlier fixed-height and hover/interaction pause behavior. |
| 2026-11-03 | **Investigations advance through distinct step cards (Max).** The compact reader still changed long paragraphs invisibly and buried the fix. Replace its summary/history presentation with an animated carousel: ordered automatic following with a reading interval, explicit browsing/pause/resume and a step index, strong phase headings, single filename destinations, and separate prominent finding/fix cards. Preserve bounded single-scroll geometry, chat steering and saved replay. This refines the presentation in the earlier one-reader decision; it does not change investigation tools or evidence semantics. |
| 2026-11-03 | **Investigations have one reader and use chat for feedback (Max).** Replace the full-height case panel, duplicated hypothesis board and separate input with a compact current finding and expandable chronological evidence. Keep one bounded scrolling body, preserve reading position and live/replay/file navigation, and route explicitly case-targeted feedback through the existing chat composer and investigation queue. Failed/stale replies keep their drafts; narrow layouts default to a chip. |
| 2026-11-03 | **Double-clicking a file opens its code (Max).** "Double clicking a file opens the code editor instead of the properties. And leave properties for files/class nodes as a right click only thing." A live file's double-click opens Ambio's code editor on the whole file; Properties move to its right-click menu (the menu's Show Details is renamed Properties for every kind). Systems, infrastructure and planned files keep Properties on double-click: they have no code to open. |
| 2026-11-03 | **Code is edited in Ambio with CodeMirror 6, not Monaco (Max).** Ambio's editing sits beside the person's own editor (Open in Editor stays one click away), so it is for quick fixes and reviewing agent changes next to the map, not long editing sessions. CodeMirror fits what is specific to Ambio: an agent editing a file that is open (changes merge as transactions), margin notes from the map and investigations, editing inside zoomed canvas nodes (Monaco mismeasures under CSS scaling), and many light editors (~0.4 MB against Monaco's ~5 MB plus workers). Monaco's advantages (built-in TypeScript completions, VS Code familiarity) matter less for that use. A save names the hash of the version it was made against; archd refuses it if the file changed, and the person sees the differences and chooses. Language servers are a later, separate decision. |
| 2026-11-03 | **Saved investigations get their toolbar button back (Max requested):** "I noticed we dont have an investigations button in the hero bar anymore, I think that needs to come back." An Investigations button beside Review Changes opens the saved investigations popover; Tools keeps its command. This supersedes the 2026-10-20 quiet project chrome decision for this one control only; recording stays in Tools and the rest of that decision stands. |
| 2026-11-03 | **Project identity beside the branch (Max).** Show the saved project display name immediately left of the existing branch control in the hero bar. Match its compact label/value rhythm, truncate long titles with the full name on hover, and preserve the branch control's markup, styling and behavior. This refines Quiet project chrome: the project title remains visible on the Floor and sheets, without restoring the redundant Floor label or status footer. |
| 2026-10-29 | **Sheet contents show proposed work, not every context reference (Max).** Omit unchanged live systems/files, connection-only endpoints and layout-only shifts from standalone tree rows. Keep explicit responsibility moves, reviewed renames and authored file design. Connections retain endpoint navigation, and this presentation filter does not remove sheet membership or build context. Stencils use equal top/left canvas insets. |
| 2026-10-29 | **System descriptions use normal canvas inspection (Max).** Remove the standalone planned-system information badge from the header ledge. Keep collapsed responsibility summaries and editable full descriptions in Properties, reached by double-clicking the frame. Sheet-only compression must preserve canonical title/body clearance for existing live context as well as additions, without rewriting the Floor. |
| 2026-10-29 | **Sheet navigation belongs under each sheet title (Max).** Replace row checkboxes, STR/AI badges, dispatch arrows and persistent delete buttons with a chevron, readable two-line title and contextual menu. Normal click opens one overlay; Ctrl/Cmd-click toggles extra layers with one primary editing target. Contents persist under the sheet before and after approval. Keep To review bottom-left as a compact change card; Inspect changes opens a styled nonmodal inspector with every underlying decision. This refines the earlier same-day expandable-card and separate Contents treatment; exact-scope atomic approvals are unchanged. |
| 2026-10-29 | **A planned file has one filename and remains discoverable after approval (Max).** Cards and Properties share the real basename, language and description; remove the separate editable semantic filename introduced earlier today and repeated path text in the body. Keep description and function/variable/class authoring available together. A compact expandable Contents navigator survives approval; implementation remains a separate action. Language menus escape node stacking through the browser top layer. This supersedes the earlier same-day decision to keep an editable descriptive file name in the body; responsibility remains in the description. |
| 2026-10-29 | **Planned files keep the same file identity as the Floor (Max).** Their declared filename and language lead the header; descriptive intent stays editable in the body. Filename/language edits preserve directory and intent. Overflowing node content keeps wheel gestures at both ends, replacing the previous boundary handoff to camera zoom. Sheet relationships use clear gutters and bounded screen-space ink. |
| 2026-10-29 | **Sheet review stays compact and routine code changes stay quiet (Max).** Group a nested addition and its connections in one expandable sidebar card, while retaining an explicit decision for every underlying part and atomic, revision-checked group actions. Independent changes remain separate. Routine Review Changes invitations are removed: pending changes remain available through the toolbar and explicit review. This replaces automatic delta invitations in the interruption lane, following the first Helios baseline's repeated-popup feedback. |
| 2026-10-28 | **Ambio handles Git natively, end to end (Max).** Ambio is a full development experience around the two-way map, not only a view beside other tools, so it does the Git work a developer reaches for: fetch, pull, push, commit, branches, merge and pull requests, from the branch chip and the map. This reverses the 2026-10-20 row's "never commits or pushes" and its Q3 answer (b); the rest of that row stands (meaning is project-wide, worktrees are one project, switching is refused with uncommitted changes). Safety rules: Ambio runs Git only when the person asks (opening the branch popover may fetch, which only updates remote-tracking refs); pull is fast-forward only until merge lands; nothing is forced, rewritten or deleted without its own confirmation; Git's own refusal is shown in plain words and never worked around. Merging branches shows the result on the map first, and each conflict, in code or in map edits made on a branch, can be resolved in Ambio, opened in the editor or handed to an agent as a work order. Design and stages: [GIT_WORKFLOW.md](GIT_WORKFLOW.md). PRODUCT.md's thesis is unchanged. |
| 2026-10-21 | **Relationships between repositories are drawn where they resolve.** In a project holding several repositories, imports resolve against the whole project, so an import that reaches another repository (a relative path, a Go module path, a Java or Rust path that matches) is an ordinary edge between the two frames. Edges Ambio would have to infer rather than read (an HTTP client to a detected service, infrastructure both use, a package published by one and installed by the other) are not drawn yet (WORK `git-cross-repo-edges`). Inferred systems never span repositories; a person or agent may group across them. |
| 2026-10-20 | **An agent that cannot work without Ambio installed gets it installed, said plainly:** Antigravity's and Cursor's CLIs read Ambio's server only from their app's settings (`RUN_NEEDS_INSTALL`). Setup adds Ambio to that app when you press Map, naming the file it writes and the one permission it adds, instead of offering it as an option; Ambio refuses to start those CLIs without it; and every agent is told to stop when Ambio's tools are missing, never to read or write `~/.ambio` or call Ambio's service directly. Found when an Antigravity mapping run started without Ambio's tools and edited Ambio's database to work around it. |
| 2026-10-20 | **Git: one map, many checkouts** (design: [GIT_AND_PROJECT_SHAPES.md](GIT_AND_PROJECT_SHAPES.md), Q1-Q6 accepted as recommended). Systems, layout and history belong to the project, not to a branch. Worktrees of one repository are one project: the Floor shows a focused checkout and every other checkout is a live overlay. A branch switch is never recorded as code change. Ambio may switch the focused checkout's branch (refused with uncommitted changes) and create worktrees for its own runs (`~/.ambio/worktrees/<project>/<slug>` on `ambio/<slug>`), but never commits or pushes. Overlays default to branches with an active agent. Stages 0-4 before launch, monorepo subfolders next, several repositories after launch. Supersedes the 2026-09-29 "what a project is" row's open questions. |
| 2026-10-20 | **A finished worktree run is applied, not merged:** since Ambio never commits, finishing an agent's worktree brings its commits and uncommitted work into the Floor's checkout as uncommitted changes for the user to review and commit, then removes the worktree and its `ambio/` branch. Refused over uncommitted edits to the same files; with conflicts the worktree stays until they are resolved. (Implements the design's "Merge into <base>" within the "never commits" decision.) |
| 2026-10-20 | **An agent's proposal can say where things belong, and every part of it waits for the human:** on a sheet an agent can draw a new system inside its parent and holding the files it takes over (`plan_element` parent/owns), move an existing file or system to another boundary (`edit_sheet` move), rename a system (`edit_sheet` rename) and draw a relationship (`connect`). Each is pending until the human confirms or rejects it under To review, like a planned node; the build plan carries only what was confirmed. A rename applies to systems only: a file's name is its path, which changes in code. Found by reading an agent's run: it could only draw empty top-level boxes, so it redrew systems the map already had. |
| 2026-10-20 | **A sheet member with no geometry follows the Floor:** a system or file named on a sheet without a position (as agents do) has no layout opinion: it stays where the Floor has it, and a planned node without one is placed in free space. Only a position someone set, or a proposed move, changes where it appears on the sheet. |
| 2026-10-20 | **Codex runs with full access on Windows in every mode:** its read-only sandbox cannot start a shell on Windows, so a question or proposal could not read source. There the turn's instructions, not the sandbox, keep Ask and Propose from editing; macOS and Linux keep the read-only sandbox. Same stance as the 2026-10-19 row. |
| 2026-10-20 | **Floor label only in the left rail (Max requested):** omit its redundant toolbar label and reserved space. Open sheets retain their toolbar name. This refines the quiet project chrome decision below. |
| 2026-10-20 | **Quiet project chrome (Max approved):** remove the permanent indexing label and footer with daemon health, passive graph counts and tutorial link. Keep selection, Review Changes, the surface name, Search, Fit and Message Agent prominent; put recording and saved investigations in Tools and logs in menus. Long reads, interrupted map updates and unfinished architecture drafts use the single interruption lane, with recovery commands in menus. The existing tutorial opens only from Help; a replacement walkthrough remains separate work. This supersedes the Status Bar toggle in the earlier Panels menu. |
| 2026-10-19 | **Agents Ambio runs get full access, for now:** a refused step ends a turn nobody can approve, so every agent Ambio starts is given every permission it offers (Build unrestricted; Ask and Propose keep commands but lose file editing where the agent allows). Each destination's guide says so plainly. This is temporary: the goal is user-controlled permission levels on Ambio's side, mapped to each agent's own modes (WORK.md `agent-permission-modes`). |
| 2026-10-15 | **Readiness depends on the kind of agent:** Ambio chat needs a model service; agents Ambio starts need only their CLI, signed in; only agents in other apps need Ambio installed, a restart and a live connection. The UI says readiness in those terms and keeps MCP status for troubleshooting. Setup offers a button to map the project with the chosen agent, run by Ambio with live progress; the manual install → restart → command path remains for agents in other apps. Installing Ambio into an agent for the user's own sessions stays on by default and can be turned off. Model services move into Settings → Agents. |
| 2026-10-15 | **One conversation surface:** Ambio chat is one more agent in the agent panel's picker, not a separate tab. Every conversation shares the list, the Ask/Propose/Build modes, attachments and composer; the transcript reads the way its agent works (Ambio chat streams, other agents answer turn by turn). A conversation keeps the agent it started with; switching agent starts a new conversation. A Build in Ambio chat is still a reviewable work order, shown inside that conversation. |
| 2026-10-06 | **Integrated chat is additive:** keep every external-agent connection and delivery route, and add Chat in Ambio beside Work orders. Begin with the pinned local OpenCode harness and API-key model services; provider login/subscriptions are a later authentication extension. The user configures inference on their own account. Keys stay in the main process behind a local credential proxy. Optional chat can send code/context to that provider; indexing stays local, so the earlier privacy promise is clarified in PRIVACY.md. |
| 2026-09-29 | **Audience:** all software developers - hobbyists, professionals, students, teachers. Goals: GitHub stars and reputation now; paid **collaboration** features later. The local app must stand on its own as great software. |
| 2026-09-29 | **Distribution:** GitHub Releases first. Ship macOS unsigned at first with clear instructions; buy the Apple Developer Program ($99/yr) before the public push. Apply to SignPath Foundation for free Windows signing. |
| 2026-09-29 | **Telemetry:** local rotating logs + "Report a bug" / "Copy diagnostics" always; an unchecked, opt-in crash-report prompt on first run; **no usage analytics**. `PRIVACY.md` promises code, file names, paths and project names never leave the machine. |
| 2026-09-29 | **Name:** "Axiom" was a placeholder. Rename **before** launch (it is baked into `~/.axiom`, `com.axiom.app`, the `axiom` MCP server entry and `/axiom-map`). See §3. |
| 2026-09-29 | **What a project is:** usually one git repo, but multi-repo, multi-worktree and plain folders must all work. (archd already models several roots per workspace.) |
| 2026-09-29 | **No project limit.** The registry is unlimited; the launcher shows a short recent list with "Show all". |
| 2026-09-29 | **Moved folders** are detected and the user is offered to locate them. Ambio repoints its own records; it never moves user files. |
| 2026-09-29 | **Remove vs delete (decided by Claude, per "up to you"):** the row's ⋯ menu offers *Hide from recents* (non-destructive; searchable, "Show all" still lists it) and *Delete project map…* (destructive, confirmation focuses Cancel, Enter no longer confirms). |
| 2026-09-29 | **Agents when Ambio is closed:** must be graceful in every way. See §4. |
| 2026-09-29 | **One install, nothing else to set up.** The MCP server should run on Electron's bundled Node; investigations' toolchain needs (MSYS2 etc.) become a separate track. |
| 2026-09-29 | **Accessibility and light theme:** wanted, end of the list. |
| 2026-09-29 | **Sample/demo project:** not now. |
| 2026-11-19 | **Claude Code runs through the Claude Agent SDK (Max).** The SDK drives the person's installed Claude Code (never its bundled copy), spawned by Ambio's runner; permissions and questions use `canUseTool` and the archd desk. Supersedes Ambio's hand-written Claude stream-json transport (narrows "Transports stay native" in the 2026-11-04 shared-controls row). The SDK is approved by name under MPL-2.0; its platform binaries are not shipped. |
| 2026-11-19 | **License: MPL-2.0 + CLA, replacing AGPL-3.0-only (Max).** Before launch, with every commit Max's, adoption matters more than the AGPL's network clause: Ambio is a local app, and the paid collaboration service stays in a separate private repository either way. MPL keeps changes to Ambio's own files open while allowing larger works with other licenses, which lets Ambio use the Claude Agent SDK (Anthropic's commercial terms) and lets companies build integrations. The CLA stays so the project can still offer other terms. Third-party GPL/AGPL code may no longer be bundled; a proprietary dependency needs approval by name in `scripts/third-party-notices.mjs`. Supersedes the 2026-09-30 row and §2. |
| 2026-09-30 | **License: AGPL-3.0-only + CLA** (CLA Assistant bot, signatures on the `cla-signatures` branch). The paid collaboration service stays in a separate private repository. Superseded 2026-11-19 by MPL-2.0. |
| 2026-09-30 | **Menus and Settings:** build the standard basics now; specifics later. |
| 2026-09-30 | **Name:** on hold. |
| 2026-09-30 | **Keyboard:** the map owns the plain zoom keys (`⌘0` fit, `⌘=`/`⌘-` zoom); interface zoom is `⌥⌘=`/`⌥⌘-`/`⌥⌘0`; Tidy Layout `⇧⌘L`; Infrastructure `⇧⌘E`; Agent Log `⇧⌘A`. All commands live in `src/shared/appMenu.ts`. |
| 2026-09-30 | **Positioning:** Ambio is the bidirectional architecture layer between a developer and their agents - not a codebase visualizer. Every tool works in both directions: you change the architecture and your agent builds it; your agent changes or proposes architecture and you see it. The map is how the architecture stays true, not the pitch. See [PRODUCT.md](PRODUCT.md). |
| 2026-09-30 | **UML bet:** semantic architecture (systems, relationships, infrastructure, plans) is the primary diagram. Classic class/sequence UML will fade as agents write the code; it is worth having, generated algorithmically, scoped to a selection and live, but it is not the centre of the product. |
| 2026-09-30 | **One work list:** all open work - features, bugs, ideas, launch tasks - lives in [../WORK.md](../WORK.md). Agent sessions pick work from it and add what they find to it. Stray briefs and plans were consolidated into `docs/`. |
| 2026-10-01 | **Floor edit rules:** presentation (position, size, tidy) is free and unrecorded; meaning (rename, group, ungroup, nest, move files between systems) is allowed on the Floor for humans and agents, always journaled, attributed and undoable; reality (anything that needs code to change) never happens on the Floor and becomes a work order instead. **Dragging a node into another system changes what it belongs to** - placement is architecture, and overlapping a node with another has no visual use. Delete on a system ungroups it (contents move up a level, code untouched). Agent meaning edits apply immediately (an approve-only mode is a someday item). See [PRODUCT.md §2](PRODUCT.md). |
| 2026-10-03 | **Name: Ambio** (Latin *ambo*, "both": the two-way loop between you and your agents). Renamed everywhere; existing `~/.axiom` data, maps and agent connections migrate on first launch. See §3. |
| 2026-10-08 | **Branding:** Open Arch is the standalone mark; wordmark direction 02 uses the mark as the capital A, a mirrored custom m and Manrope 780-derived lowercase bio with a proportional circular i dot. Monochrome teal/ivory only. Max approved deployment to the app and desktop/tray icons. Canonical assets and usage: [BRANDING.md](BRANDING.md). |
| 2026-10-13 | **The agent panel is a conversation.** Requests are turns in a thread; Ask, Propose and Build are per-turn modes. Ambio stores the conversation and hands earlier turns to whichever agent claims the next one, because no host lets Ambio write into an existing chat. Host session resume, live activity and mode-based permissions are per-host drivers on top; the Agent Client Protocol is the driver for hosts that speak it. Waiting on the inbox is allowed only for a session the user told to watch. This replaces one-off addressed work orders as the model; the built-in chat on model services will share it. Details: [INBOX_PROTOCOL.md](INBOX_PROTOCOL.md) § Conversations. |
| 2026-11-15 | **Hosting is where code runs.** A host frame holds the systems that run on it (Lambda, a container, Vercel, static hosting). A gateway or load balancer only routes requests to a host: it shares the `platform` role with subtype `gateway`, but is listed with the services, is never a frame, and cannot be a system's host. A CDN is a host for a static site it serves and nothing else. Found when Team Amazon's mapping left API Gateway and CloudFront empty. |

---

## 2. License: AGPL-3.0 + CLA (decided 2026-09-30, superseded 2026-11-19 by MPL-2.0 + CLA; see the table above)

The goal pulls two ways: *loved open-source tool* (stars, job offers) and
*a business that can't be taken* (paid collaboration later).

| | Read, run, contribute | Stops a competitor selling it | "Open source" label |
|---|---|---|---|
| MIT / Apache-2.0 | ✅ | ❌ | ✅ |
| **AGPL-3.0 + CLA** | ✅ | ⚠️ Deters strongly: anyone who ships or hosts a modified version must publish all of it, including their own collaboration server. | ✅ |
| **FSL-1.1-ALv2 + CLA** | ✅ | ✅ Forbids competing commercial use outright; each release becomes Apache-2.0 after 2 years. | ❌ ("fair source") |

**Recommendation: AGPL-3.0 + a CLA.** It serves both halves:

- **Stars and reputation are the near-term, certain goal.** AGPL is a real
  OSI license. "Open source" on the README, the HN post and a résumé carries
  weight that "source-available" does not.
- **The business is the paid collaboration service, which you write and keep
  closed.** The app being AGPL does not put your server in anyone's hands. A
  competitor could fork the app, but they would have to publish every change,
  including any hosted collaboration layer they build on it. In practice that
  keeps companies from building a closed rival on your code.
- **The CLA is what keeps it yours.** Contributors grant you the rights to
  their contributions, so you alone can relicense, sell commercial licenses
  to companies that won't accept AGPL, or tighten the license later. This is
  the open-core playbook of Grafana, Mattermost, Cal.com and Plane.

Choose **FSL** instead if a *hard* ban on competing products matters more
than the open-source label. Sentry and GitButler use it. The cost is some
"that's not open source" pushback.

Either way:

- Relaxing a license later is well received; tightening one after launch
  causes backlash (HashiCorp → OpenTofu, Redis → Valkey).
- A license protects code, not ideas. Your moat is shipping first, the
  community, and the closed collaboration server.
- Get a quick legal review before charging money.

---

## 3. Name - first pass (2026-09-29)

Not a trademark clearance: domain checks by RDAP lookup, conflicts by web
search. A real USPTO/EUIPO search comes before committing.

**Why rename:** Axiom (axiom.co) is a funded observability company that
sells to developers - same name, same audience.

**What the check shows:**

- Every single dictionary word tried is registered in both `.com` and `.dev`:
  Orrery, Trellis, Floorplan, Cartograph, Strata, Truss, Plinth, Overlook,
  Topos, Surveyor, Tessera, Holon, Groundplan, Girder, Vantage, Archway,
  Meridian, Terrain, Keel, Isograph, Lintel, Architrave, Mapwright,
  Codewright, Cairn, Waymark, Plat, Cadastre, Topograph, Gantry, Corbel,
  Ossature, Armature, Tecton, Codescape.
- The AI-coding-tool namespace is crowded. There are at least 5 "Cairn"
  agent tools; "Mapwright" is already an AI app-spec tool; "Lintel" has two
  developer tools; "Orrery" is a new MCP-speaking desktop editor.
- Registered does not mean in use; many are parked. The usual pattern is a
  distinctive name plus `.dev`/`.app`/`.sh`, or `get<name>.com`.

| Candidate | Metaphor | Domains free (2026-09-29) | Known conflicts |
|---|---|---|---|
| Codeterrain | the lay of the land of your code | .dev, .app | none found |
| Systemscape | the landscape of your systems | .dev, .app | small OSS "visual systems sandbox" on GitHub; SystemScape Ltd (embedded) |
| Stratagraph | a drawing of layers | .app | oilfield data company |
| Orrerium | a live mechanical model of moving parts | .dev, .app | a tiny GitHub project |
| Structory | structure + story | .dev, .app | not searched |
| Kinetograph | a picture of motion | .dev, .app | not searched |
| Mapstead | where the map lives | .dev, .app | not searched |

What makes a good name here: easy to say, spell and search; evokes seeing or
steering *live* structure; free as a GitHub org and on npm; no developer-tool
trademark collision. Next step: shortlist 3, check USPTO/EUIPO classes 9 and
42, check GitHub org and npm, say them out loud.

### Second pass (2026-10-03)

Checked by RDAP (.com Verisign, .dev/.app Google Registry) and the npm
registry; conflicts by web search. GitHub org names and trademarks were not
checked.

Framing: the name should carry the thesis (a two-way architecture contract
between you and your agents, kept honest by the code), not the live map,
and read clearly on a resume next to one line.

| Candidate | Idea | .dev | .app | npm | Conflicts |
|---|---|---|---|---|---|
| **Archpact** (recommended) | architecture pact: the two-way contract | free | free | free | none found ("ArchiPAC" is unrelated) |
| Truemap | the map that stays true | free | free | free | none exact (TruckMap, True Maps nearby) |
| Keyplan | architects' key plan: where one drawing sits in the whole | free | taken | free | Keyplan 3D, Objective Keyplan, a CAD command |
| Twinplan | one plan for you and your agent | free | free | free | none found |
| Codeterrain | (first pass) | free | free | free | none found |

Taken in every TLD checked: Plumbline, Plumb, Parti, Tracery, Charrette,
Formwork, Countersign, Signoff, Cosign, Sightline, Lockstep, Ratify, Strukt,
Planar, Blueline, Redline, Keyframe. Free but weak: Coprint, Mirrorplan,
Archtrue, Planyard, Truesheet, Twinprint, Liveprint.

Risks for Archpact: "Arch" may read as Arch Linux; "pact" is formal. Next:
USPTO classes 9 and 42, github.com/archpact, say it aloud, then decide.

### Decision: Ambio (2026-10-03)

**Ambio**, from Latin *ambo*, "both": the product's whole idea is the loop
that runs both ways between a developer and their agents. Short, says the
same in any language, and reads cleanly on a resume. Chosen over Archpact
and the second-pass list for being short and memorable; a `.com` was the
main constraint.

- **Domains (RDAP, 2026-10-03):** `ambio.dev` free; `ambio.com` registered
  and listed for sale; `useambio.com`, `tryambio.com`, `joinambio.com` and
  `ambioai.com` free.
- **Known uses of the name:** Ambio Materials, an Ambio biotech, the journal
  *Ambio* (environmental science, Springer); "Ambi" nearby. None is a
  developer tool.
- **Not yet checked:** USPTO/EUIPO classes 9 and 42, the `ambio` GitHub
  org.
- **Migration:** archd renames `~/.axiom` to `~/.ambio` (and the app and
  MCP server do too, whichever starts first) and old map files
  (`axiom.db`, backups) to the new names, never overwriting; installing or
  removing an agent also removes its old `axiom` MCP entry and
  `axiom-map`/`axiom-inbox` skills.

---

## 4. Agents when Ambio is closed ✅ (2026-09-30)

**Built:** archd writes `~/.ambio/data/daemon.json` (pid, version, ports,
headless) while it runs. In packaged builds the MCP server knows where archd
is (`archd mcp-run` passes `AMBIO_ARCHD_PATH`); when archd does not answer it
starts it with `-headless`, waits for it and retries, and otherwise tells the
agent "Ambio is not running. Open the Ambio app, then try again." A headless
daemon exits after 15 minutes with no requests and no open windows. When the
app starts it asks a headless daemon, or one from another version, to stop
(`POST /api/daemon/shutdown`) and runs its own; if an agent starts another
headless one in that gap, the app stops it and tries again (Max, 2026-12-15:
the app always owns its daemon). It attaches only to a daemon of its own
version that another app process started, and polls an attached daemon so it
can take over if it disappears. Quitting the app stops only the
daemon the app started.

**Still open:** a headless daemon
answers from the persisted map but does not watch files until the app opens
the project, when reconcile catches up (the Morning Delta covers the gap).

Original design notes:

How it works today: the agent (Claude Code, Cursor, …) launches the MCP
server itself as a separate process over stdio. The MCP server talks HTTP to
archd on `127.0.0.1:7743`, and archd only runs while the desktop app is open.
So with Ambio closed, the agent still *connects* to the MCP server, and every
tool call then fails with a network or token error.

Target design, graceful in every case:

1. **archd outlives the window.** One daemon per machine, found through a
   discovery file (`daemon.json`: pid, ports, version, token path) instead of
   hard-coded ports. The app attaches to a running daemon rather than
   spawning a second one. This also fixes port conflicts and the
   second-instance race.
2. **The MCP server starts archd on demand** when it isn't running (headless,
   no window), so agent work is still recorded, and the Morning Delta shows
   it next time the app opens.
3. **If archd cannot start,** tool calls return one clear, actionable
   sentence ("Ambio isn't running - open Ambio and retry"), never a stack
   trace.
4. **Version handshake:** an MCP server or app newer than the running daemon
   restarts it cleanly after an update.
5. **Idle shutdown:** a headless daemon with no clients exits after a quiet
   period.

---

## 5. Menus, shortcuts and settings - basics built ✅, specifics open

**Built (2026-09-30):** one command model (`src/shared/appMenu.ts`) drives
the native macOS menu bar, the title-bar menu bar on Windows/Linux, the
command palette (`⇧⌘P` / `Ctrl+Shift+P`), keyboard shortcuts and the
Keyboard Shortcuts reference (`⌘/`). Menus: Ambio (macOS), File, Edit, View,
Agent, Window (macOS), Help. Settings (`⌘,`): General (reopen last project,
automatic update checks, check now), Appearance (interface zoom, reduce
motion), Agents, Privacy & Data (data/log folders, diagnostics), Advanced
(developer menu). About dialog. Production builds no longer show Electron's
Reload/DevTools unless the developer menu is on.

**Added 2026-09-30:** Go menu (The Floor `⌘1`, next/previous sheet
`⌘]`/`⌘[`), Map menu (New Sheet `⌘T`, Add Infrastructure, Lasso Select, Tidy
Layout `⇧⌘L`, Review Changes), File → Open Recent (native submenu on macOS, inline
list on Windows/Linux, Clear Recently Opened), Re-index Project, and
right-click menus on the live canvas: files (Open in Editor, Reveal, Copy
Path, Copy Relative Path, Show Details, Message Agent), systems (Show Details,
Zoom to System, Copy Name, Message Agent), infrastructure, and empty canvas
(New Sheet, Add Infrastructure, Lasso, Fit).

**Not yet:** Export, canvas undo/redo, light theme, rebindable shortcuts. The list below is the
original brainstorm those will come from.

Desktop apps share a grammar. Users expect standard items in standard places;
Ambio-specific commands go in their own menus. This is a proposal to react
to, not a decision.

On **macOS** the menu bar is native. On **Windows/Linux** the window uses a
custom title bar, so no native menu bar shows. The standard answer (VS Code,
Figma, Slack) is a menu button in the title bar that opens the same menus.
Keyboard accelerators then work everywhere.

`⌘` means Ctrl on Windows/Linux.

### Ambio (macOS only; on Windows/Linux these items move to File and Help)
- About Ambio
- Check for Updates…
- Settings… `⌘,`
- Services, Hide Ambio `⌘H`, Hide Others, Show All
- Quit Ambio `⌘Q`

### File
- New Project… `⌘N`
- Open Folder… `⌘O`
- Open Recent ▸ (last 10, "Show All Projects…", "Clear Recents")
- Add Folder to Project… (multi-repo roots)
- ---
- Project Settings… (name, folders, exclusions, re-index)
- Reveal Project in Finder/Explorer
- Re-index Project
- ---
- Export Map… / Import Map… (`.ambiomap`, §6 Protecting maps)
- Export ▸ Canvas as PNG / SVG, Architecture as Markdown / Mermaid *(later)*
- ---
- Close Project `⇧⌘W` (back to the launcher)
- Settings… / Exit (Windows/Linux)

### Edit
- Undo `⌘Z`, Redo `⇧⌘Z`, which needs a canvas undo stack (a big item on its own)
- Cut, Copy, Paste, Select All, required for text fields to behave natively
- Rename `F2`, Delete `⌫`
- Find in Map… `⌘F`

### View
- Command Palette… `⇧⌘P` *(recommended: every command, searchable - the
  single biggest discoverability win)*
- Search Files… `⌘K` (today's search)
- ---
- Map: Fit `⌘0`, Zoom In `⌘=`, Zoom Out `⌘-`, Infrastructure Sidebar `⇧⌘E` (Zoom to Selection later)
- Interface zoom: `⌥⌘=`, `⌥⌘-`, Actual Size `⌥⌘0` (the map owns the plain zoom keys; decided when merging the infrastructure work)
- Agent Log `⇧⌘A` (moved from `⇧⌘L`, which is Tidy Layout)
- ---
- Panels ▸ Sheet Rail, Detail Panel, Documents, Agent Log, Status Bar
- Review Changes (Morning Delta)
- ---
- Appearance ▸ Dark / Light / System *(light is end-of-list)*
- Reduce Motion
- Toggle Full Screen `⌃⌘F` / `F11`
- Developer ▸ Reload, Toggle DevTools (hidden unless enabled in Settings)

### Go
- Back `⌘[`, Forward `⌘]` (camera and selection history)
- Go to File… `⌘P`, Go to System…, Go to Symbol… `⇧⌘O`
- The Floor `⌘1`, Next Sheet, Previous Sheet
- Next Change `J`, Previous Change `K` (delta review)
- All Projects `⇧⌘H`

### Map (Ambio-specific)
- New Sheet… `⌘T`, New System…, Add Infrastructure…
- Lasso Select `L`, Tidy Layout
- Review Proposal…

### Agent
- Message Agent… `⌘↵`
- Inbox
- Investigations ▸ …
- Start/Stop Recording
- Agent Log
- ---
- Connect an Agent… (today's Connect screen)
- Repair Agent Connections
- Remove Ambio from Agents… (uninstall: the MCP entries and skills Ambio wrote)

### Window
- Minimize `⌘M`, Zoom, Bring All to Front

### Help
- Getting Started (reopen the tour)
- Keyboard Shortcuts `⌘/`
- Documentation, What's New
- ---
- Report a Bug… (pre-filled GitHub issue), Copy Diagnostics, Open Logs Folder
- Request a Feature / Discussions
- ---
- Privacy, License and Acknowledgements
- Check for Updates…, About (Windows/Linux)

### Right-click menus
- **File or system node:** Open in Editor, Reveal in Finder/Explorer, Copy
  Path, Copy Relative Path, Rename, Send to Agent…, Show Dependencies / Show
  Dependents, Move to System…
- **Empty canvas:** New System Here, Paste, Tidy Layout, Fit to Screen
- **Launcher project row:** ✅ built. Open, Reveal, Change Folder Location…,
  Hide from Recents, Delete Project Map…

### Settings
- **General:** reopen last project on launch, number of recents, check for
  updates automatically, update channel (stable/beta)
- **Appearance:** theme, UI scale, reduce motion, canvas animation intensity
- **Canvas:** edge style, semantic-zoom thresholds, snap to grid
- **Agents:** connected agents, default agent, repair, remove from agents
- **Indexing:** global exclude patterns, max file size, languages, docs indexing
- **Privacy:** crash reports on/off, open logs, clear all Ambio data
- **Advanced:** data folder, ports (until auto-discovery lands), developer
  tools, reset onboarding
- **Shortcuts:** view and rebind *(later)*

---

## 6. Launch plumbing in place

What was built for launch readiness, kept as a reference for how things work
and why. Open launch items moved to [../WORK.md](../WORK.md).

### Get it and trust it
- ✅ LICENSE (MPL-2.0 since 2026-11-19, official text; AGPL-3.0 before), `CLA.md`, CLA Assistant workflow, `license` in package.json
- ✅ Third-party licenses: `scripts/third-party-notices.mjs` checks every shipped npm package and linked Go module against a license allowlist, with named approvals for anything else (CI fails otherwise), writes `THIRD_PARTY_NOTICES.txt` at package time, and the app shows it in Help → Acknowledgements. The audit removed five unused dependencies, including `elkjs` (EPL-2.0 without a GPL secondary-license notice, which is not AGPL-compatible)
- Have a lawyer glance at `CLA.md` before charging money (it grants relicensing rights, modelled on the Apache ICLA)
- ✅ `CONTRIBUTING.md`, `SECURITY.md`, `PRIVACY.md`, issue and PR templates
- ✅ Secret scan of full git history (124 commits, 2026-09-29): no keys, tokens, private keys, env files or databases found. One manual test script hard-coded a personal Windows path; it now uses env vars / the checkout path. Re-run before flipping the repo public.
- ✅ README install section: per-OS steps including unsigned-app warnings, updates, privacy link
- ✅ README rewritten for users (what it does, your data, uninstall, docs links); ⬜ hero GIF/video still to record (placeholder comment at the top)
- ✅ Release workflow publishes tagged builds to a draft GitHub Release with `latest*.yml`; fails fast if the tag and `package.json` version differ
- ✅ MCP server runs on Electron's bundled Node via `archd mcp-run` (no system Node needed). Existing agent configs keep working on system Node; reinstalling from Connect an Agent moves them over.

### Opening Ambio (2026-09-30)
- ✅ `ambio .` terminal command (Settings → Advanced → Command-line launcher): installs into a writable folder on PATH, or gives the one command to run
- ✅ Drop a folder (or a file inside a project) on the window, or on the macOS dock icon
- ✅ Recent projects in the macOS dock menu, the Windows jump list, and the OS recent-documents lists
- ✅ `ambio://open?path=…` and `ambio://project/<id>` links; a link to a folder Ambio does not know asks before adding it
- ✅ A path inside a known project opens that project (most specific wins); launching with a path skips resuming the last project

### Large projects (2026-09-30)
- ✅ Files over 1 MB and `*.min.*` files are skipped (generated code); a file that grows past the limit keeps its last parse
- ✅ Setup and Project Settings estimate the scope as you toggle folders and warn above ~15,000 source files, naming the largest folders
- ✅ Stop button while indexing; a stopped index explains itself and links to Project Settings
- ✅ Linux inotify / open-file limits no longer fail silently: the app says live updates are off and offers the exact command to raise the limit
- ✅ Measured idle cost: archd uses no CPU and ~6 MB when idle; Git is watched by events with a 5-minute safety poll

### Security and privacy (2026-09-30)
- ✅ Renderer sandboxed; production Content Security Policy (own scripts + WebAssembly, loopback connections only); no new windows, navigation, web views or device permissions; links open in the browser (http/https only)
- ✅ Fonts bundled: Ambio no longer requests Google Fonts on every launch (a privacy leak and an offline failure)
- ✅ "Open in Editor" opens source in the detected code editor (Settings → General → Open files in), never through the OS default handler that can execute scripts; file open/reveal/list only inside registered projects
- ✅ archd rejects non-loopback Host headers (DNS rebinding); older token files tightened to 0600
- ✅ SECURITY.md documents the security model and its one known boundary (the runtime-adapter port)

### Protecting maps (2026-09-30)
A map holds hours of human and agent work (systems, layout, sheets, history) that re-indexing cannot recreate.
- ✅ Recently Deleted: deleting a project map moves it to `~/.ambio/data/.trash` for 30 days (archd `DELETE /api/workspace/:id?trash=1`, or a local move when archd is down). The launcher lists them (Import a map · Recently deleted (n)) with Restore and Delete Forever; expired entries are purged at startup. Restoring refuses to take over a folder another project now owns
- ✅ Daily backups: when a project opens, archd takes a `VACUUM INTO` snapshot if the last one is over 24 h old, keeping 7 (`<project>/backups/`). Project Settings → Map backups lists them; Restore snapshots the current map first (`before-restore-*`), so a restore can be undone
- ✅ Export / Import: File → Export Map… writes a `.ambiomap` (a SQLite snapshot plus a manifest table: project id, name, folder, settings, app and schema version). Import refuses maps from a newer schema, asks before replacing an existing map (the old one goes to Recently Deleted), uses the exported folder when it exists here or asks where the code lives, and rebases exclusions. Moves a project to a new computer; also a manual backup
- Not covered: backups live in the same data folder as the map, so a lost disk loses both. Export is the off-machine answer until sync exists

### First launch
- ✅ Single-instance lock; launching again focuses the existing window
- ✅ Application menu (§5): native on macOS, drawn in the title bar on Windows/Linux
- ✅ Remember window size, position and maximized state (never onto a disconnected monitor)

### Project setup and management
- ✅ Unlimited projects; launcher shows 8 recents + "Show all"; search covers everything
- ✅ Command Deck status loads for every visible row (was: first 6 only)
- ✅ Missing-folder detection, "Locate folder…" and "Change folder location…"; archd repoints the root and keeps the map (`POST /api/workspace-relocate`)
- ✅ Row actions menu; Hide from recents separate from Delete project map
- ✅ Resume skips a project whose folder is missing
- ✅ Project Settings (File → Project Settings…, the palette, or the launcher's project menu): rename, and change included folders starting from the project's saved choices; exclusions inside unexpanded folders are kept
- ✅ Quiet re-scope: files moving in or out of scope (and relationships touching them, and system births/deaths during the re-scan) are not journaled, so the Morning Delta never reports an exclusion as deleted code; concurrent real edits still are
- ✅ Re-index Project (File menu, palette, Project Settings): re-reads every file regardless of timestamps, keeping systems, layout and history; real content changes are journaled, unchanged files are not, and files indexed before content hashes existed are refreshed quietly
- ⏸ Add a second folder/repo to a project - **held: needs a core design pass, not launch plumbing.** What works today: open the *parent* folder that holds several repos; it is indexed as one project. Separate folders in unrelated locations need:
  - root sync that adds a root instead of deactivating every root it did not just discover (`syncWorkspaceWorktrees` treats the requested path as the only graph root);
  - clustering that only removes stale systems belonging to its own root (`clusterAndAssign` runs per root, systems are workspace-wide);
  - Morning Delta, history identity and work sessions that span roots (all resolve to one primary root today);
  - a decision on cross-root edges (imports between repos) and how roots appear on the Floor.

### Daily use
- ✅ Settings window, basics (§5)
- ✅ Command palette and keyboard shortcut reference

### Staying current
- ✅ Auto-update via electron-updater + GitHub Releases: Windows and AppImage download and install on restart; macOS and non-AppImage Linux are told a version is available and linked to it
- ✅ CHANGELOG.md (Keep a Changelog) ships with the app; after an update Ambio shows that version's section once as What's New (Help → What's New any time); contributors add a line per user-visible change
- ✅ Database downgrade guard: `PRAGMA user_version` stamped with `db.SchemaVersion`; a newer database is refused with a clear message. **Bump `SchemaVersion` whenever `migrate` changes.**

### When it breaks
- ✅ archd auto-restarts with backoff (5 in 60s), the open project is re-registered, and the UI says what is happening; gives up loudly with "Try again"
- ✅ Port-in-use and repeated crashes explained in plain language
- ✅ Launch-failure dialog written for users (build instructions only in dev)
- ✅ Log files (main, archd, renderer warnings/errors) in `~/.ambio/logs`, 2 MB × 3 each
- ✅ Report a Bug / Copy Diagnostics / Open Logs on the launcher, the archd failure notice and the crash screen (Help menu later)
- ✅ Crash screen rewritten for users: code and map are safe, Try again, report, details folded
- ✅ Crashes captured locally (Electron minidumps, never uploaded) and counted in diagnostics; uncaught errors in the main process and the window are logged
- ✅ Daemon discovery and graceful agent behaviour when the app is closed (§4)
- ✅ Ports: archd prefers 7743-7745 and, when another program holds one, binds a free port and publishes it in `daemon.json`; the app, renderer and MCP server follow it. archd also takes an OS lock on its data folder, so two daemons can never share the databases

### Leaving
- ✅ "Remove Ambio from agents": per agent on Connect an Agent, or all at once in Settings → Agents. Removes only the `ambio` entry and Ambio's workflow files; leaves files it cannot parse untouched, and keeps config or skill folders another still-installed agent shares
- ✅ Settings → Privacy & Data → Delete all Ambio data (native confirmation, stops archd, restarts fresh)
- ✅ Uninstall per OS documented in the README

## 7. Design notes (not built; the work items are in WORK.md)

### Maps committed to the repo (`.ambio/` in the project)
Decided on 2026-12-19 in §1. The original tradeoffs follow.

The question: should a project's map live in the repository, so cloning a repo brings its architecture with it?

- **For:** teams and open-source projects share one map; the map is versioned with the code it describes; agents on CI or another machine read the same systems; strong growth loop (a public repo's `.ambio/` advertises Ambio).
- **Against:** SQLite does not merge. Two branches that both move a node conflict as a binary file. A text format (one JSON/YAML file per system and sheet, stable ordering, positions rounded) would merge, but it means a serialization layer and a merge story for every table. Index data (symbols, edges) is derived and must stay out of git; only human intent (systems, names, layout, sheets, decisions) belongs in the repo.
- **Business overlap:** shared maps are the core of the paid collaboration tier. A committed `.ambio/` is free collaboration through git. That is fine and probably good for adoption (it is how people will first share maps), as long as the paid tier offers what git cannot: live presence, comments, review workflows, cross-repo maps, hosted agents, org history. Decide deliberately before building either.
- **Suggested shape if pursued:** `.ambio/map/` text files for intent only, written on save and read on open; the local SQLite stays the working copy and index; a `.gitattributes` merge driver later. Opt-in per project ("Share this map with the repo"). Start read-only (import a committed map) before write-back.

### Multiple windows
Today one window shows one project; opening another replaces it.

- **Needed for:** comparing two projects, a map on one monitor and review on another, two repos an agent works across.
- **Cost:** main assumes one `mainWindow` and one `activeProject` (IPC handlers, menu state, the token-injection hook's `webContentsId` check, the MCP `active_project.json` pointer, dock/jump list, resume). Each becomes per-window state. archd already serves many workspaces at once, so the backend is ready.
- **Open decisions:** which project agents act on when two are open (today `active_project.json` names one; agents could instead name the project, or follow the focused window); whether a second window of the *same* project is allowed (probably yes, read-only views like review); window restore on relaunch.
- **Suggested order:** make agent project selection explicit first (it is also needed for multi-root), then per-window state in main, then File → New Window.
