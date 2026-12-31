# Ambio - architecture

How the code is put together today. Verified against `main` on 2026-10-20.
What the product is: [PRODUCT.md](PRODUCT.md). Open work: [../WORK.md](../WORK.md).
Keep this document current: when you change a component's responsibility, a
data flow or a limit named here, update it in the same change.

---

## Public website

`site/build-pages.py` combines `site/pages/` and `site/layout.html` into the
checked-in pages and sitemap in `site/public/`. The `ambio-site` Worker serves
that directory as static assets on useambio.com and www.useambio.com. The
homepage inlines the Index Daemon illustration from `site/model.svg`. Selecting
a building opens its files alongside the same map. A wireframe opens the
proposed Rules Engine from the walkthrough. The Investigations section lazy-loads the desktop
`CasePanel` and case reducer in a shadow root. `site/replay/` supplies recorded
experiments and a local replay store instead of a connected workspace. Source
links show the example’s Python file. The build copies desktop connector
marks into the scrolling list of supported clients.

The inline walkthrough loads a silent clip from the launch film near the
viewport. Reduced motion and data saver users start playback manually. The
static host returns the whole MP4 for byte range requests, so `site.js` fetches
it once and plays it from a local blob URL for chapter seeking. The full film
remains a separate on-demand video with native controls.

The apps link directly to /privacy, /terms, /refunds and /support. Prices and plan
limits are static copy and need updating alongside product changes.

Scripts, fonts and media use the site's own origin. The theme button stores
only the chosen appearance locally. `public/_headers` sets the CSP and
`no-transform` to keep Cloudflare from injecting analytics. No requests to the
accounts or relay services are needed. See [site/README.md](../site/README.md)
for the browser checks and deployment.

## Project workbench chrome

`index.html` paints the startup splash outside the React root. It stays visible
while `App` resolves a launch request or decides whether to resume a project.
The splash hides when the launcher, project setup, or workbench renders.
Session resume reads the recorded project before probing its folder. An
ordinary launcher start skips the resume folder probe. Recent-folder checks
run asynchronously, and launcher map summaries use temporary read-only SQLite
connections for closed current-schema maps. SQL aggregates supply the counts
and activity timestamps. The launcher limits summary requests to four in
flight and publishes each result as it arrives.

Electron starts archd while the renderer loads. Project registration waits for
the ports published by the desktop's daemon. The WebSocket can listen for
progress during registration, and downloads the initial map once registration
has validated it. Changes received during the download are replayed after the
snapshot. When live updates are unavailable, the HTTP fallback loads the map
and yields to the WebSocket when it reconnects. Reconciliation only
invalidates the renderer's baseline when the
graph may have changed. Old maps migrate on open, and current-schema maps
skip migration work. Map integrity checks and pre-change backups still run
when a project opens.

The initial renderer bundle contains icons for supported languages and the
shipped infrastructure registry. Custom registry icons load from smaller
bundles as needed. Files and diffs load their editor code on first use. The
startup Playwright check budgets the JavaScript loaded by the launcher.

`WorkbenchTitleBar` supplies the wordmark and application menu for the launcher
and setup screens. Setup and review show progress in the page itself. On
Windows, Electron reserves the bottom two pixels of the title bar for the
underline below the native window controls. `UpdatePill` sits beside the window
controls there and in the workbench toolbar while an update waits.

The launcher’s Open Codebase dialog can pick a local folder or clone a Git
remote into a new subfolder of the selected location. The main process runs
system Git with its configured credential helpers and SSH settings, and both
paths use `registerFolder`. Opening an unmapped folder from anywhere (Home,
Open Codebase, File → Open Folder, a folder drop, or CLI `ambio <dir>`) routes
through `routeProjectBySourceBoundaryState(..., { preferSetup: true })` to start
`ProjectSetupScreen`, ignoring any background `indexed` state left by prior
quick-file opens (`resolveProjectSourceBoundaries`). Only launching a file
inside a registered unmapped project when no project is active opens that
project straight in Code with the Files explorer while archd indexes with its
built-in exclusions; `ProjectConfig.openedForCode` records that direct entry
separately from source-boundary and mapping-review completion, and confirming
project setup clears `openedForCode` to run agent mapping and review.
The Floor offers Map Project, which opens the source-boundary setup if needed,
then the existing agent mapping flow and Mapping Review. The project workbench
stays mounted behind those screens, so returning preserves the editor and canvas.
The clone dialog receives recognized Git progress stages and percentages from
the main process. For silent transports, the first object file signals that
the download has started. The dialog shows an activity bar while Git has no
percentage to report.

`ProjectSetupScreen` edits the display name in both initial setup and Project
Settings. Confirmation trims the name and saves it with the source boundaries;
blank names cannot be submitted. Electron's folder registration reuses a known
project's saved name, so Open Codebase does not reset it to the folder name.

A new project's setup leaves out, by default, what is not the project's own
code (`electron/scopeDefaults.ts`), and each row says why: a virtualenv by any
name (`pyvenv.cfg`) or Conda environment, a coverage report, .NET `bin`/`obj`
output, Unity's `Library` (all judged by what the folder holds); anything a
repository's `.gitignore` ignores (asked of Git, so nested ignore files and
Git's own rules apply), a linked worktree sharing a Git common directory
with a checkout already included, and a plain copy of one (most of its
layout and sampled files at the same paths). A few names are skipped on sight
(`DEFAULT_SKIPPED_DIRS`). The count (`electron/scopeEstimate.ts`) applies the
same rules below what the tree shows, and confirming saves what they left out
as exclusions, so what is indexed is what was counted. Rows shown checked are
always read; Project Settings keeps the saved choices and adds nothing.
Separate clones and forks count independently, even at identical commits.

archd itself skips files that start with a code generator's notice ("Code
generated ... DO NOT EDIT", `@generated`, `<auto-generated>`, protoc, Django
migrations; `internal/indexer/limits.go`) in every project, and the count
mirrors it. Excluded files, not only folders, are honoured by a full index.

Electron queues ordered file and folder requests from native dialogs, desktop
drops, command-line arguments, Finder and the `ambio:` protocol, and routes
path requests through `resolvePathLaunch` (`electron/launchRequests.ts`). When a
project is active, files inside it open as project tabs, while files outside
it (even inside another registered project) open as external `standalone` tabs
in `SourceTabs` without closing the active project. With no active project,
external launches of a file inside a registered project open that project in
Code, while loose files (and in-window standalone opens) stay in
`STANDALONE_EDITOR` with no Map access. `editorFiles.ts` serves UTF-8 text
outside the index, validates resolved project containment, and checks the disk
hash before saving. Indexed tabs keep the archd source API and their map actions.
The Windows installer and macOS bundle declare alternate document handlers.
The `ambio` terminal command starts the app with its arguments. On Windows the
assisted installer (`resources/windows/installer.nsh`) writes `bin\ambio.cmd`
and `bin\ambio` beside `Ambio.exe` and, if chosen on its options page, puts
`bin` on the user's PATH with `resources/windows/ambio-path.ps1`; its
uninstaller removes the entry, and updates leave it alone. Settings → Advanced
(`electron/cliLauncher.ts`) reuses that folder, or writes its own for a zip
copy, and runs the same script; elsewhere it links into a writable PATH folder.
The AppImage offers a per-user desktop entry in Settings → Advanced.

`Toolbar` keeps selection, Review Changes, Investigations (saved investigations,
`InvestigationsMenu`), the active sheet name, Search, Fit and Message Agent
visible. Review Changes highlights while its panel is open (`historyStore`);
the shared command toggles it in Map and in Code. The
current project's saved display name is a `ProjectSwitcher` button just left
of the branch control. It follows project changes and truncates long titles
with the full name on hover. Opening it reads the project registry and choosing
a project uses the same `App` navigation as File's Open Recent. There is no
permanent status footer or idle indexing label. The Floor name appears only in
the left rail. `shared/appMenu.ts` supplies Tools
commands for recording and saved investigations, Agent → Architecture Draft for
draft recovery, and Help → Getting Started for the tour. The tour runs in the
tutorial project, Harbor: its source (`resources/tutorial/harbor`) and map
(`resources/tutorial/harbor.ambiomap`) ship with the app, and
`electron/tutorialProject.ts` installs them on first use by copying the source
into the app-data folder, creating a local sample Git repository when Git is
available, and relocating the imported map before the daemon reconciles its
files. `npm run build:tutorial` uses a private daemon to index and seed the
sample, then exports the map with
machine paths replaced by a placeholder. The generator places every system and
file itself, because default packing orders equal boxes by id and ids are new
in each build. Its investigation is recorded by really running Harbor's
pricing, and the build stops if the runs no longer tell the story the tour
does. `shared/tutorial.ts` defines the
stops and their chapters. Resets delete Harbor through `electron/removeTree.ts`:
Electron's `rmSync` refuses Git's read-only object files on Windows. Harbor stays registered for the workbench and daemon, while recent
project queries and menus exclude its bundled project ID. `TourCard` spotlights surfaces marked `data-tutorial-target`, limits
pointer and keyboard input to lesson actions, and keeps its guidance visible
alongside project Search and Code. Search uses its normal index and limits
navigation to the practice symbol. `tourDemos.ts` opens and cleans up examples
in sequence. The Code and terminal lesson waits for the terminal sidebar
layout to settle before switching away. Harbor’s shell ends when its
sidebar closes so it releases the sample folder before a reset. The Branches
and Investigations lessons share a card position where the popover fits beside it. The first-run curtain can skip Harbor installation, and the
tour keeps Exit tour available. The Floor’s native drag and drop limits the
receipts.ts exercise to the designated file and destination, using ordinary
placement and meaning edits. `useTutorialChat` feeds a local turn to the
normal `SendToAgentDialog` composer and `ChatTranscript`. It publishes ordinary
agent file activity to the map for thoughts, reads, and a simulated edit. Its
question is a local one in `agentQuestionStore` (`pinLocalQuestion`), so it uses
the ordinary map tag and never reaches the daemon.
The live Floor shows the completed Loyalty system while the native Turn
details shows the sent sheet and comparison. Refunds uses the regular
sheet approval controls. `tutorialStore` remembers the offer and stop.
`panelStore` remembers only
the Sheet Rail and Detail Panel; older saved footer preferences are ignored.

`ProjectActivity` routes reads lasting over 1.5 seconds to the existing
interruption lane with progress and Stop. Lost live connections get a recovery
notice after 3 seconds, suppressed while Electron reports a daemon restart or
failure. Successful reconnection/read completion clears these notices.
`ProposalDraftProgress` uses the same lane on the workbench, while preserving
inline progress on initial project review. Dismissed drafts can be recovered
from Agent. The queue ranks progress below decisions, failures and invitations;
only one notice occupies the canvas at a time. Recording controls appear while
recording, starting, saving or offering the saved capture for replay.

## Desktop appearance

Settings → Appearance saves `theme` in the app settings file. Missing and
invalid values resolve to System. The main process sets Electron's
`nativeTheme.themeSource` before creating a window and updates the native
background and Windows caption overlay when the effective scheme changes.
The caption palette still honors the tour's dimming and the measured caption
height. `windowAppearance.ts` supplies the two startup palettes to Electron
and to Vite's inline boot style, so the splash paints before React.

The renderer uses the document's color scheme and `light-dark()` to repaint
shared surfaces, body portals and the canvas. `appearance.css` defines the dark
roles every stylesheet pairs with its light paint: near-black neutral stock in
the manner of VS Code's Dark Modern, separated by brightness and hairlines,
with Ambio teal for interaction and selection and other hues kept for status.
The Floor and sheet stock blocks in `global.css` carry both themes' values, and
`src/renderer/canvas/canvasInk.ts` paints authored system colours (lifted on
dark stock, mixed as authored into frame fills). Brand marks follow the theme
on their own: `src/renderer/brandInk.ts` paints infrastructure and language
marks with the registry's `darkColor`, or lifts a colour that would not reach
3:1 on dark stock, and `ConnectorLogo` draws black client marks light and
swaps in the reversed Ambio mark under the dark scheme. CodeMirror keeps Dark Modern
syntax. Open xterm instances apply the new terminal palette in place when
Chromium's media query changes.

## Integrated terminals

`TerminalPanel` is lazy-loaded from the toolbar. A sidebar error boundary keeps
load and render failures inside Terminal, where it can still be hidden.
`useWorkbenchSidebars` owns
the open state, order, displayed widths and persisted preferences of both
right sidebars. The separate `ambio:workbench-agent-width` and
`ambio:workbench-terminal-width` keys carry forward the previous shared width.
The common resize handle measures drag distance from the panel's own left edge.
The layout converts the window-relative snap points into widths using the
panel's right edge, accounting for any sibling to its right, and passes the
reachable widths to `SidebarResizeHandle`. The handle snaps within 12 px,
pulses at the edge on capture, and releases beyond 24 px. During a drag,
it applies the latest width to the
shared CSS inset at most once per animation frame. React commits the final
width and saves it on release. The conversation clips the transcript at its
starting wrap width during the drag. Terminal holds its rows and columns and
reveals the selected tab at the final width. Width-only camera moves keep
viewport and culling updates while skipping semantic zoom work. In the normal layout the stack preserves room for the workbench (`260 px` on Map, or `530 px` / `580 px` in Code when the explorer or Review Changes is open alongside the editor, `320 px` when collapsed) so sidebars cannot cover Review Changes or squish the explorer. Terminal has a 180 px minimum and Message
Agent has a 360 px minimum when space permits. Each keyed panel keeps its
React state as it moves when the other panel opens or closes. Registered CSS
widths animate each slot and sum to `--workbench-sidebar-inset`, which also
sizes Map and Code.
On Map, `WorkbenchSidebars` also supports a transient `mapCollapsed` layout.
The panels fill the window, less the left drawer when it is open; the layout is
computed for that width (`useWorkbenchSidebars(minWorkspace, drawer)`). The map stays mounted
and hidden at full width so the camera never has to fit a zero-width canvas.
When the panels
resize together, `data-sidebar-resizing` lists both so the transcript and
terminal defer reflow until release. The rail layout leaves saved widths
intact. Restoring Map or switching to Code fits those widths again.
Closing content is inert and moves underneath any panel to its right.
Reduced motion applies the new widths immediately.
`useCanvasResizeCamera` observes the workbench canvas width
and translates the React Flow viewport by half the width delta. It applies any
pending shift after an active camera move and keeps the saved Floor viewport in
sync while a sheet is showing.
The two headers share a 34 px height and action styles: Message Agent keeps
the conversation switcher on one line and replaces the generic badge with
`ConversationClientIcon`, which shows the selected or used client logo and
splits diagonally with `/` cuts when multiple clients run in a conversation.
A team conversation (or a new one with a team chosen) splits it between the
team's lead and role clients (`teamClientIds`) before any task runs, and the
agent menus draw a team the same way with `SplitClientLogos`.
Terminal tabs scroll
horizontally within the top bar while the actions stay visible. Long labels
truncate with their full text on hover. Selecting a tab or resizing the sidebar brings the
active tab and its close button into view. Shell selection and discovery live in the options menu using the shared `Select` dropdown.
The shared `view.terminal` command uses Control+backtick on all platforms. Shell
tabs stay mounted and process output while hidden. Terminal keeps bounded xterm
scrollback with a hidden vertical scrollbar, matching `#202b28` viewport background, and a one-pixel fitting gutter.
The terminal mounts inside the screen padding so xterm fits within the visible area.
The shell picker remembers its preference; discovery covers Windows PowerShell,
PowerShell Core, cmd, Git Bash, installed WSL distributions, Unix login shells
and PATH shells. A native executable picker saves custom shells per machine.

`electron/terminals.ts` owns native `node-pty` sessions; typed preload IPC exposes
session operations, shell discovery/selection, clipboard paste and events. Starts resolve a registered
project's current root and a discovered shell in main, never a renderer-supplied
command or directory. Data acknowledgements pause/resume PTYs to bound outstanding
output; hidden tabs continue consuming it. Closing a tab, leaving the workbench,
reloading, renderer crashes, window close and quit dispose the owned shells.
Sessions do not survive app restart. `node-pty` and its native helpers are unpacked
from ASAR in packaged apps; xterm is bundled in a separate renderer chunk.
Reusable tasks, server lifecycle and agent terminal controls remain tracked in
`agent-execution-workspace` in WORK.md.

## Browser panel

`BrowserPanel` is the third workbench sidebar, lazy-loaded from the toolbar
like Terminal and kept mounted while hidden. `useWorkbenchSidebars` handles
any number of panels: `open` and `order` list them left to right, a panel
moves to the right end when it opens, and the panel beside the map gives way
first when a new one needs room. On the rail every panel after the leading one
keeps its width and the leading panel takes the remainder.

Each tab's page is a `WebContentsView` owned by `electron/browserTabs.ts`, not
DOM. Pages use one persistent session (`persist:ambio-browser`) with no
preload, the OS sandbox, a user agent without the Electron and app tokens,
and no permissions beyond writing the clipboard. They may navigate only to
`http(s)` and `about:blank`, so the app-wide `will-navigate` guard skips them.
New windows come back to the renderer as tabs. The renderer measures the
panel's page box (clipped to the sidebar's visible width and the window),
follows it frame by frame while it moves, and sends the rectangle in CSS
pixels; main scales by the window's zoom factor. Only one tab is attached
to the window at a time. Because the view sits above the window's HTML,
the renderer swaps in a `capturePage` picture whenever a dialog, menu or
list overlaps the box or a divider is being dragged. Keys pressed in a page
reach `before-input-event`: browser keys are handled there, and Ambio's
command accelerators (except the ones pages need) are forwarded as
`menu:command`. Tabs belong to the workbench renderer and close with the
project, a reload, a crash, window close and quit; each project's tab URLs
are saved in local storage and load when first shown. Agent control of
the panel is tracked as `browser-agent-control` in WORK.md.

Main routes every link the workbench window opens (`setWindowOpenHandler` and
`will-navigate`) through `openLink`: `isLocalUrl` addresses go to the renderer
as `browser:open-request`, everything else to `shell.openExternal`.
`browserLinks.ts` queues requests for the panel and asks the toolbar to open
it; with no workbench mounted it hands the URL back to main for the default
browser. Terminal registers an xterm link provider over `webLinksIn` and calls
`window.open` on Ctrl/Cmd+click, so its links take the same route. `electron/browserData.ts` keeps history (2,000 pages, ranked by
address prefix, title words, visit count and age) and per-host zoom in
`~/.ambio/browser.json`, written at most once a second and on quit.
Downloads use the session's `will-download`: `uniqueDownloadPath` picks a free
name in the Downloads folder and progress reaches the tab's renderer at most
four times a second. The new tab page probes common development ports on
`127.0.0.1` and `::1` (skipping archd's and the renderer dev server's ports)
and reads each page's title. Clearing browsing data clears the session's
storage, cache and auth cache plus `BrowserData`, without reloading open pages.
Find in
page uses `findInPage`; Ctrl+F inside a page arrives through
`before-input-event` and the result counts through `found-in-page`.

Agents drive the panel through the `browser` MCP tool (`mcp/browserTool.ts`),
which posts to a loopback endpoint in main (`electron/browserAgent.ts`) found
through `~/.ambio/browser-endpoint.json` (written with mode 0600 at start,
removed on quit, bearer token per run). Calls are keyed by caller (Ambio's
thread, else host and process), so each agent keeps its own tab. An agent's tab
uses the `persist:ambio-browser-agent` partition unless the `agentBrowser`
setting is `shared`; `off` refuses every call. Using one of the person's tabs,
and every upload, asks through a message box first. Main creates the tab's view
and sends `browser:agent-tab`; the workbench adopts and selects it and answers
`browser:agent-tab-shown`, or false with no project open, within five seconds.

Pages are read in isolated world 1077: a walk of the visible DOM, same-site
frames included, gives text lines, headings and numbered controls whose
elements stay in that world. Clicks are `sendInputEvent` mouse events at the
control's centre (a direct `click()` when something covers it, it sits in a
frame, the page is emulated or off screen), typing is `insertText` after
selecting the field, keys are key events, select sets the value and fires
input and change. Each action waits for any navigation it starts, then returns
the page again, 6,000 characters at a time. `PageDevtools`
(`electron/browserDevtools.ts`) attaches the debugger on first use, after
loading `about:blank` into a view that has never loaded anything (the protocol
does not answer before that): network requests from `Network.*`, `evaluate`
through `Runtime.evaluate`, `emulate` through `Emulation.*` (device metrics
scaled to fit the panel, refitted when it resizes; colour scheme lifted with
an empty feature list), uploads through `DOM.setFileInputFiles` on an element
the reader marked, and screenshots through `Page.captureScreenshot` (capturePage
when that fails), resized to 1,280 px wide and saved under
`~/.ambio/browser-screenshots` (the last 40 kept).

Every panel page loads `electron/browserPagePreload.ts`, which replaces alert,
confirm and prompt in the main frame with a synchronous call to main: Electron
otherwise answers them with cancel in a WebContentsView and shows nothing.
While an agent drives the tab, main answers at once (dismissed unless the agent
chose accept) and the next read reports it; otherwise the panel shows the
dialog as an alertdialog and the page waits until the person answers. A tab's
`control` is `agent` once an agent acts in it; `before-input-event` key downs
and `before-mouse-event` mouse downs and wheels that are not within 400 ms of
the agent's own input make it `person`, and agent actions are refused until the
person hands it back. Commenting on a page runs a picker in isolated world
1078 that swallows the page's mouse events, resolves with the element (role,
name, a short selector, text) or dragged area, and does not count as taking
control; the panel captures that area with `capturePage`, saves it as an
attachment and sends it with the note through `ambio:open-agent-dispatch`.
Images and files in a conversation reach the message the same way
(`components/messageFiles.ts`), from their right-click menu (`fileMenu.tsx`) or by
dragging them to the message box. *Copy image* puts a PNG on the clipboard through
`clipboard:write-image`. On the phone, holding an image offers the same
(`mobile/src/ui/ImageMenu.tsx`). An image opens large in `ImageStage.tsx`, whole at
first, with zoom and pan worked out in `imageView.ts`; the phone uses `ZoomImage.tsx`.
Only http and https addresses open, plus HTML files on this computer: another
scheme is refused rather than searched for, and `file:` never opens. An HTML
file (from a reply's `![caption](page.html)`, `browser:open-page`, or the
agent's `open` with a full path) gets an address `ambio-page://<random>/` for
its folder (`electron/browserPages.ts`), served by `protocol.handle` on the
panel's two partitions only, never the workbench's. It serves files inside
that folder (symlinks resolved, nothing above it) for the life of the run.
Electron neither applies CORS to a handled scheme nor passes it an Origin, so
`webRequest.onBeforeRequest` cancels every request for such an address except
a main-frame load and requests from a frame of that same address;
`will-navigate` lets only a page's own address reach it.

## Integrated coding conversations

Conversation presentation (`store/conversationPreferences.ts`) stores custom
names and read watermarks per workspace/thread in renderer local storage.
Unread replies drive the Sessions button's dot (`sessionsNotice`). `inboxModel.ts` treats any answered turn
as complete. Review Changes shows recorded code and map changes by conversation.
`AgentTurnDetails` displays sent-plan comparisons, session notes and saved
reports or feedback. Send feedback as a new message in the same conversation.
All delivery clients and Ambio chat render through `AgentTurnCard`. A finished
turn presents its final answer once. The activity disclosure opens to the
ordered reasoning, interim updates and tool calls reported by the client.
Only consecutive tool calls are grouped. A call alone and a run of them share one
row layout, on one line cut to fit; opening a row shows it in full. Individual calls show their recorded
input, output or diff when available. Copilot's print fallback reads its JSON
stream to keep tool calls and results in the same timeline. Ambio chat reads
elapsed time from the harness timestamps and keeps older transcripts readable.
Notification clicks carry the
workspace and thread through preload, opening the project and exact conversation.
Native chat lists refresh from saved metadata while the panel is closed, without
starting the harness. Rename is presentation only; deletion removes the native
saved transcript/index and/or an idle work-order thread through
`DELETE /api/canvas/conversation`. Active/queued threads refuse deletion until
stopped. Replies, claims and review events cascade with the thread; sheets,
code, work-session attribution and the structural journal remain.

The shared agent workflow and every turn's prompt carry one response guideline:
use names and artifact links, ordinary architectural language, and concise
results. `AgentMessageContent` turns known system/sheet references into map links
and keeps internal identifiers out of prose while preserving code blocks.


Ambio chat is one client in the agent panel's picker (`@chat`), beside the CLIs
Ambio can run. Its conversations are listed with the work-order
threads; `useAgentChat` and `ChatTranscript` (`AgentChatPanel.tsx`) supply the
sending and the streamed transcript. Every turn goes to the chat directly with
what was attached (DECISIONS 2026-11-23); work orders an older Build turn created
carry the thread `chat:<conversation>` and are still shown inside it. `electron/agentChat.ts` manages one authenticated
loopback OpenCode server per project, persistent harness sessions, streamed text,
tool activity, questions, approvals and cancellation. The pinned platform binary
is copied to `out/agent` by `scripts/build-agent.mjs` and packaged as a resource.
Settings → Connections holds ChatGPT account, usage and default model controls
and the saved API connections (`ChatProviderSettings`). The composer remembers
the project’s last connection independently of the client and reads the service
from older `@chat:<service>` preferences. An existing chat keeps its persisted
provider ID. The shared composer menu adds a Connection row between Client
and Model for Ambio chat. The Model row shows only that connection's catalog.
When Ambio chat is the project preference, reopening a CLI conversation uses
its most recent run to resolve the client for the composer.
Settings → Agents (`AgentConnections`) manages CLIs Ambio runs and agents in
other apps, and keeps missing clients visible. Setup (`AgentSetup`) shows the
same agents as steps: sign in, try it, map. Both read `useAgentStatus`
(`store/agentStatus.ts`), and one function decides what an agent's state is
(`src/shared/agentReadiness.ts`). Green means it can be messaged now, yellow
that something is left to do, red that it cannot start, grey that it is not
installed. Ambio in an agent's own sessions is a separate switch that never
changes the color. Cursor is the exception: its CLI reaches Ambio only through
Cursor's settings, so that is a step.

CLI versions (`electron/agentVersions.ts`): Ambio reads each installed CLI's
version, looks up the newest one, and updates it the way it was installed: npm
for an npm install, its own `update` command for its own installer. For an
install another package manager owns (Homebrew, WinGet, pnpm and others) it
shows the command instead. While *Keep agents up to date* is on, idle agents
that are behind are updated a minute after start and every four hours. A turn
sent during an update waits for it (`settled`), an agent at work is never
updated, and a failed update is tried again after a day or on a newer release.
An update runs on its own, so closing Ambio does not leave a CLI half installed.
`agent-updates.json` in the settings folder keeps the last attempt. A CLI
whose newest version nothing publishes is asked to update itself once a day.
Claude Code's own channel and its settings that turn updates off are respected.
Tests never update or look anything up.

Models: `electron/agentModels.ts` lists what each agent Ambio runs can use, read
the way that agent publishes it (Claude Code's aliases, Codex's
`~/.codex/models_cache.json`, Copilot's `models.list` over its headless connection
(`electron/copilotHeadless.ts`: what the signed-in account is offered; a Copilot too old for it falls back to `copilot help config`), an empty `agy acp` session, Grok's
`modelState` or `x.ai/models/list` before any session (`electron/grokHeadless.ts`; `grok models` for an older one), and Muse MSP
`model/list`), cached per
session (`agent:models`). A delivery request may carry a model, which each
driver passes with its own flag. Ambio chat services keep the models found when
tested, and a turn may use any of them. A model may list thinking levels
(`ModelOption.thinkingLevels`: Antigravity's and Grok's per model, Codex's
`supportedReasoningEfforts`, Claude Code's `--effort` levels, and Ambio chat's
ChatGPT models from the catalog's `supported_reasoning_levels`, kept per
connection as `ChatProvider.thinking`); a request's level is honoured only when
its model lists it. Ambio chat declares each such model's levels to OpenCode as
model `variants` and sends the chosen one as the prompt's `variant`; API-key
services list no levels, so their models get none. Agent, model and level are chosen in
one composer control (`AgentSetupMenu` in `AgentDelivery.tsx`) and in setup,
remembered per agent. A model is shown with its exact version: Claude Code
reports what each alias means today (`claudeModels`), the default is named
rather than called "Default", and a finished turn keeps the model that
answered (`usedModel`), which an alias alone cannot say later.

Grok Build runs `grok --sandbox <profile> agent --no-leader [--model …] stdio`
through `acpClient.ts`. It opens the session with the CLI's existing account and
never asks Grok to authenticate, which can open a sign-in page by itself; the
one exception is an API key, after Grok refuses a session for want of one. A
refusal ends the turn with an offer to sign in. Each session receives explicit Ambio
host and workspace identity. `/plan` and guided setup mapping request the
read-only profile and refuse ACP file-edit permissions. Ordinary turns use the
unrestricted profile. The driver rejects read-only launches on native Windows,
where Grok can start ACP without enforcing that profile, and requires executable
`bwrap` on Linux. If Grok reports a sandbox startup failure, the runner closes
the protocol and terminates the process. Every protocol carries its request in the prompt. A
mapping turn's MCP server also gets the attempt and its scoped credential
(`mcpEnvironment` in `agentDrivers.ts`).
Muse Code runs `muse serve` through `museClient.ts`, implementing Meta's
published MSP v1: initialize, session start/resume with MCP overrides, model
selection, item events, turn completion and interruption. A resumed session
must match the project root. Muse takes a session's own MCP servers only from
a client that requests `sessionMcp` when it connects. It sends each approval
and question twice, as an event and as a request that wants only a receipt;
Ambio asks once at the permission desk and answers with `approval/decide`
(always one of the choices Muse offered, once rather than for the session) or
`userInput/answer`. A command of several parts is asked about part by part.
`userInput/engaged` stops Muse answering its own question. A turn sent with no level, and
a mapping turn, runs with `allowAll` in Muse's own sandbox. `turn/steer` carries corrections: one counts as sent when Muse shows it as
a user message, and one too late for its turn begins another, which stays part
of the same reply. A skill is an input part of its own, run before the message
under it. A Muse /plan turn relies on the prompt's instruction; there is
no claim of an enforced read-only sandbox for it.
On Linux, a sandbox launch failure reports bubblewrap and user-namespace recovery.
Grok's model and thinking level go together in `session/set_model`
(`_meta.reasoningEffort`); its launch flag for the level does nothing.

Grok Build 2.x may be installed as `agent-host` and may take over Cursor's
`cursor-agent` command. `findDeliveryCli` finds the first, after `grok`, and
does not take the second for Cursor.

Grok initialization uses a 30s deadline, while session new/load/
resume allow 120s for MCP startup. Startup timeouts do not trigger a second
session or suggest signing in. Muse starts plain `serve`; `allowAll` affects
approvals and leaves the configured sandbox/profile in place. A separate native
`denyUnmatched` probe tests tool access and actual edit refusal; it is not
assumed to be a read-only policy.
Both drivers reuse DeliveryRunner's receipts, session storage and Stop;
neither copies vendor credentials into Ambio chat. Native account validation
is tracked in [testing/GROK_MUSE_CLIENTS.md](testing/GROK_MUSE_CLIENTS.md).

Setup's "Map with <agent>" (`src/renderer/screens/MapWithAgent.tsx`) creates
one durable **mapping attempt**, then starts a managed CLI or a dedicated native
chat runtime. This is a finite mapping task, distinct from ordinary Propose
conversations. External apps remain available on the canvas; onboarding only
uses agents Ambio can stop. The mapping brief requires complete source coverage
and notes before the final submission.

A managed mapping run goes through the same delivery path, and so the same
connections, as a conversation turn (Claude stream-json, native Codex App
Server, ACP), always at full access, since setup shows no
permission cards. Setup feeds delivery events and Ambio chat parts into the
same `AgentTurnCard` as Message agent. Its transcript uses the same Markdown,
collapsible steps, tool labels and details. Canvas references stay readable in
setup, where there is no canvas to navigate to. Items keep their ids as prose
streams and tools return results, so each poll rereads the visible window of
up to 600 items. Setup owns the draft counts, session status and recovery controls.

If an Antigravity ACP prompt returns before submission and its process is
still open, `DeliveryRunner` keeps it waiting for **Continue mapping**. The
launcher checks that the attempt is still open before sending a follow-up in
the same ACP session. The agent keeps its conversation, draft and credential.
Stop and submit still seal the attempt and terminate the process. After the
process exits, **Start over** creates a new attempt and a fresh agent session.
The initial brief and follow-up direct the agent to save small chunks with
`edit_systems` and keep scratch work out of the project.

Every Ambio tool call any agent makes is recorded from one wrapper in the MCP
server (`mcp/agentAction.ts`): its kind, the map nodes it touched (ids at the
top of its arguments or inside batches of edits), one line on what it was
about with system names looked up, and its arguments and result, trimmed, as
`detail`. archd stores it (`agent_actions`) and broadcasts `agent:action`,
which lights up what an agent reads and may start an investigation
recording. An agent Ambio runs already shows these calls in its own turn, so
Message agent shows the record only where no Ambio run does
(`components/outsideAgentActivity.ts`): a call belongs to an Ambio run when
the same agent had a run at work then (from its start to a minute after its
last event). A turn an outside agent took before 2026-11-16, from a handoff or
while watching, gets its work sessions' calls as its steps; outside work in no conversation
is grouped by agent, work session and pauses over 15 minutes, and the last
two hours of it sit as one line each at the top of the panel
(`OutsideAgents.tsx`). Steps expand to their inputs, outputs and changes.
This replaced the Agent Log panel (DECISIONS 2026-11-11).

Native file tools in Ambio chat and agents Ambio runs also supply structured
`AgentFileTarget` records. The chat harness's live tool-part updates and
the delivery runner publish `AgentFileStep` over Electron IPC while the
conversation is closed. They retain the same targets in saved tool steps.
Drivers extract paths from tool arguments, locations, patches or structured
read actions, including [Muse session tool items](https://meta-models.github.io/muse-code-sdk/1.4/generated/msp/types/item/).
A transport that sends only text has no read target. Electron
scopes targets to the actual checkout. The renderer matches indexed absolute
paths, so the same relative path in another checkout cannot light the Floor.
Shell commands name no files, so `shared/shellWork.ts` reads them from the
command: the paths it reads, changes or lists, those in the scripts it
carries, and whether it runs tests or Git. `shared/agentWork.ts` turns any
tool step into that same work; a driver attaches it to the step.
Each step also names its agent host, and a turn's end is published as a step
with `ended` and its outcome. The store folds steps and MCP actions into one
pointer per conversation (`canvas/agentCursors.ts`). The MCP server of a turn
Ambio runs is told its thread (`deliveryPlan`), so its calls name it; a call
naming none joins the pointer of that agent that is calling Ambio, else the
latest, else gets its own. `canvas/agentStops.ts` finds the named paths among
the project's files and makes one stop of one or more steps: at most one place,
and a short phrase. A whole path (also one written `~/...`) in another checkout
or a plain copy of the project is found by the path it ends in.
A pointer whose turn is running (`workingCursors` in `graphStore`) or that asks
something is never let go for being quiet; one whose listed session runs no
turn (`overCursors`) leaves after four seconds. One subscription times every
pointer change, so no caller can leave one untimed. Stops play one after another
(`runTimelines`) only while the window can be seen: hidden, its timers are
throttled to as little as one a minute, so `catchUp` shows the last at once.
`agentCursorPlan.ts` resolves each pointer's place to a spot in map
coordinates, and holds the label's sides, the edge and the flight.
`AgentCursorLayer` draws them in screen space, projected through the camera by
one animation loop that runs only while something moves.
Active writes show their target when known. A file patch can link to a conversation
step when there is one compatible, nearby reported write for that path and
one corresponding change. The indexer alone animates changes.

`internal/db/mapping_attempts.go` owns the attempt lifecycle (schema v11): one
unfinished attempt per workspace, bound to one draft and optional addressed
request. Draft commit runs in one immediate transaction with proposal creation,
notes, the submitted receipt and automatic request completion. Chunk arrival,
notes, cancellation and submission serialize on that transaction boundary.
Submitted proposals cannot receive new revisions. Cancellation preserves an
already submitted proposal; retries create new identities. A mapping draft is
never aborted, but `ResetMappingDraft` clears its chunks (keeping the attempt
and notes) so an agent can redraw before submitting. Draft systems decode
strictly (`db.DraftSystems`): an unknown key is refused with the chunk, not
dropped into a system that owns nothing.

A mapping starts only after the workspace's root sync (indexing, then
infrastructure detection) finishes: `POST /api/mapping-attempts` waits up to
two minutes for it. A top-level draft or proposed system may name a `host`, a
platform infra node by id or name, stored as `host_ref_id` (nested systems
drop it). A host holds what it deploys: what it builds, runs or serves.
Each top-level system also gets a `color` at commit (`architecture_proposal_systems.color`):
the agent's #rrggbb, or else the least used `db.RootSystemColors` swatch.
Approval copies it to `systems.color`; nested systems store none and inherit
shades on the Floor. `system_colors.go` holds the one rule every path follows
(`needsOwnColor`): creating or moving a system in a meaning batch gives it a
color when nothing above it has one, journaled as `givenColors` so undo takes it
back. A branch merge sets the merged map's colors exactly (`meaningColor`), and
schema 27 colored existing maps once, the same on every branch.
A status read of an open draft lists `unhosted`: each top-level system without
a host whose files mostly sit in a host's `hosts` folders (the Floor's 60% rule,
innermost host first), and a resend of a chunk under its chunkId may change
`host` and nothing else, so the agent can place them before it commits
(`db.draftUnhostedSystems`). Review shows those hosts, and the platforms running them through
`via`, as frames around the systems (`reviewHosting` in `hostingPlan.ts`), and
a drop into or out of one sends `hostRefId` with the system's review layout.
The review list builds the same tree (`reviewRows`), with host rows keyed
`host:<id>`. Keeping a host approves the pending systems it holds, then
confirms it (`decideHost`); dismissing one lets its systems out where they were
drawn. A hosted system's review position is inside its host's frame, so each
approval, one at a time or at Finish Review, is one transaction: it confirms
the host and the platforms that run it, records `DEPLOYS_TO` with evidence
`mapping:review`, and saves the host frames and the system inside them
(`reviewHostPlacement` in `proposal_host_frames.go`). The renderer sends the
frames the review shows (`hostFrames`, `reviewHostFrames.ts`); archd works one
out when none is sent or it would cover something, and keeps a host that
someone arranged or that already holds other systems. While a proposal has
systems to decide, the live Floor behind the review does not fill new hosts
from folder evidence (`reviewDecidesHosting`).

The first arrangement (`prepareFloorGeometrySteps`, only when no layout row
exists) applies hosting, packs every frame, then runs the top-level force
layout over what is left at the top: each node counts toward its outermost
host, and a host is sized from its packed contents. Review passes the indexed
file dependencies renamed onto its own file nodes
(`proposalLayoutDependencies`) for that layout alone. A host frame has no
saved row in review, so where it settled, was first placed, or was dragged to
is remembered for the session (`GeneratedPlacement.arranged`) and survives
the repack every review pass gives it. Later arrivals use `placeIncoming`.

Mapping `session_status` compares saved file assignments with the workspace
index and returns source totals and a page of missing paths with their roots.
The mapping brief tells the agent to reconcile those paths before submission.
The same check inside the commit transaction records incomplete coverage as
partial. Review shows the count from the current index and lists missing files
in Unsorted.

On the live Floor, the renderer and MCP share `src/shared/floorPlacement.ts`.
The agent outline, file lookup, and `get_architecture` scope `unclassified`
use the files and systems visible on that Floor. Unsorted includes indexed
source without a home even when the project has no systems or desktop project
record. Git repository frames appear in the same map reads. Root-placed files
stay on the Floor, and documentation is in Documents.

`internal/api/mapping_attempts.go` issues a random task credential whose hash is
persisted. Every mapped MCP/HTTP call is scoped to the attempt and workspace;
only code/map inspection, mapping draft operations, notes and activity are
available. Work sessions, canvas replies, live-map edits, sheets and other work
are rejected. Submission permanently revokes all calls, with only an identical
HTTP submit replay allowed to recover a lost acknowledgement. The mapping MCP
surface and instructions describe this same terminal contract; it never receives
the desktop's general API credential.

`DeliveryRunner` observes the durable attempt independently of the renderer and
terminates the managed process tree after submission. Native chat does the same
through its main-process monitor and disposes its dedicated runtime. Only the
trusted launcher settles the attempt after process shutdown. Setup says the map
is submitted while the session is closing; it opens Review only after settlement.
Review also checks this condition in daemon write transactions and pins the
exact attempt's proposal, including after renderer reload. Other workspace
proposals cannot complete setup or replace the reviewed map.

Launch receipts and verified process creation times support crash recovery;
recovery revokes before killing and never resends inference. Unverified processes
leave Review locked. An interrupted bootstrap with no process receipt is cancelled
on the next startup recovery. A failed launch is cancelled and settled. Ordinary
turn permissions and resumable canvas conversations retain their existing
behavior. Progress comes from CLI events or cached native history;
submitted counts and timing come from the durable mapping attempt.

`electron/chatProviders.ts` keeps provider metadata and OS-encrypted keys under
`~/.ambio/chat`; without a secure keychain it keeps keys only in process memory.
`chatProviderProxy.ts` injects those keys into outbound requests and redacts
credential echoes across response chunks before the harness can persist them.
The harness gets only a temporary local token and isolated configuration/cache/data directories;
the renderer talks through typed preload IPC, never directly to a provider.

Conversation/root/provider identity and redacted display history are persisted
separately from archd work orders. Ask denies modifying tools and delegation.
Build messages create normal addressed work orders with the current selection
and sheet; the harness uses the existing workspace-bound MCP tools to claim,
record progress, compare and reply. A completed model turn never marks a work
order verified. Both delivery paths prevent overlapping managed runs in a root.
Runtime receipts verify process creation time before stopping a recovered PID;
restart reads history and does not resubmit a turn. Root relocation requires
idle managed agents and invalidates the old conversation's root binding.

The panel shows the saved history when a conversation opens and polls the
harness only while a turn is working or waiting, so an idle conversation never
starts OpenCode. A one-second monitor in the main process keeps running turns
current when no panel is watching, and skips any the panel just fetched;
history and `conversations.json` are rewritten only when they change. Each
model service has a context window (`chatContextWindow`, provider defaults in
`CHAT_PROVIDER_DEFAULTS`) that the harness compacts against. Ask pre-allows
`get_architecture`; Propose also pre-allows `edit_sheet` and `edit_systems`;
Build asks for everything that changes code or the map. The chat agents set
no `prompt`, which would replace OpenCode's own coding prompt; Ambio's rules
for the mode go with each message as its `system` text (`chatSystemPrompt`).
`OPENCODE_DISABLE_PROJECT_CONFIG` keeps the project's `opencode.json` out but
also stops OpenCode finding the project's instruction file, so the config
names it by absolute path (`chatInstructionFiles`: the first of `AGENTS.md`,
`CLAUDE.md`, `CONTEXT.md`, as OpenCode chooses). A
Build's request is held by Ambio (`workOrder` in `electron/main.ts`) and given
as the chat's prompt; when the chat's turn ends its last assistant text is the
answer (`workOrderEnded`), and a stopped or failed turn releases the request.

`npm run test:chat` drives the actual bundled harness against a controlled model
service and MCP server, including denied/allowed edits and restart recovery.
`tests/e2e/agent-chat.spec.ts` covers provider setup, streamed follow-ups, history
restoration and coexistence with the external-agent choices in Electron.

```
Electron app (electron/)            Coding agents (Claude Code, Codex, Cursor, ...)
  main process: windows, menus,       |
  project registry, installers,       |  stdio MCP
  updates, logs, file access          v
  renderer (src/renderer): React   MCP server (mcp/ambio-mcp.ts), run by
  + React Flow canvas               `archd mcp-run` on Ambio's bundled Electron Node
        |  HTTP + WebSocket              |  HTTP
        v                                v
            archd (archd-go/): the Go daemon on 127.0.0.1
            indexing, journal, delta, sheets, inbox,
            infra detection, runtime, per-project SQLite
```


## Questions that do not stop the agent

`screen` op `ask` puts a question to the person and returns at once, pinned to a
system or sheet when it is about one. With `meanwhile` the agent carries on;
without it the agent ends its turn, and the answer starts the next one.

- **Asking with the client's own tool**: a question Codex does not wait for
  (`request_user_input_async`) arrives as a message carrying its choices.
  `CodexAppServer` hands it to `AgentQuestions.asked`, and it is kept, shown and
  answered like the ones below, on the phone too. Where nobody can be asked (a
  team task) it stays text.
- **Asking** (`electron/agentQuestions.ts`): opens an archd permission request
  marked `pinned`, whose id is the question's. Desktop and phone therefore answer
  through one path. Pinned requests never count as an agent waiting.
- **Answering**: `AgentSessions.tell` delivers `answerMessage`
  (`src/shared/agentQuestions.ts`) to the same session: into the running turn,
  after it for a client that takes nothing mid-turn, or as a new turn when idle.
  It counts as received only once the client has read it. A blank answer leaves
  it to the agent.
- **Showing**: `QuestionTagLayer` draws the tag (placement and motion in
  `questionTagMotion.ts`). Conversations recognise the message with
  `questionAnswers` and show the question, the answer and a check, never the
  message itself; `answeredInTurn` keeps it in sight when the turn's work folds.

## What the person has open

The `screen` tool (look, open, ask, terminal) is offered with `sessions`, over the same
endpoint and token (`/screen` on `TeamEndpoint`).

- **Main** (`electron/agentScreen.ts`): checks the call and the caller's running
  turn, turns a path in the project or the caller's worktree into the project's
  own, and asks the window, which has 8 seconds to answer.
- **Window** (`src/renderer/app/agentScreen.ts`, mounted by the toolbar): answers
  only for the project it shows, and says nothing about another. Editors,
  Documents and terminals register what only they know in `app/onScreen.ts`.
  Terminal text is xterm's buffer, so it is what the person sees.
- **Opening** never brings Ambio forward or takes the keyboard from a message or
  command being typed (`keepingFocus`). The answer says whether the window is in
  front. A team's task may look and not open. `changes` opens the caller's own
  diffs through `components/reviewDiffs.ts`, which Review Changes shares.
- **When agents use it**: `AGENT_IN_APP_GUIDE` tells an agent Ambio runs that it
  can see the window. Clients that defer tools see only their names, and without
  that line live agents said they could not see the terminal.

## Sessions agents start and read

Every turn Ambio runs, except mapping, has the `sessions` tool (list, search,
read, start, send, stop). It is apart from `team`: a team task reports to its
lead, while a started session is the person's own, which they open and steer.

- **Engine** (`electron/agentSessions.ts`, `AgentSessions`): who started which
  session, whose answer is awaited and what is held for a busy client, per
  project in `~/.ambio/sessions/<workspace>.json`. It names no client; main
  implements `SessionHost`, and shares `startAgentTurn` with teams. Lists,
  search and transcripts come from the host store and its search index.
- **Who asks**: at Ask me and Allow edits the person allows each start, and each
  message to a session the caller did not start. At Auto and Full access they
  are not asked. A started session never gets more access than its starter; a
  client that cannot go that low needs a card, and so does a message to a
  session with more access. Another project is read only after a card, at any
  level, once per session until Ambio closes. A /plan turn and a team's task may
  only list, search and read.
- **Teams**: `start` takes a saved `team` instead of a client. Every client that
  may work in it, backups included, gets its own level capped at the starter's
  (`TeamSession.lead.memberAccess`), and the card names the lead, the roles and
  whoever exceeds that. A team changed while its card waits is refused.
  Messaging a session that leads a team counts what the team can do, not only
  its lead. The answer comes back when the team's tasks are done; a backup lead
  in another conversation takes the link along (`moved`).
- **Cards** wait at the permission desk with a `conversationId`, not a turn:
  clients give up on a tool call after about a minute, so after 30 seconds the
  call returns and the answer comes as a message. The host keeps such a card
  (`Attention.standing`) when the turn ends; stopping the turn takes it down.
  With no turn to measure, a phone's answer is checked against what the card
  opens: `allows`, the most any of its agents could do, and `reads`, another
  project (`cardAllows`, `host/remote/commands.ts`). A card that says neither is
  refused.
- **Waking**: a finished turn is reported to whoever awaits it, into a running
  turn where the client takes corrections, else as a new turn, several at once.
  A session waiting for its own sessions reports when they are done. One the
  person stopped, or that is out of usage, hears its news when it next runs.
- **Words** (`src/shared/agentSessions.ts`): a message carries who sent it; the
  desktop and phone show the sender's title, which opens its conversation, and the
  text as formatted prose that folds when long (`AgentLetter`, also a lead's brief),
  and news as one line.
- **Endpoint**: `/sessions` on `TeamEndpoint`. Each conversation's server has its
  own token (`AMBIO_SESSIONS_URL`/`AMBIO_SESSIONS_TOKEN`); Ambio chat's harness has
  the project's and passes its id as `from`; a server from a client's own
  settings claims one through `/team/claim`.
- **Nesting**: `session-links:list` gives the desktop its parents
  (`SessionLinks.tsx`, `sessionTree`), `ConversationSummary.parentId` the phone's
  (`homeSections`).

## Agent teams and usage limits

A team (`src/shared/agentTeams.ts`) is a lead and roles, each an ordered list
of members (client, Ambio chat connection, model, thinking). Saved teams live
in `~/.ambio/teams.json`; each team conversation is a **team session**
(`~/.ambio/teams/<workspace>.json`) with the team as last saved, its lead
and its tasks, each task with its attempts (who ran it, in which thread, how it
ended) and result. Plan and reasoning: [AGENT_TEAMS_PLAN.md](AGENT_TEAMS_PLAN.md).

- **Engine** (`electron/agentTeams.ts`, `TeamEngine`): binds a conversation
  as a lead, delegates a task to a role's first available member, moves a task
  to the next member when one runs out (a continuation brief, same thread for
  CLI clients), waits for the earliest reset when all are out
  (`resumeWaiting`, every minute), wakes the lead with results in one batched
  turn (`wakeText`) or a steer, and fails the lead over to a backup. It names
  no client: main implements `TeamHost` (start a turn, steer, stop, working,
  available, usage), so a new client in `CLI_CLIENTS` joins teams as is.
- **Role messages**: Settings → Teams can add a custom role or edit a preset
  role's name and message. The stored `purpose` appears in the lead's brief
  and `team roles` result, and in each worker's initial or continuation
  prompt. The optional `leadInstructions` goes in the brief for the lead and
  backup leads. Both come from the team session.
- **Names**: `autoName` says whether Ambio named a team (`suggestedTeamName`), and
  then its name follows the lineup in both editors. A team saved without it is
  told by how its name is worded and the models there are (`namedByAmbio`).
- **Changing a team** (`adopt`): saving a team updates every session that has it,
  and one in a closed project when it opens (`follow`); choosing another team in
  the message box uses the same path. Unfinished and finished tasks keep the role
  they were handed out with (`TeamTask.agents`). The current lead stays unless the
  list up to it changed. The lead's session is given the new brief with its next
  message (`briefPending: 'changed'`). A client new to the conversation runs at the
  person's level for it, never above the most the conversation already had
  (`learnAccess`). One agent chosen instead ends the lead (`leave`,
  `TeamSession.left`), and the client that led is told so once. A phone does the
  same with `send`/`queue` and `leaveTeam: true`, which marks the person's own
  choice; without it a device cannot move a conversation off its team. The host
  tells devices whether tasks are under way (`ConversationTeam.working`; absent
  from an older computer, whose conversations stay with their team). A queued
  message goes to whoever has the conversation when it is sent (`asItStands`),
  unless it carries that choice. A device's edit may not add an agent beyond its
  limit to a saved team, since open conversations follow it.
- **Tool**: `team` (roles, delegate, status, send, cancel) is listed only by a
  lead's Ambio server. `TeamEndpoint` is loopback HTTP: a CLI lead's server
  gets a token for its session (`AMBIO_TEAM_URL`/`AMBIO_TEAM_TOKEN`, set by
  `mcpEnvironment` and `deliveryPlan`); Ambio chat's harness gets a project
  token and names its session, and OpenCode allows the tool only to the
  `ambio-team` agent. A server started from a client's own settings claims a
  lead token through `~/.ambio/team-endpoint.json` (`/team/claim`, matched to
  the one running turn of that client in its folder).
- **Delivery** (`deliver()` in `electron/main.ts`): `DeliveryRequest.team` binds
  the lead; a lead's fresh session is prepended its brief; runs carry
  `DeliveryRun.team`; a turn's end goes to `teamEngine.turnEnded` before the
  resume scheduler. Stop on a lead stops its tasks. Ambio chat does the same
  through `ChatSendInput.team` and its `turnEnded`.
- **Usage limits** (`src/shared/agentFailure.ts`): drivers report a structured
  failure where the client has one; every error event and stderr line goes
  through `classifyFailure`. `DeliveryRun.failure` and `conversation.failure`
  carry it; `electron/resumeScheduler.ts` (`~/.ambio/resume.json`) continues the
  conversation after the reset, and the turn shows `UsageLimitNotice`.
- **View** ([AGENT_TEAMS_PLAN §8](AGENT_TEAMS_PLAN.md)): `src/shared/teamTasks.ts`
  decides for both apps what a delegation's line says, which turn it follows,
  the tasks' order and the count line. The desktop draws it with `TeamView.tsx`
  (lines in the lead's chat), `RunningNow.tsx` (what is under way, with
  background tasks) and `TeamTasks` in `SessionList.tsx`; the phone with
  `Team.tsx`, `RunningNow.tsx` and `ConversationRow.tsx`. Every one opens the
  task's own conversation. The host sends a task's summary with `delegation`
  (its lead, role, state and times), apart from `parentId`; `homeSections`
  lists those under the lead. A new task owns its conversation as soon as it has
  an id (`TurnStart.created`), before its agent launches, so no list shows it as
  a session of its own; it says Starting, and has no pointer on the map, until
  the agent runs. A `moved` delegation went on in another
  conversation, which is the one listed. Settings → Teams is `AgentTeams.tsx`. Every
  Settings page starts with `SettingsHead` (`components/SettingsPage.tsx`) and
  takes its cards and group headings from `styles/settingsPages.css`.

## External MCP clients

On Windows, Claude Desktop's config may live under
`%LOCALAPPDATA%\Claude-Data\claude_<identity>`. Detection, install and startup
refresh prefer this config when present and also support the older Store
LocalCache and roaming locations.

Each client is a description in `buildHosts` (`electron/agentInstallers.ts`):
the files it reads, what its entry needs, its skill and rule files. One install,
refresh, inspection and uninstall work from it. A file has one of three roles:
`setup` files get Ambio, and adding it succeeds only when all of them took it;
`project` files are where earlier versions wrote this computer's paths, and
lose them again; any other file the client reads is kept current when it
already has Ambio, never given it. `retiredLocations` are files Ambio once
wrote that the client does not read. An install found there moves once at
launch (`needsMigration`), and never when the person turned Ambio off.

| Client | Files that get Ambio |
|---|---|
| Claude Code | `~/.claude.json`, or inside `CLAUDE_CONFIG_DIR` |
| Copilot, CLI and VS Code | `~/.copilot/mcp-config.json` (`COPILOT_HOME`) |
| Codex | `~/.codex/config.toml` (`CODEX_HOME`) |
| Grok Build | `~/.grok/config.toml` (`GROK_HOME`) |
| Cursor | `~/.cursor/mcp.json` |
| Windsurf and Devin Local | `~/.codeium/windsurf/mcp_config.json`, and `devin/mcp_config.json` in `%APPDATA%` or the XDG config folder |
| Antigravity | `~/.gemini/config/mcp_config.json` |
| JetBrains | `~/.ai/mcp/mcp.json` (AI Assistant 2025.3 and later), `~/.jetbrains/mcp/mcp.json` (Air) |
| Zed | `settings.json`, `context_servers` |

`electron/configFile.ts` is the only code that edits these files. It changes one
value in the text of a JSON (comments allowed) or TOML file, keeps everything
else byte for byte, checks that only that value changed, and replaces the file
in one step. A file it cannot read or change safely is left alone and the reason
is shown. An edited Ambio rule is the person's: setup keeps it and is complete.

Inspection reports entries that will not start Ambio (turned off, incomplete, or
naming a program that is gone) as `problems`, which the Agents page shows as a
repair. Test connection starts the command in the client's own settings.

`electron/agentLaunch.ts` decides the command written there, which must work
with Ambio closed. An AppImage's contents are mounted only while it runs, so its
entry names a copy of archd in `~/.ambio/launcher` and the AppImage file, and
`archd mcp-run` loads the MCP script from wherever that run mounts it. A Mac copy
running from a disk image or App Translocation is not written at all.

On launch Ambio refreshes its existing `ambio` entries in global agent configs
and in known projects. Entries that point to an Ambio MCP script get the current
launcher. The refresh carries forward arguments after that script and preserves
the other server settings.

`electron/agentInstallers.ts` includes local MCP clients for Grok Build
(`~/.grok/config.toml`, TOML `mcp_servers`) and Muse Code
(`$XDG_CONFIG_HOME/muse/settings.json`, default `~/.config/muse/settings.json`,
JSON `mcp_servers` with explicit stdio transport). Each gets its own native
skills plus a stable managed project rule block in `AGENTS.md`. Muse
setup adds a separate pointer scoped to Muse when Ambio's generated file
would shadow authored lower-priority instructions. That choice is frozen at
setup and excluded from the shared workflow checksum. Other clients neither
create the pointer nor change repair status when `CLAUDE.md` appears. Removal
checks every candidate for unchanged managed blocks. Muse's server is optional
so unavailable Ambio tools do not prevent an unrelated Muse run. Config
overrides, inspection, repair and uninstall use those same paths. MCP
arguments identify presence as `grok` or `muse`. These clients use the existing
conversation launch routes described above and can also watch existing
terminal sessions. They do not add native subscription auth. Settings and guided setup use the shared
`canStartAgent` capability rather than treating every CLI as runnable or
depending on a successful discovery call. Compatibility MCP/skill files
owned by other clients are reported as shared setup and are not removed.

## Processes

- **archd** listens only on loopback (API `7743`, WebSocket `7744`, runtime
  adapters `7745`), moving to free ports when those are taken and publishing
  the ports it uses in `~/.ambio/data/daemon.json`. Every request carries the
  token from `~/.ambio/data/api-token` (0600); non-loopback `Host` headers are
  refused. An OS lock on the data folder allows one daemon per machine.
- The **app** starts archd, or attaches to one already running (an agent can
  start it headless while the app is closed; a headless daemon exits when idle).
- The **MCP server** finds the project from the agent's working directory and
  starts archd on demand. The `archd mcp-run` launcher supplies the daemon
  path. Packaged installs use the bundled runtime, and development checkouts
  use the local Node installation.

The **host core** (`host/`) owns conversations for every client
(docs/REMOTE_AND_MOBILE_PLAN.md §7.3). It imports nothing from Electron,
directly or indirectly (`host/boundary.test.mjs`), so it can move into its own
process later. `HostStore` (`host/store/`) is one SQLite database through
`node:sqlite`. It holds each conversation's committed changes, numbered by a
per-conversation `rev`, in a bounded replay window. It also holds the
conversation's current state in tables (summary, turns, items, open
attention), command receipts keyed by principal and request id, and the
outbox. `ConversationService` passes every command, engine report and effect
result to the pure deciders in `host/conversations/decide.ts`, then commits
what they return in one transaction, with the receipt and any new effects.
Because the deciders do no I/O and the store is synchronous, commands never
interleave. `EffectWorker` (`host/effects/`) runs effects one at a time per
conversation and reports each result back through the service. On startup it
retires effects that touch an agent and were cut off: a launch that may have
reached the agent ends its turn as `unknown`, and is never sent again. It
reruns other cut-off effects under their idempotency keys, and ends turns
whose agent is gone as interrupted. Readers use `open(conversation, afterRev)`,
which returns the changes since a cursor, or a snapshot when the cursor is
outside the window. Over the gateway, a tail ends with a `current` frame
(capability `resume`), so a reader whose cursor is already current is told
so; the phone keeps its recent conversations and the feed on the device
(`mobile/src/remote/cache.ts`) and subscribes from the kept rev.

A phone never gets a whole long conversation at once. One that says `pages` in
its `hello` gets the latest turns that fit `PHONE_PAGE` (384 KB,
`host/remote/commands.ts`), with `ConversationState.earlier` counting the turns
before them, and asks for older ones with `conversation.earlier`
(`HostStore.page`, `RemoteClient.loadEarlier`). A turn larger than a page leaves
out what its oldest tools read and wrote (`TurnItem.cut`); `conversation.item`
reads one when its step is opened. Changes since a cursor go one by one up to
2 MB; beyond that the latest turns are sent with the ids of the turns that
changed, and the phone keeps the older turns it holds (`continueFrom`). A phone
from before pages gets as many of the latest turns as fit in half a frame. The
gateway never sends a frame over `MAX_HOST_FRAME_BYTES`: it answers with an
error for that request or stream. A client skips one from an older computer and
refuses that conversation, without losing the connection.

What a phone keeps is one folder per conversation
(`src/shared/remote/keptConversations.ts`): a head, a file per turn, written
only when that turn changed, and the images shown in it. Per computer it keeps
at most 200 conversations and about 150 MB, least recently open first to go,
and nothing not open for 30 days. The chat screen draws the latest 12 turns
and adds older ones near the top (`mobile/src/ui/useOlderTurns.ts`), from what
the phone keeps and then from the computer.

The shared fold (`src/shared/remote/projection.ts`) gives
the same state as the store's snapshot, and a test checks it. A turn that did
not start ends with its reason as `failure`, like a run's own; `detail` is only
what the host inferred (`unknown`, stopped before starting). Once the agent
starts, `turn.launched` records the folder it works in (`TurnState.rootPath`),
so the phone shortens the project's paths as the desktop does.

The phone keeps unsent text and quoted replies in the same per-computer
cache, keyed by workspace and conversation or fork point. A successful
send clears that draft. Search reads the conversation projection locally.
Fork navigation carries only the source IDs. The phone builds a new first
message with `src/shared/conversationFork.ts`, as desktop does, using only
completed replies through the selected point. A fork from a prompt puts
that prompt in the editor and excludes its reply. No host operation edits
the original conversation.

`PhoneAlerts` (`host/remote/alerts.ts`) decides what a closed phone is told.
A phone registers its push token, a key and the kinds it wants with
`alerts.register`, answered by the gateway over Noise only and kept in the
device's record until it is revoked. Requests that open and turns that end
within the last two minutes wait 1.5 seconds, so several become one and an
answer at the computer comes first. At that moment it checks that the request
is still open or the conversation still idle, the phone's projects, and
whether that phone has read the reply. Team tasks and sessions an agent
started say nothing when they end. While the relay is away, alerts wait for
it: a request as long as it is open, an ended turn for ten minutes. The words
(`src/shared/remote/alerts.ts`) are sealed like a Live Activity's
(`seal.ts`); the relay (`relay/src/cloudflare/alert.ts`) adds a generic line
and the APNs headers, and answers `gone` when Apple says the app was removed.
`ready` carries `alerts` when it has a push key, so older relays get none. A
Live Activity changes to waiting without a sound when a notification says it.

On the phone `mobile/src/remote/alerts.tsx` registers with every computer and
opens a tapped conversation. The notification service extension
(`mobile/targets/alerts`) opens the seal while the app is closed. It can read
one Keychain item, the keys, kept in its own access group
(`mobile/src/remote/alertKeys.ts`); without one it leaves the generic line.
The home screen offers notifications once a computer says it can deliver them.

On iOS, a turn under way is followed when it is started or opened on the phone
(`useAutoFollow`, off under Notifications), or from the conversation menu.
ActivityKit starts one only while the app is in front, so work begun at the
desktop is not followed until it is opened. One dismissed stays dismissed.
`mobile/native/AmbioActivityModule.swift` starts ActivityKit locally, using
the attributes shared with the WidgetKit extension in `mobile/targets/lookout`.
The title is local and off unless the person shows it. The activity renders its own elapsed clock.
The client's status changes with every retry, so the phone's screens read
`Reach` instead (`src/shared/remote/client/reach.ts`, one tracker per computer
in `connection.tsx`): trying, connected or unreachable. A computer is
unreachable once a failed round has lasted 2.5 seconds or nothing answered for
10, and stays so through retries until it connects or the app is opened again.

`mobile/src/remote/lookout.tsx` follows the same conversation outside the
screen, reattaches on launch and registers each push token over Noise.
`activity.watch` is a temporary gateway subscription. The gateway keeps one
per device in memory, checks the project grant, and drops it on disconnect
for a grant change, remote shutdown, expiry or completion. An ordinary
socket loss preserves it so a suspended phone can receive updates.

`host/remote/lookout.ts` coalesces committed changes, seals a small status
and optional short question with a per-activity AES-GCM key, and forwards
the box to an authenticated account's Cloudflare relay. The Worker fixes
the APNs topic, stale date, alert wording and dismissal policy. A relay
without APNs credentials omits this capability. The app can still update
the activity locally. The activity link contains an opaque identifier.
Suggested answers require a keyed proof for the displayed choice and a
fresh matching turn and question in Ambio. The existing answer command
enforces the phone's grant and capability ceiling. Permission decisions
stay in the conversation.

Electron main opens the host at startup (`electron/remoteHost.ts`, store in
`~/.ambio/host/host.sqlite`) through `HostRuntime` (`host/hostRuntime.ts`).
`DeliveryEngine` (`host/engines/`) carries out a host turn as an ordinary
Ambio turn: it saves the request to archd with `canvas/send` (the message id
is the turn id, the thread id the conversation id, so a new conversation's
first turn shares its id) and starts it with main's `deliver`, so the desktop
inbox shows it like any other. The delivery runner tells the engine when a
run changes (`DeliveryRunner.changed`); the engine reports new or changed
events as items and the run's end as the turn's end. While a host turn runs,
the engine reads archd's permission desk each second: a request for that turn
opens attention, and the desk's `resolved` list says how one answered at the
desktop ended. A decision from a device reaches the desk with `decidedBy`.
A request has no deadline (DECISIONS 2026-12-06, D7): archd sends the
response's status at once and a space every 30 seconds until someone answers,
the turn is stopped or the turn ends, so no client's idle timeout ends the
wait. Only an asker that passes `waitMs` gets a deadline (`expiresAt`).

Every conversation is ingested, not only those a device started. A run whose
turn the host does not have (the desktop's composer, a team, a resume, or a
desktop reply into a phone conversation) is *observed*: the engine reads the
request from archd (`/api/canvas/message`) and reports `engine.observed`,
which starts the turn, and creates its conversation when the host has none,
with the access level the run recorded and the route's effective capability.
Setup mapping and runs whose message archd no longer has are skipped. Ingest is
idempotent: a known turn is not observed again and an unchanged item commits
nothing, and a run's reports commit in one transaction
(`ConversationService.reportAll`). On startup `HostRuntime` calls `settle()`
before the effect worker's recovery, so a turn whose run ended while the host
was away ends with its real outcome rather than as interrupted, then reads the
runs of recent days: the last 14 days the first time, afterwards from a day
before the previous read (`ingest.delivery.since` in `meta`). The end of a turn
that is no longer current (a later turn started beside it) is recorded without
changing the conversation's standing.

`ChatEngine` (`host/engines/chatEngine.ts`) does the same for Ambio chat from
AgentChat's snapshots (`ChatManagerOptions.snapshotted`, called whenever the
renderer or AgentChat's monitor takes one, and after a stop). The conversation
is `chat:<id>`, each message the person sent is a turn with that message's id,
and the agent's parts after it are items; text is an item once its message is
complete. A live snapshot's approvals and questions open attention, and stop,
decide and answer on a chat conversation go to AgentChat
(`HostRuntime` routes effects by conversation). A device cannot send into a
chat conversation yet; the decider refuses it (`unavailable`).

Each route declares what each access level really lets an agent do
(`ROUTES` in `src/shared/remote/routes.ts`, plan §4.2). Routes that cannot hold
an agent to a lower level (Cursor, Devin, and Grok and Muse until their levels are
checked against real installs) count as full access; `routes.list` offers them to a device only with
the full ceiling, and only agents this computer can run.

Remote access (Settings, Devices) starts `RemoteGateway`
(`host/remote/gateway.ts`), a WebSocket server on the computer's Tailscale
addresses only (port 7750 when free). The host's Ed25519 key is sealed with
the system keychain (`safeStorage`'s async calls) and pinned by the phone at
pairing; a one-time QR secret (five minutes) and the device's own signature
pair it, and the device signs a fresh challenge on every connection.
Sessions run end to end when both sides can (`src/shared/remote/secure.ts`,
over `noise.ts`): the device opens with a Noise handshake, `XXpsk3` with the
QR secret as the PSK when pairing (the QR's `nk` names the computer's Noise
key, which the phone checks) and `IK` with the pinned key after, then every
protocol frame travels sealed, split below Noise's 64 KiB message limit. The
protocol inside is unchanged, so grants and signatures are checked the same
way. The computer's X25519 key is derived from its identity key; the device's
is recorded at pairing, or on its first end-to-end session for a phone paired
before, which learns the computer's key from `welcome`. Plain frames still
work over Tailscale; through the relay only sealed ones.

The relay (`relay/`, plan §7.12) lets a phone reach a computer behind a router.
Its core (`relay/src/relay.ts`) is portable, with a Node adapter
(`relay/src/node.ts`) and WebCrypto (`webcrypto.ts`). On Cloudflare
(`relay/src/cloudflare/worker.ts`, `relay/wrangler.jsonc`) each computer is one
Durable Object named by its host id, using WebSocket Hibernation: what it must
remember about a socket (role, channel, whether the computer signed in) lives
in the socket's attachment, an alarm closes computers that never sign in, and
the day's usage counts are its only storage. Accounts live in the accounts
service (`accounts/`, a Worker on D1 with Better Auth, DECISIONS 2026-12-12):
the phone signs in with Apple's native token or an email code
(`mobile/src/remote/ambioAccount.ts`), the computer through the browser with
the device flow (`host/remote/ambioAccount.ts`, the page in
`accounts/src/devicePage.ts`). Better Auth binds a device code to the first
session that reads it, so the page reads it without cookies and binds it only
on Approve or Deny; until then the person can switch accounts. Sign-ins never
link by email. Every user has a
personal organization holding the plan (Free or Pro, `billing.ts`), the
monthly relay allowance and usage. `/v1/me` returns the account with a
15-minute Ed25519 entitlement token (`accounts/src/entitlement.ts`), which the
computer adds to its link and the phone to hosted relay routes
(`ClientPlatform.routeUrl`); Tailscale and self-hosted relays never get it. The
relay checks the token's signature alone (`ENTITLEMENT_PUBLIC_KEY`), requires
the phone's account to be the computer's, and refuses an account it stopped
until a token issued after the stop. Usage rides on each socket's attachment,
which survives hibernation, and is reported to the accounts service's
`/v1/usage` (`USAGE_SECRET`) every five minutes and on close; the answer names
accounts past their allowance, whose phone sessions end then. The `Ledger`
object keeps the relay's own daily frame limit for every relay. Ambio Pro
from the App Store (`accounts/src/appstore.ts`): the phone buys with StoreKit
2 (`expo-iap`), passing the organization's `appAccountToken` (a UUID derived
from its id), and posts the signed transaction to `/v1/billing/apple`; App
Store Server Notifications V2 arrive at `/v1/appstore/notifications`. The
service checks each JWS's chain up to the pinned Apple Root CA G3, Apple's
marker extensions and the signature, then the bundle id, product and
organization, and records one `subscription` row per provider subscription
with the date the provider signed it, so older news never overrides newer.
Paddle (`accounts/src/paddle.ts`) writes the same rows from its signed
webhooks; the desktop opens the checkout the service creates (custom_data
names the organization) and Paddle's customer portal. Google Play would be one
more adapter. Without an active subscription, an organization is Pro for
`TRIAL_DAYS` (14) after it was made. Deleting a user (Better Auth's
`delete-user`) also deletes the personal organization's membership, usage,
purchases and App Store token. `/admin` (`admin.ts`) answers only requests
carrying Cloudflare Access's signed assertion for its application. The
website, useambio.com, is static pages in `site/` (Workers static assets);
the apps link to its `/terms` and `/privacy`. Refusals close
with codes the client turns into `account-required`, `account-mismatch`,
`allowance-used` and `relay-busy`. Workers rate limiting caps connections per
address. `relay/` has its own
`package.json` (wrangler); `npm run test:cloudflare` there runs a gateway and a
phone through it in workerd. A computer links out to `/v1/host/<hostId>` and signs the relay's
challenge with its identity key; a phone connects to `/v1/connect/<hostId>` and
becomes a channel on that link. The relay forwards only Noise and sealed frames
from phones, stores nothing, and counts frames and bytes per computer for the
pilot. On the computer, `RelayLink` (`host/remote/relayLink.ts`) turns each
channel into a socket the gateway accepts as `relayed`, which must run end to
end. How phones reach the computer (`RemoteStatus.way`: Ambio's relay, one's
own or Tailscale alone) is chosen in Settings, Devices through
`HostRuntime.connect` and kept in the host store (`remote-relay-url`,
`remote-tailscale-only`). A computer with a paired phone and no relay is on
Tailscale; one with neither has no way yet, and Devices shows its setup. With
a relay, remote access runs without Tailscale if need be.
The gateway's routes list direct addresses first, then the relay; `welcome`
carries them, so paired phones learn a relay set later. The client tries each
route in turn with an 8-second connect timeout, falling through to the next at
once, and backs off only after all have failed. Each
request goes through `RemoteCommands` (`host/remote/commands.ts`), which
checks the device's grants (projects, converse, approve, and a ceiling on
what an agent it starts may do, `host/policy/`) against the route's effective
capability, runs it, and appends it to the audit log
(`~/.ambio/remote/audit-YYYY-MM-DD.jsonl`, kept 90 days). Commands and stored
reads answer at once; reads that ask the computer (`ComputerReads`: an agent's
models for `routes.list`, and `review.open` and `review.file`) answer with a
promise the gateway awaits. `routes.list` gives each agent a device may start
with the desktop's models and only the access levels within its limit.
`review.open` (`host/remote/review.ts`) reads a conversation's net change
from `ChangeHistory.conversation` and the map's claims and the agents' notes
for the same span from archd's `/api/history/map`; `review.file` sends one
file's diff as hunks (`src/shared/lineDiff.ts`), never both versions. A
conversation's summary carries `waiting` (open permission requests and
questions, committed as a patch with every attention change) and the title the
desktop keeps for it (`ConversationTitles`, read by the delivery engine), so
lists need not open conversations; `src/shared/remote/inbox.ts` sorts and words
them for every client. A phone's photos and files go up with `attachment.put`
(`src/shared/remote/attachments.ts`): base64 chunks of 36 KiB, below the
end-to-end frame limit of plan §8.2, with their own rate budget in the gateway.
`AttachmentUploads` (`host/remote/uploads.ts`) appends them to a part file and,
at the last chunk, moves the file into a folder of its own in the project's
attachments directory (`electron/attachments.ts`), keeping the person's file
name. `send` names uploads by id, and only the device's own finished ones in
the same project resolve, so a device never names a path; the work order
carries them as attachment references in its selection, as the desktop's
composer does, and the turn records only their kinds and labels.
To reopen a sent upload, `attachment.read` checks the project's read grant and
matches its position on the turn to the original save-work-order input in the
host outbox. Only kept uploads in the project's attachment folder are served,
one upload-sized chunk at a time. The phone reuses a picker's URI after send
or rebuilds the file in its cache. The viewer pages through that message's
attachments in order and uses the system share sheet for opening and saving.
On first send, `ChatScreen` shows the outgoing prompt locally and keeps the draft
until the host accepts it. It then subscribes to the returned conversation in
the chosen workspace on the same screen. The first live turn replaces the
local prompt. Only committed turns enter the conversation cache.

Images agents put in replies come back the other way with `image.read`
(`src/shared/remote/replyImages.ts`, `host/remote/replyImages.ts`): the phone
names the image as the turn's reply wrote it, and the host resolves it with
the desktop's `messageImageSource` against where the turn worked, serving it
only when a reply in that turn shows it, it lies in the project (the desktop's
`projectRoot`), a folder one of the conversation's turns worked in or Codex's
`generated_images`, and it is an image within the uploads' 20 MB limit. It
answers in chunks the size of an upload's, under a read grant and the upload
rate budget; `ReplyImageCache` on the phone keeps each computer's images by
path, and a missing file (`not-found`) as missing.
`conversation.rename` sets the person's name for a conversation in main's
`ConversationTitles`, which keeps the person's names apart from the agent's and
answers with the person's first (the renderer imports its old local names once);
the chat engine reads the same names. `commands.list` serves the desktop's
per-project command list (`agentCommandsFor` in main) with each command's typed
token and without its path; the host remembers what it listed, so a `send` names
a command and the host adds the path. `files.resolve` reads the project's file
index from archd's snapshot (cached for 30 seconds, `host/remote/fileReferences.ts`)
and answers with only the indexed paths a reply resolves to, by
`src/shared/codeReference.ts`; the phone links them with the desktop's
`remarkCodeReferences`. Each mounted chat groups up to 24 possible file
mentions by reply, newest first. The first reply uses the original text field.
The optional `more` list identifies earlier turns from the same authorized
conversation. Their answers stay on the host. Older hosts answer only the
first lookup, so the phone paces the remaining individual requests. Completed
lookups survive a reconnect while the chat stays open.

The phone keeps a last-seen turn ID and completion flag per computer and
conversation. It freezes one New divider per visit. Only a foreground chat
following the latest turn advances that cursor. `conversation.read` accepts
the completion time displayed so a newer reply in flight stays unread.

`conversation.search` looks through the messages of the device's granted
projects (see *Conversation search*). A hit can be a conversation the host
store never held. Subscribing to it first reads it back from its saved run
or Ambio chat (`RemoteCommands.recall`), under the same project grant. The
phone joins the hits with the sessions it already lists
(`src/shared/remote/sessionSearch.ts`). An older host refuses the operation,
and those sessions are then found by title only. A session opened from a hit
lists its matches with `src/shared/remote/turnMatches.ts`, starts at the one
found and steps between them (`mobile/src/ui/useMatches.ts`).

`explorer.list`, `explorer.search` and `explorer.read` require the device's
project read grant. `host/remote/explorer.ts` caches one archd snapshot and
read-only checkout status for 15 seconds. The phone requests one branch of
the systems or directory tree at a time. Literal search scans batches of up
to 256 indexed files. Source pages contain up to 120 lines. The phone appends pages as the
reader approaches the last line, and can prepend context before a search
result. Line numbers anchor the visible selection. A content digest in
each page lets the phone detect edits between requests and ask for a
reload. Older hosts only provide a line count for comparison. Reads are
limited to regular UTF-8 files up to 1 MiB whose indexed path resolves
directly under the project's root. The index may use the opened or canonical
root path. Reads exclude links below that root and common credential
files. The draft carries a relative path and optional line range, rendered
as a reference in the outgoing prompt. It does not upload the source.

`folders.list`, `project.open` and `project.create` add a project from the
phone. Any folder can become a project, so they need a device with every
project, converse and the full ceiling (`mayAddProjects`).
`electron/projectFolders.ts` lists folder names one level at a time and
refuses a drive or the home folder as a project. Main registers the project
as the desktop does, marks it `openedForCode` so the desktop still offers its
setup, and has archd index it. Whenever the project list changes, the gateway
sends connected devices a `grants` frame if what they may use differs.

`conversation.handoff` requires the conversation's project and converse
grant. The host derives the desktop thread ID and validates an optional
source selection against that project's index and read grant. Electron
focuses the main window and uses the existing notification and project
switch flow. After the matching inbox selects the thread and requests any
source range, the renderer acknowledges a unique ticket on that window.
The phone times out without a success indication if no receipt arrives.

`usage.read` serves the desktop's usage numbers, and
`resume.list`, `resume.now` and `resume.cancel` the `ResumeScheduler`'s entries
in the device's projects. `steer` puts a message into a running turn of an
agent that takes one (a steer effect the delivery engine passes to
`DeliveryRunner.steer`; the agent's own `sent` event shows it, and one that
never arrived settles an error item). `queue` keeps a message on the
conversation's summary (`queued`, up to five) and the send's details, paths
included, in host meta; once a turn completes, `RemoteCommands` sends the first
as whoever queued it with their grants checked again, and holds it with a reason
when the turn did not finish or the policy refuses. `unqueue` and `queue.send`
remove one or send it now. The host keeps what each reader has seen (`reads`,
host schema 3; a device has seen what ended before it was paired): lists and the
gateway's feed mark summaries `unread` for their reader, and `conversation.read`
moves the mark. Ambio chat is not sent through the decider: a `send` for
`@chat` goes to `ChatEngine.send`, which creates the conversation on the
connection the model names (`provider::model`, `chatRouteModels`), sends through
`AgentChat.send` with a receipt derived from the request, and ingests the new
turn as the sender's. Teams come to devices as choices in `routes.list`
(`team:<id>`, offered when the lead can run and every member fits the device's
limit at the person's level for it); `RemoteCommands.teamCommand` sends a team
choice to its lead with `team` and `teamAccess`, which main binds as it does the
desktop's, and `team.state` / `team.stop` read the team engine's session for a
lead conversation. `plans.list`, `plan.open` and `plan.decide` (`host/remote/plans.ts`)
read agents' plan sheets from archd and decide their pending changes through
the desktop's own archd endpoints, so the desktop's sheet updates from archd's
broadcast. A lead's summary carries `teamWaiting`, the requests waiting in
its tasks' conversations, and the gateway resends it when a task's summary
changes. Removing a device
closes its connections at once. The phone uses the shared client runtime
(`src/shared/remote/client/`), which reconnects with backoff, resubscribes
from its cursors and never resends a command by itself. While active, the
phone checks for idle sockets every ten seconds. After at least fifteen
seconds of silence it expects a matching pong within three seconds. App
foregrounding and inbox refresh also check the connection. A cursor replay
is folded in order and published once at the host's `current` revision.
A gap requests one snapshot. A running chat without pending questions renders
at most once per frame. Its newest pending cache write can be read immediately.
Writes for a given file are serialized and backgrounding flushes queued writes.

Being connected says nothing about a stream, so each one proves it is current:

- A subscription not answered in three seconds is asked for again, less and
  less often, with a check of the connection. One the gateway refuses is named
  in its `error` frame (`stream`) and waits for the next connection. One
  dropped for falling behind (`reset`, reason `budget`) is taken up again.
- List summaries carry `rev`. A conversation behind its summary has `listed`
  in its view, whose status the chat shows, and asks again if it stays behind.
- Connecting tries routes a second apart and keeps the first whose Noise
  handshake completes. Data that keeps arriving counts as alive while a pong
  is due. `expo-network` reports a changed network, which is checked at once.
- `catchingUp(view)` is what the chat shows as Updating after 0.4 seconds
  (`mobile/src/ui/CatchingUp.tsx`); an unfinished turn then stands still.
- A conversation that was old for three seconds is reported once it is current
  (`connection.report`): times and fixed words, written to `main.log` with the
  phones' connects and disconnects. It never names the conversation.

The computer replaces its relay link when a ping goes unanswered until the next.

On Windows and macOS, Settings → Devices also offers *Keep this computer
awake*, off by default and saved in the host store. Electron main holds a
`prevent-app-suspension` blocker while the option is on, the gateway is
listening, and the machine has AC power. The display can still turn off.
Electron updates the blocker when the remote settings or power source change
and releases it on quit.

Remote access is available while the desktop app is open, including when
minimized. Closing the last window begins the same shutdown as Quit on all
platforms. Electron closes the host and gateway, stops desktop-managed
agents, and then stops the archd process it owns. A device that misses the
WebSocket close gets a short grace period before the gateway ends its socket.
Reopening uses the saved remote access setting and paired devices.

The **mobile app** (`mobile/`, Expo) is a separate npm project that EAS builds
in the cloud; it is not part of the desktop package. It bundles code from
`src/shared/remote/` through Metro (`mobile/metro.config.js` resolves that
code's packages from `mobile/node_modules`), and
`src/shared/remote/portable.test.mjs` keeps every shared module it imports free
of Node, DOM, Electron and package imports. It uses Expo Router
(`mobile/src/app/`): pairing by QR (`pair.tsx`); Sessions (`index.tsx`: the
current project or All projects, with session search and a computer picker).
On the focused inbox, visible waiting and working rows follow their own computer’s
conversation stream for the pending request, current step and turn start time.
Only opening the chat marks a reply as read. Permission decisions still include
the original request hash. A single question accepts a suggested answer or
opens the chat with its attention ID. The dedicated answer composer keeps a
separate draft per question and sends `answer` for the original conversation
and attention ID. Multi-part and multi-select requests use the full chat form.
The phone retains the last 50 accepted quick and custom replies in memory
per client because the host reports the closure without echoing the text.

Pin and archive preferences live in the paired computer’s local cache, keyed
by host, workspace and conversation. Archiving hides the current turn from
the inbox until a request, new turn or completion brings it back. Archived
rows remain searchable and restorable. Rename uses `conversation.rename`.
The artwork in `mobile/assets/remote/` is rendered offline with
`node docs/design-explorations/ios/render.cjs`. Other screens include the computer (`machine.tsx`: projects, agents,
usage, conversations waiting for usage, what the phone may do, forget, and the
other paired computers; the phone keeps them all in the Keychain and stays
connected to every one, `remote/connection.tsx`, merging their feeds on Sessions
and scoping each screen to one computer by its `host` route parameter and
`ComputerScope`); and one screen for a chat, new or open
(`ui/ChatScreen.tsx`, behind `new.tsx` and `conversation/`). The first message
creates the conversation in the selected project. An open chat shows turns, approvals,
questions and, under the last answer, what it changed (`ui/ChangesCard.tsx`,
from `review.open`), with Review and New conversation in the native header
menu. The review (`review/`) shows architecture claims, the agents' notes, files
and each file's diff. The composer (`ui/Composer.tsx`) keeps agent and
model selection, access, message options and the send action in a persistent
row below the input. In `ui/AgentPicker.tsx` the model list scrolls between
the client strip and the action button. The phone stores client order locally
in the Keychain, retaining positions for clients missing on another computer.
The host supplies each team's distinct lead and role client IDs in
`routes.list` when available. The phone and desktop share the mark geometry in
`src/shared/clientBadge.ts`. Two clients share a diagonal split, three sit
around a Y with the lead on top, and four occupy quadrants. Confirming another client in an
existing chat opens a new draft in the same project with the chosen model
and effort. The options sheet holds Plan first and a worktree. Its paperclip opens the photo library,
the camera or Files (`mobile/src/remote/attachments.ts`); each pick uploads at
once, its preview shows progress, and Send waits until every upload is done.
Its microphone dictates (`ui/useDictation.ts`, `expo-speech-recognition`) with
`requiresOnDeviceRecognition`, so the voice stays on the phone and nothing is
recorded; the mic shows only where on-device recognition is available, and a
language the phone cannot transcribe itself is refused rather than sent to
Apple. Words go in live at the cursor with the desktop's rules
(`dictatedDraft` in `src/shared/dictation.ts`) and stay an editable draft.
Typing `/` (or `$`) at the start lists the agent's commands from `commands.list`.
It offers every agent `routes.list`
returns. Choosing another agent in an open conversation starts a new one, since a conversation
continues with its agent. The choices start from the person's **agent
preferences** (`src/shared/remote/preferences.ts`, `turnChoice.ts`), which the
host keeps (`host/preferences/agentPreferences.ts`, one meta value) and serves
through `preferences.get` and `preferences.set`: a device may not remember a
level above its limit. The desktop mirrors them into localStorage, where its
access and model menus read them (`src/renderer/agentPreferences.ts`, the
`agent:preferences` IPC), importing what it remembered the first time the host
has none; no level is preselected anywhere, and with none remembered the phone
asks before sending. Agent replies render as Markdown
(`ui/Markdown.tsx`): micromark and GFM parse, and the rules are the desktop's
own (`src/shared/agentMessageFormat.ts`, `codeReference.ts`,
`symbolReference.ts`). The device key and the
pinned host stay in the Keychain; Ed25519 and HMAC are pure JavaScript
(`@noble`, `mobile/src/remote/platform.ts`). The plan is
[REMOTE_AND_MOBILE_PLAN.md](REMOTE_AND_MOBILE_PLAN.md).

Packaging builds the daemon, both MCP bundles, the runtime adapters, OpenCode
and dictation before invoking electron-builder. The app archive contains the
compiled main, preload and renderer bundles plus production dependencies.
The daemon, MCP bundles, adapters, OpenCode, dictation, branding, notices and
changelog live under `process.resourcesPath`. The platform-specific OpenCode
package supplies the binary at build time.

### Direct ChatGPT plan connection

`electron/chatgptAuth.ts` owns browser OAuth, dynamic client registration,
verified account profiles, encrypted `safeStorage` credentials, serialized
token renewal and public model discovery. A stable installation host ID and
issued per-registration client IDs survive reconnects. Renderer IPC exposes
display state and named account/model operations only, with sender/frame/URL
validation. No OAuth credential enters the renderer or daemon.

ChatGPT is a managed model service for the existing integrated OpenCode chat.
`ChatProviders` exposes one service per OAuth registration, including its saved
model catalog, without duplicating tokens in the API-key file. Each native
conversation retains its provider ID; selecting another account in settings
cannot redirect an existing conversation's requests. The credential proxy
resolves and renews that account's token in Electron for each upstream request.
The bundled agent and its tools receive only the proxy's local capability.

`electron/chatgptResponses.ts` applies the public Responses API restrictions:
non-stored streaming, complete history, developer instructions, and namespaced
local tools. It translates failed/incomplete streams and missing completion
into errors understood by the native model adapter.
The proxy accepts a missing upstream Content-Type because Electron can omit it
for live OAuth streams; it labels the validated downstream response as SSE.
An explicitly different content type is rejected, and successful inference
still requires valid events ending in `response.completed`. Existing OpenCode
tools, turn and /plan permissions, approvals, streaming history and cancellation
remain the execution path. Codex is not used. Plan credentials never fall back
to API-key billing or another account. Setup and live-account validation:
[CHATGPT_PLAN.md](CHATGPT_PLAN.md).


## Data

- One SQLite database per project: `~/.ambio/data/<project id>/ambio.db`
  (cgo `mattn/go-sqlite3`, WAL, bounded pool). `PRAGMA user_version` carries
  `db.SchemaVersion` (the constant in `internal/db/db.go`, with what each
  version added beside it); a newer database is refused. **Bump
  `SchemaVersion` whenever a migration changes the schema.**
- Daily backups (`backups/`, seven kept; a map failing `PRAGMA quick_check`
  on open is never backed up and the app offers its newest backup instead),
  a 30-day trash (`data/.trash`), and
  `.ambiomap` export/import (a SQLite snapshot plus a manifest table).
- The project registry, settings and window state are JSON in `~/.ambio`.
- Before the rename the folder was `~/.axiom` and maps were `axiom.db`.
  archd, the Electron main process and the MCP server each move `~/.axiom`
  to `~/.ambio` when the new one does not exist yet (whichever starts
  first), and archd renames old map and backup files in place
  (`db/legacy_name.go`); nothing is ever overwritten.

## The model

- **Files** (one node each, fixed-size cards) and **symbols** (in files, from
  tree-sitter; not canvas nodes on the Floor).
- **Systems**: semantic groupings of files, nested as a tree; a file belongs
  to one system. Source is `agent` or `user`. A Git boundary is a separate
  frame with source and kind `repository`.
- **Relationships**: import edges and a call graph (calls matched by name
  across the project, imports as a tie-breaker; no type resolution), plus
  variable references for data flow (TS/JS, Python, Go).
- **Infrastructure**: nodes with a role (database, cache, queue, storage,
  search, llm, api, auth, platform, observability, email, scheduler, flags,
  realtime), implementations, contracts (tables, topics, cache keys, flags,
  models) and evidence-carrying relationships. See [INFRA.md](INFRA.md).
- **Sheets**: proposals over the Floor (moves, additions, and removals in
  `sheet_removals`, checked as "done once the code is gone") with
  planned elements; revisioned with optimistic concurrency. See
  [SHEET_WORKFLOW.md](SHEET_WORKFLOW.md). A sheet round-trips through a
  Markdown spec (`internal/api/sheet_markdown.go`, format in its header):
  `GET /api/sheets/:id/markdown`, `POST /api/sheet-import`, MCP `edit_sheet`
  export/import, Map → Copy Sheet as Markdown / New Sheet from Markdown…
  What an agent proposes on a sheet waits for the human, each part with its
  own decision: planned nodes (`approval_status`), moves (a sheet element's
  `parent_system_id` with no geometry, `db.ProposeSheetMove`, element
  `approval_status`), renames of systems (`proposed_name`, `rename_status`,
  `db.ProposeSheetRename`) and relationships (`planned_edges.approval_status`,
  `created_by`). Rejecting a move puts the node back under its Floor parent.
  `CompareSheetStructure` reports pending ones as `approval` differences and a
  confirmed rename the map does not have yet as `rename`; the build spec lists
  only confirmed moves, renames and relationships. A member saved with no
  geometry carries no layout opinion (`unplacedElement`/`unplacedPlanned` in
  `db/sheet_layouts.go`, `isUnplaced` in the canvas): it is drawn where the
  Floor has it, or inside its proposed parent, and a planned node without a
  position is placed in free space. The sheet rail's To review section
  (`SheetProposalReview.tsx`, `sheetReviewGroups.ts`) groups a nested addition
  and its connections into a compact card, with every pending part available
  in a nonmodal review inspector grouped by additions, connections, moves and
  renames. The bottom-left card shows actual part counts and intent rather than
  raw record counts. Cross-group connections, moves and renames stay separate.
  `POST /api/sheets/:id/review` (`db/sheet_review.go`) validates the exact pending
  node/edge selection and sheet revision, rejects orphan approvals, and records
  every decision and optional change-request reason in one transaction. Its
  response carries the committed sheet/nodes/edges snapshot. A stale decision
  refreshes the client without retrying approval. Automatic sheet compaction
  uses canonical nesting/world/interior scales and updates both system and
  layout dimensions. After placement compresses an automatic frame, a cancellable
  fitting pass reserves its final rendered tab clearance by fitting the interior
  within its allocated rectangle. The same pass includes live context whose
  interior was compressed by incoming placement, and its descendants, so
  inherited scaling cannot pull children beneath their fixed title bands.
  Authored sheet and Floor geometry remain authoritative.
  Floor layout rows carry `placed_by` ('hand' or 'auto', schema v19; older rows
  are 'hand'). `db/layout_reflow.go` closes the gap a departing member leaves
  among the 'auto' members of its frame and shrinks 'auto' frames up the
  ancestor chain. Every route that removes a member from a frame snapshots the
  rows first and reflows in the same transaction: `applyFloorLayoutBatch`,
  `RemoveFloorLayouts`, and each meaning edit (`ApplyMeaningEdits`). A meaning
  edit keeps the rows as they were on its journal row (`layoutsBefore`), which
  `UndoMeaningEvents` writes back; a layout batch returns them as
  `reflowedBefore` for the renderer's placement Undo. Meaning results carry the
  changed rows as `layouts`, broadcast as `floor:layouts`.
  `SheetRail` places persistent contents beneath each expandable sheet row.
  `loadSheetContents` caches a layer without changing visibility or editing
  target; content navigation opens its sheet. Normal row clicks open exclusively;
  Ctrl/Cmd-click toggles additional layers. Hover/focus and right-click share a
  native top-layer contextual menu for rename, discuss/implement and deletion.
  Menu wording comes from `appMenu.ts`; connection visibility sits in the tree.
  `sheetElementHasChange` excludes context/position-only live references from
  tree rows, retaining responsibility moves, reviewed renames and design edits.
  Connections still resolve every endpoint against the full sheet/live data.
  `SheetPalette` keeps equal canvas insets, below the drawer's buttons
  (`--drawer-plate-height`) while the drawer is closed.
  Planned file cards and `DetailPanel` use `plannedFileIdentity.ts` for the
  declared filename, path-derived language and description (including legacy
  notes). Human writes normalize the file name to its basename while preserving
  its directory. Cards omit redundant paths/semantic names and keep description
  and member controls available; empty editable categories combine their state
  and add action in one compact Add first member row. Properties edits the same
  metadata symbols.
  An explicitly empty symbol list wins over legacy exports/members. Pure
  language definitions live in `languageDefinitions.ts`; `LanguagePicker` uses
  a viewport-anchored native popover top layer independent of node transforms.
  `plannedDescription` shares metadata/legacy-note resolution across all planned
  kinds. Proposed systems show a collapsed summary; full descriptions use
  normal double-click Properties inspection, without a separate header badge.
  Description edits do not alter frame/child geometry.
  The Floor scene is built from the files' structure only
  (`canvas/fileStructure.ts`): an edit that changes a file's contents (line
  count, index time) keeps `structuralFiles` and the `FloorModel` as
  they were, so it never re-runs scene preparation; `withLatestFileContents`
  patches those cards' data instead. Links reach the `FloorModel` only while
  the Floor has no saved layout. Panels that read only where files are and what
  they are called select `filesByStructure`; chat messages share one link
  index (`components/messageReferences.ts`). A file card playing an effect is
  lifted to the top of the paint order (`canvas/paintOrder.ts`), so its
  compositor layer does not force every card painted over it onto layers too.
  `tests/e2e/agent-activity-performance.spec.ts` replays two fast agents and
  fails if the map goes back to preparing; `AMBIO_PERF_PROFILE=1` prints frame
  times, `AMBIO_PERF_CPU`, `AMBIO_PERF_TRACE` and `AMBIO_PERF_LAYERS` add a CPU
  profile, a rendering trace and the compositor layers.
  Sticky notes are native `note` leaves in the Floor/sheet canonical scene.
  `FloorModel.notes`, numeric preparation, worker transfer, projection and the
  standard `planCanvasDrop`/`planCanvasResize` paths include them. They inherit
  parent content scale, collision placement, packing, compression and resize
  constraints exactly as other leaves; there is no note-specific drop engine.
  Annotation text stays separate from code meaning and proposal approvals.
  Schema v13 extends the existing layout tables to notes, preserves old rows,
  initializes legacy note geometry and removes layout rows with deleted notes.
  Floor notes belong to their project; sheet notes to their sheet. A sheet can
  override Floor note geometry when transforming a containing system, while
  leaving the Floor and its annotation text unchanged. Agents read the current
  canonical parent/geometry through each annotation's `layout` and may set the
  owner using `edit_sheet(edit_note, parentNodeId)`; an empty owner means root.
  Spatial transactions and text revisions are independent. Combined agent edits
  validate/commit both in one transaction using the existing layout validators.
  The toolbar Note tool captures an empty-pane pointer gesture and previews
  the rectangle at the current canvas zoom. It sends the chosen dimensions
  with the create request, so the first saved layout already has that size.
  Note dimensions use the canvas's one-unit geometry floor. Note cards fit
  their text and paper to small frames with the shared presentation scaling.
  `useCanvasNotes` decorates the native nodes with text sessions from
  `noteAutosave.ts`. Each session serializes automatic updates and retains
  in-flight/newer text across surface navigation and node culling.
  The display scene includes a note only when it has current card data.
  A deleted note can still exist in the prepared geometry until the next
  projection lands. Retained drafts still provide card data for recovery.
  Canvas cards and the paper in the note panel use `NoteMarkdown` to render the
  same body, with the Markdown math pipeline shared by agent replies.
  `SourcePreviewHost` provides the shared Code workspace for
  files and notes and keeps inactive panels mounted. Note tabs hold live text
  sessions for the current project session. The persisted annotation body is the Markdown
  source. Edit Markdown opens a live preview alongside the text field. Typing
  saves after a short quiet period and blur flushes pending text. Conflicts keep
  local text until the person chooses latest text or explicitly keeps theirs.
  Remote deletion keeps draft recovery available. Creator attribution is
  immutable, with the latest editor recorded separately. `edit_sheet` note operations serve both
  people and agents and expose the original Markdown.

  Hidden compact title editors do not
  intercept detailed content. `wheelRouting.ts` keeps overflowing content in
  control at either boundary while short content still allows camera zoom.
  Proposed relationships use `edges/sheetRelationshipGeometry.ts`: choose
  perimeter ports and clear orthogonal gutters, avoiding unrelated cards/tabs
  while allowing ancestor context. A bounded visibility search handles staggered
  obstacles. Geometry-keyed routes survive camera changes; `OrthogonalEdge`
  draws proposal strokes/dashes/hit targets and arrowheads in screen pixels.
- **Work orders**: addressed inbox messages with leases, frozen sheet
  snapshots and review states. See [INBOX_PROTOCOL.md](INBOX_PROTOCOL.md).
- **Structural journal**: every structural change, attributed to a person or
  an agent session; the source of Review Changes. Code starting or stopping
  to use infrastructure is journaled as `infra.linked` / `infra.unlinked`
  (by hand through `/api/infra/connect`, or found by detection after a
  root's first run in the process; `api/infra_journal.go`) and becomes
  claims like "Orders now writes to Redis" (`delta/infra.go`).
- **Meaning edits**: every change to what the architecture says - create,
  rename, nest, group, ungroup, merge systems, and which system a file belongs
  to - goes through one path, `POST /api/architecture/edits`
  (`internal/db/meaning.go`). A batch is one transaction; each change writes a
  journal row with before/after detail and a stated actor (`human`, or a named
  agent and its work session). The older
  `/api/systems` and `/api/files/:id/assign` routes funnel meaning changes
  through the same path and refuse them without an actor; geometry (position,
  size, colour) stays presentation and is never journaled.
  The daemon sends `system:upserted` before `file:assigned` patches.
  A file can be assigned before the renderer has it: the watcher stores a new
  file, then rebuilds project dependencies before broadcasting it. The watcher
  re-reads the file's system just before `file:updated`, and the graph store
  holds a `file:assigned` for an unknown file until that file arrives
  (`pendingAssignments`), so the live Floor matches a reload.
  Code fit checks files whose ownership changed.
  The renderer clears stale system layouts on a parent mismatch, preserving
  drag layouts that already match and infrastructure hosting on the live Floor.
  The Floor geometry worker fits systems without saved dimensions around
  their children before sibling placement. It keeps positioned children and
  fills free space with unplaced ones. A generated empty system starts at
  `320 x 220`, and incremental Floor persistence saves the fitted geometry.
  Review Changes turns these rows into claims ("billing.ts moved from Orders to
  Payments", "Auth merged into Identity"), collapsed to net effect, each with
  the event IDs that produced it. The panel's Map rows use `canvasChanges.ts`
  to turn those changes into verb-first sentences. An ungroup carries the file
  and system IDs it moved so the row can describe the former contents.
  `POST /api/architecture/undo` reverses meaning edits
  (`internal/db/meaning_undo.go`): the inverse is itself a recorded edit that
  names the row it reverses, it is refused with 409 when later work would be
  overwritten, and an edit and its undo in the same window cancel out.
  After a batch commits, archd checks the files it placed against the code
  (`internal/db/code_fit.go`): a file outside the folder that holds most of
  its system, or one whose imports mostly connect to another system, is
  returned as `codeFit` with a sentence and an instruction. The canvas offers
  it as a work order ("Make the Code Match…"); agents get it in the
  `edit_systems` result as `codeDisagrees`. The map change stands either way.
  The same check runs when a review is read (move, grouping and merge claims
  carry `codeFit`) and in `GET /api/architecture/changes` (`codeDisagrees`).
  A work order sent with `codeFitFileIds` freezes those disagreements in
  `work_order_code_checks` (`internal/db/code_checks.go`); history and the
  reply re-check them against the indexed code (`codeChecks`: agrees,
  disagrees, map-changed, file-gone), so "the code now matches" is verified by
  Ambio, not reported by the agent.
  Agents read recent meaning changes with `get_architecture` scope `changes`
  (`GET /api/architecture/changes`).
- **Roots**: a project can hold several roots (worktrees of one repo); history
  is branch-stamped and collisions between branches are projected onto systems.
  Only the opened folder's checkout is indexed; when that folder is inside a
  repository, each worktree's root is the same folder in that checkout
  (`gitworktree.Discover`), and git diffs and co-change use `--relative`.
  A project indexed at the repository top level before this is moved onto
  its folder once (`narrowLegacyProjection`, `db.NarrowRootProjection`): the
  folder's files keep their IDs with re-rooted paths, the rest leave the map,
  and nothing is journaled.
  The Review Changes watermark is per root and branch (`delta_watermarks`);
  a branch never reviewed falls back to the root's older watermark. The
  worktree monitor also runs for a plain folder and starts watching Git
  metadata when `.git` appears. It follows refs, `HEAD`, `packed-refs` and
  which linked worktrees exist (`worktrees/<name>` and its `HEAD`, `gitdir`,
  `locked`), not a worktree's index or logs, which any `git status` there
  rewrites. The daemon's Git commands share a launcher that prevents console
  windows during Windows checkout refreshes. Reads go through `gitworktree.Command`
  with `GIT_OPTIONAL_LOCKS=0`, so their index refresh stays off disk. Before the
  watcher and index-refresh changes, polling re-synced every checkout every 2 s, and an
  unindexed root was cleared and queued for a full index on each sync. A
  root's first full index is queued once while it runs. Model and plan:
  [GIT_AND_PROJECT_SHAPES.md](GIT_AND_PROJECT_SHAPES.md).
- **Checkouts** (`api/checkouts.go`, `GET /api/checkouts`): every active root
  as a checkout - branch, head state (`commit`, `detached`, `unborn`, `none`
  for a plain folder), whether the Floor shows it, `git status` (uncommitted
  count, upstream, ahead/behind), active agents and systems touched or shared,
  from the cached collision snapshot. The renderer keeps one snapshot
  (`store/checkoutStore.ts`, refreshed on `roots:changed`, focus, and every
  5 s while visible) and projects it into the toolbar branch chip and its
  Checkouts popover (`BranchChip.tsx`, `⇧⌘B`), the branch mark on systems and
  the Properties section (`checkoutModel.ts`). Revealing or opening a
  checkout goes through main by root ID (`checkout:open`), since a linked
  worktree may live outside the project folder.
- **Overlays and focus** (`api/overlays.go`): for each checkout the Floor does
  not show, `GET /api/checkouts` lists what it changes against its merge base
  with the Floor's checkout (`git diff base` plus untracked files, limited to
  what the indexer would read, `indexer.InScope`), each file tied to its Floor
  file or, if new, to the system owning most of its folder. The worktree
  monitor rebuilds this every 2 s when there are several checkouts and
  broadcasts `checkouts:changed` only when it differs. `roots.is_focused`
  (schema 9) records "Show on the Floor" (`POST /api/checkouts/focus`); the
  canonical root then prefers it, and `followCanonicalProjection` moves the
  file rows to it (`db.MoveRootProjection`, same IDs) and reconciles quietly
  (`indexer.ReconcileRootQuietly`). Removing the focused worktree moves the
  Floor back the same way.
- **Reading the checkouts** (`api/checkouts.go`, `api/collisions.go`). Every
  2 s archd reads each checkout's status and uncommitted files. The read runs
  beside the worktree monitor's loop, one at a time, so a branch switch never
  waits for it. Checkouts are read four at a time, once per snapshot
  (`collisionsOf` shares its uncommitted paths with `buildCheckouts`), and
  callers who ask meanwhile share the one being built (`buildLock`).
  `checkoutGeneration` keeps a snapshot that began before a change out of the
  cache. Merge bases, committed diffs and ancestry between full commit IDs are
  remembered (`gitworktree/history_memo.go`), so the cost grows with the
  checkouts, not with the pairs of them.
- **Branch maps** (`db/branch_maps.go`, `db/branch_shadow.go`,
  `api/branch_maps.go`; DECISIONS 2026-11-24): each branch's map is its
  parent's map plus a layer of its own changes, flattened to keys
  (`s/<id>/name`, `s/<id>/parent`, `f/<rel path>` …) with each entry's base
  value kept for merging. The live tables always hold the Floor's branch's
  map (`branch_map_state.live_branch`); its layer is captured after every
  meaning broadcast, after each root sync and every 10 s
  (`CaptureLayer`, which never forgets a file the tables do not hold). A
  branch switch (focus or HEAD move, seen in `syncWorkspaceWorktrees`)
  captures first, then writes the new branch's map into the tables
  (`MaterializeMap`, foreign keys off so sheet and history references to a
  system another branch lacks survive), and files that arrive with the
  reconcile are placed from the map afterwards (`ApplyPendingFiles`). An
  agent whose `cwd` is a checkout on another branch reads and edits that
  branch's map through a shadow map: temporary `systems`, `files` and
  `floor_layouts` on its own connection, which SQLite resolves before the
  real tables, so every query and `ApplyMeaningEditsOn` works unchanged
  while history is written for real. A shadow reads path changes directly
  from the target checkout's overlay. An agent's reads reuse one kept
  shadow map until a broadcast announces a change (`hub.Changes`,
  `keptShadow`, 8 s at most). The change counter is sampled after capturing
  the live branch and before reading the stored layers. `/api/query` with a
  `branch` reads that branch's map by name (`namedBranchTarget`), with the checks
  an edit gets and no fallback to the live map. Undo puts an edit back on the map it was made on
  (`undoGroups`). Meaning writes and undo hold the workspace branch lock
  through target selection and application. An omitted working directory
  targets the Floor. An explicit directory must exist in an active root,
  and for Git checkouts the recorded branch must match HEAD. A stale
  target returns HTTP 409.

  **Branch identity.** Schema 24 stores an origin in `branch_maps`.
  `gitworktree/branch_origin.go` fingerprints the creation entry of a
  local branch reflog. A named starting ref or a matching HEAD checkout
  can identify the source even when several branches point to one commit.
  With no evidence of a specific parent, Ambio compares merge bases and
  uses the project base on a tie. Creating a branch inside Ambio supplies
  its parent directly.

  `api/branch_identity.go` records a missing ref only after a successful
  local listing. A reappearing ref or a changed creation record moves the
  earlier map to an `archive:` key, along with its child links, conflicts
  and history. Archived changes require explicit recovery. A confirmed
  Git rename keeps the map. Expired or disabled reflogs alone do not
  establish that a name was reused. Ambio cannot distinguish every
  delete-and-recreate sequence that happens while it is closed.

  A detached map is keyed by checkout ID and the full commit ID. The
  journal uses that key for undo. The previous shared `(detached)` map
  stays available for recovery. Detached and archived maps never start
  an automatic merge.

  For automatic merges, a branch records the Git blob IDs of locally changed
  files involved in an assignment or a system edit. These optional
  `requires` entries live in the existing layer JSON. Live edits on child
  branches capture them before the response, as do edits in other worktrees.
  Each records the checkout's commit too (`since`). `mapMergeEvidence` asks
  whether that code arrived with the branch's commits: the branch committed
  the recorded version, or a later commit of its own changed or removed the
  file. What the receiving branch does to the file afterwards, committed or
  not, does not count. `SplitMapLayer` holds the rest back. It keeps
  connected system edits together. Independent edits can merge in the same
  transaction that retains the waiting edits and their original bases on
  the source. If that would also create conflicts, the whole proposal waits.
  A retry distinguishes a new file indexed into Unsorted from a journaled
  placement. Explicit map recovery and applying a run bypass this check.

  What comes in is everything the branch changes over the destination,
  including unmerged branches between them (`LayerOver`). A system both sides
  made with the same name in the same place becomes the destination's
  (`JoinSameSystems`). Merging (`PlanMapMerge`) applies what
  does not clash as ordinary meaning edits (`MapChangesToEdits`), so it is
  journaled and undoable, and holds a system with any clash back whole in
  `branch_map_conflicts`. Under the same lock, `db.ApplyMapMerge` writes
  the edits, history, layer, pending assignments and conflicts together
  with the source's completion marker or the deletion of a resolved choice.
  A failed write rolls back the batch. Broadcasts and refresh of dependent
  maps follow the commit. A later merge touching an unresolved system or
  file waits on its source branch. The conflict view includes a revision
  for the source, destination, keys and current values on both sides.
  `POST /api/branch-maps/resolve` requires the complete group of keys and
  that revision. A stale or missing revision returns HTTP 409.

  A row goes away without a choice when both sides come to agree
  (`openMapConflicts`) or when someone places the file or system
  (`settlePlacedFiles`). The endpoint also takes several `choices` for one
  branch at once, as one undoable edit. `shared/mapClash.ts` says a clash in
  words for the app, the phone, a message (`ambio://clash/<branch>`, whose
  brief is written as it is sent) and agents, who list them with
  `get_architecture` scope `branches` and settle them with `edit_systems` op
  `settle`. The phone uses `map.clashes` and `map.settle`.

  Merges are noticed when a branch's tip reaches a branch below it
  (`detectBranchMerges`, every 10 s; `mergedDestination` walks the parents
  and takes the nearest that holds the commit, since a session's own branch
  is often passed over), when an Ambio run is applied,
  or asked for (`/api/branch-maps/merge`); a branch Git no longer has with
  unmerged changes is reported `gone` for the person. Background errors
  appear as `mergeError` in the branch summary until retry succeeds or the
  project closes. The unmerged layer survives restart. Applying a run can
  succeed in Git and return `mapError` for a separate map failure.
  The renderer keeps the
  view in `store/branchMapStore.ts`, draws the switch notice, the map's
  button, which holds what a merge left (`mapMatters`), and the notice of a
  finished merge (`BranchMaps.tsx`; other branches' work is never drawn on
  the map), and the Sessions list
  (`SessionList.tsx` over `sessionListModel.ts`, fed by the agent panel through
  `agentSessionStore`; `SessionInput.parentId` nests a session under another).
  Which conversations there are, their names, starts and latest activity come
  from the daemon (`db.InboxConversations`, sent with the newest history page),
  never from the messages a window has read. `sheetStore.ts` keeps the newest
  page and what is read of the conversations on screen (`showInboxThreads`);
  *Load earlier messages* pages the open conversation alone.
- **Portable map** ([format and usage](CLOUD_MAP_SYNC.md)).
  `scripts/portable-map.mjs` handles the plaintext file. It sends the active
  workspace ID and working directory separately to the authenticated
  `POST /api/architecture/map` endpoint. Under the branch lock,
  `api/portable_map.go` checks the focused checkout, saved local bindings,
  current indexing work and live branch. For a folder of repositories it
  also compares each Git HEAD with its completed index checkpoint and
  active map layer. A conflicting creation record signals branch reuse.
  These checks read the existing map without capturing or switching layers.
  `db/portable_map.go` exports a stable list of authored systems with assigned
  paths from one read transaction. Preview and import resolve paths against
  the local index. Import repeats the checks and runs additive edits in one
  `withMeaningBatch` transaction. Conflicts and missing files block the batch.
  Applied edits use the standard journal, undo, broadcasts and branch capture.
  No automatic file discovery, Git staging or hosted transport runs here.
  The [two-device rehearsal](testing/GIT_MAP_READINESS.md#phase-7-two-local-devices)
  tests additional Git compatibility rules outside the production endpoint.
- **Review a branch** (`api/branch_review.go`, `GET /api/checkouts/review`):
  a branch's architecture against its base, from Git rather than the
  journal, so it covers work done anywhere. Another checkout is compared
  with the Floor's branch, the Floor's own with the default branch
  (`origin/HEAD`, else `main`/`master`), or any `base`. Each changed file's
  imports are resolved at the base (its blob, parsed from a scratch copy) and
  at the branch (`indexer.ResolveImports`, the indexer's path rules), and the
  differences become journal-shaped events that `delta.Aggregate` and
  `delta.BuildClaims` word like any Review Changes ("Gateway now depends on
  Mailer"). Shown in the Checkouts popover ("Review this branch"); agents
  read it through `get_architecture` scope `branches` with `id`.
- **A worktree per run** (`api/worktree_runs.go`, `electron/main.ts`
  `agent:deliver`): *Build in its own worktree* (an option of Build in the
  composer's request-type menu, offered only on a new conversation's first
  turn to an agent Ambio starts; later turns stay where the conversation
  began, which the panel header names) asks archd for a worktree
  (`POST /api/checkouts/worktree`) under `~/.ambio/worktrees/<workspace>/<slug>`
  on `ambio/<slug>`, started at the Floor's commit, and returns once the root
  is registered; the run's cwd and handoff are that folder, so its MCP
  connection resolves there. Runs are not limited per folder: any number of
  agents and Ambio chat conversations work at once (DECISIONS 2026-11-24). A
  conversation's later turns reuse its worktree. Finishing
  (`POST /api/checkouts/finish`, Ambio's own worktrees only) applies the run's
  commits and uncommitted work to the Floor's checkout as uncommitted changes
  (`gitworktree.ChangesAsPatch`/`ApplyPatch`, refused over uncommitted edits
  to the same files, conflicts kept with the worktree) or discards it; either
  removes the worktree and its branch. The branch list
  (`GET /api/checkouts/branches`, `gitworktree.LocalBranches`: upstream,
  ahead/behind and last commit per branch from one `for-each-ref`, then
  `gitworktree.RemoteOnlyBranches`: remote-tracking branches no local branch
  shares a name with, carrying `remote`) scrolls below the popover's header.
  Search shares the branch row with the up-to-date indicator, and picker
  errors appear directly below that row. Switching (`POST /api/checkouts/switch`,
  with `create` a new branch at HEAD via `git switch -c`, or with `remote`
  a local branch tracking it via
  `git switch --track`) is refused with
  uncommitted changes, and a branch open in another worktree is shown on the
  Floor instead. `POST /api/checkouts/branches/delete` runs `git branch -d`,
  refused for a branch checked out anywhere and, by Git, for one whose
  commits are on no other branch.
- **Committing** (docs/GIT_WORKFLOW.md stage 2, `api/checkout_commit.go`,
  `gitworktree/commit.go`): `GET /api/checkouts/changes` reads the Floor's
  checkout's changed files with Git's index and working-tree letters;
  `POST /api/checkouts/stage`, `/discard` and `/commit` change them, each
  path checked against those changes and passed as a literal pathspec, one
  index change per project at a time. The popover's `SourceControlChanges`
  shows the auto-sizing message box, Commit, and Staged Changes / Changes
  with each file's system from the graph store in its tooltip. Clicking an
  indexed change opens that file in Code. The title bar opens the same Code
  workspace as the toolbar Code button.
- **Talking to the remote** (docs/GIT_WORKFLOW.md stage 1,
  `api/checkout_sync.go`, `gitworktree/sync.go`): `POST
  /api/checkouts/sync` fetches, pulls (`--ff-only`), pushes (never forced)
  or publishes the reviewed commit and sets tracking after success.
  Operations run one at a time per repository with `GIT_TERMINAL_PROMPT=0`
  and a 2-minute limit so a missing credential fails rather than hangs.
  `syncRefusal` turns Git's refusals (diverged, local changes in the way,
  rejected push, sign-in, network) into what to do. The snapshot's Floor
  checkout carries `fetchedAt` (`FETCH_HEAD`'s time), `publishRemote`, and
  `remotes` (`{ name, url }`);
  the popover (`buildSync` in `checkoutModel.ts`) says where the branch
  stands, leads with Pull, Push, Publish or Check for updates, and fetches
  on open unless it fetched in the last minute. A pull is journalled by the
  existing HEAD reconcile as one "Pulled N commits" entry. Ambio does not
  merge yet (stage 3).
- **Initializing and linking remotes** (`api/checkout_setup.go`,
  `gitworktree/manage.go`, `gitworktree/sync.go`): a plain folder (`vcs: "none"`)
  shows a single plain message without querying Git changes and offers `POST
  /api/checkouts/init` (`git init -b <branch>`) to initialize Git and attach the
  metadata watcher right away. `POST /api/checkouts/remotes` (`add`, `set-url`,
  `remove`) links, edits, and removes Git remotes for the Floor's checkout or
  a nested repository, and `POST /api/checkouts/sync` accepts an optional
  `remote` when publishing with multiple remotes.
- **Repositories inside a project** (stage 6): a root is
  searched (depth 4, the indexer's skip rules, cached 30 s) for repositories
  inside it - several under a parent folder, or submodules
  (`gitworktree.FindRepositories`). The journal's HEAD tracker is keyed per
  repository (`rootID|folder`, `nestedRepository`) and seeded from
  `nested_repository_heads` (schema 15). Root sync saves each HEAD that stayed
  consistent for the pass. A switch inside one is quiet and leaves a
  `checkout.switched` row naming it on the root's branch. `GET
  /api/checkouts` reports them as `repositories` (`vcs: "repos"` for a plain
  folder of repositories); the chip reads "N repos". The map is one
  projection of the parent folder. For each repository the database stores a
  system of kind `repository` (`systems.kind`, schema 10) with an ID stable
  per folder (`RepositoryFrameID`). Root sync maintains frames from the Git
  inventory. The renderer hides empty automatic top-level frames. Authored
  groupings remain visible. File membership comes from explicit architecture edits. Imports
  resolve against the whole project, so an
  edge between repositories is drawn wherever an import resolves across them
  (DECISIONS 2026-10-21). The Source Control handlers accept an optional
  repository folder and resolve it against the focused root's discovered
  repositories. Branch review and worktree overlays translate Git-relative
  paths back to the corresponding Floor file identities. Linked worktrees
  for nested repositories remain overlays. Worktree focus, agent worktree
  runs and adding unrelated folders are tracked in WORK.
- **Local checkout identity** (`api/repository_identity.go`,
  `db/repository_bindings.go`, schema 26). Each tracked project root and
  nested repository has a local binding. It combines the filesystem IDs
  of the private Git directory and shared objects directory. A unique
  match inside the same project can follow a rename. Ambio moves paths,
  pending file placements, branch layers, merge dependencies, indexed
  HEADs and undo references in a single transaction. The move accepts
  native and slash-separated relative paths, then writes slash-separated
  index keys and native absolute paths. Unverified changes
  pause indexing and Source Control writes pending review. A reconnect
  is bound to the previous binding, destination, branch, commit and Git
  creation record. These IDs only describe this machine, so
  `ForgetLocalCheckouts` clears them, and the branch creation records, from
  every exported map and again on import, for files from earlier versions. The
  map then takes to the checkout it is opened on. Opening an
  older database establishes the initial bindings from disk.
- **Independent branches on one Floor** (`api/nested_branch_maps.go` and
  `db/nested_branch_maps.go`). For a plain project folder, the primary
  root owns one `nested_branch_maps` row (schema 25). Its JSON records the
  active branch and map layers per repository folder, with local branch
  origin evidence and shared system IDs. Nested edits also record a branch
  lifetime ID. A deleted branch observed during review is archived so that
  creating a branch with the same name cannot inherit its edits or undo.
  The first observation attributes
  existing placements to the current checkouts. New branches inherit a known
  creation parent or the local default branch. Detached states use the commit.
  A file belongs to the longest matching folder prefix. Its system and
  ancestors follow that repository unless their descendants span repositories
  or include project files. Once shared, a system remains project-wide.
  File assignments can differ on each branch. The branch lock serializes
  map edits and checkout changes. After indexing, verify HEAD again and
  combine the incoming layers with the other repositories and shared systems
  in one SQLite transaction. Layout stays on the project. A verified Git
  branch rename carries the layer and its previous names forward. Track
  placements for files that arrive after the switch, including stash pop.
- **Nested map history** (`db/nested_history.go`). Meaning edits record
  repository folder, branch and creation evidence in the journal transaction.
  Resolve ownership after assignments so a new system and its files agree.
  A shared rename is project-wide. Merges and ungrouping can affect several
  repositories and conservatively record all of them. Check the entire
  batch before undo. If a required branch differs, return 409. Older edits
  without attribution require direct review in a folder of repositories.
- **Nested map merging** (`api/nested_merge.go`, `db/nested_merge.go`).
  Check after indexing and during the merge poll. Only merge a child into
  its active parent when its tip has moved past creation or the last merge
  and Git proves ancestry. Require the expected committed files in both
  trees and defer dependent changes while the files differ. Keep paths
  relative to the project in the database and translate at the Git boundary.
  Apply eligible changes with the ordinary meaning writer. Commit the
  journal and both layers in that same transaction. Rebuild the review
  after a write. Conflicts reserve their subject. A deleted or replaced
  branch requires an explicit recovery choice. Review revisions cover the
  repository, both refs and tips, the source edits and the receiving map.
  The nested view lists reviews for checked-out parents across the project,
  so there is no single live branch for the renderer to filter on.
- **Source Control review** (`gitworktree/review_changes.go`). Each repository
  keeps a draft per branch. Git supplies both the branch name and the file
  list in one porcelain v2 response. The revision covers the checkout ID,
  folder, Git status, staged objects and unstaged bytes. Explorer reads with
  `ignored=1` skip hashing. A stale write returns 409.
- **Index writes** (`gitworktree/review_write.go`). Stage and commit prepare
  a private index using NUL-separated literal paths. Under Git's index lock,
  Ambio compares the review, live HEAD and original index again. Stage and
  discard also reserve HEAD. Commit runs Git with the private index and a
  temporary reference-transaction hook that checks the destination while
  Git holds its ref locks. The temporary hooks forward to configured hooks.
  On success the prepared index replaces the live one by rename. Subfolder
  commits refuse staged changes elsewhere. Discard moves originals aside,
  checks their bytes and restores tracked files without forcing overwrite.
  Before publication or moving originals, `gitworktree/recovery.go` writes
  a synced `ambio-pending-write.json` receipt in the private Git directory.
  After interruption, binding checks pause indexing, portable map transfers
  and Source Control writes. `POST /api/checkouts/recovery` verifies the
  stored checkout, receipt and HEAD while holding its own Git locks.
  It removes only that receipt. See [failure recovery](GIT_WORKFLOW.md#interrupted-writes).
  The desktop checkout store shares reads between polls. After a Source
  Control action it starts a new read and ignores older replies, so a
  pending poll cannot restore a cleared recovery or reconnect warning.
- **Remote status**. Desktop sends the displayed branch and commit with
  switch, create, pull, push and publish. The daemon checks the live checkout
  before invoking Git. Pull, push and publish also check the upstream and
  a revision of the configured remotes. Pull compares the fetched and
  tracking commits, then checks HEAD again before fast-forwarding.
  Push specifies the commit and tracked ref explicitly and disables
  automatic tags and submodule pushes. A remote error marks the checkout path
  unverified in memory until a successful check. An upstream missing its
  tracking ref is also unverified. Each worktree uses its own `FETCH_HEAD`.
- **Git moves files too** (`internal/indexer/checkout.go`): before a file
  change is journaled, its checkout's HEAD is read from the administration
  files, once any running Git command releases `index.lock` and `HEAD.lock`
  (a lock older than 10 s is taken as left over from a crash). Checkout
  releases `index.lock` before it moves HEAD, so for a second after the
  index is written the journal also waits for HEAD to move.
  A HEAD move since the journal last looked is classified from the reflog: a
  commit changes nothing; a branch switch makes the files Git wrote quiet and
  leaves one `checkout.switched` row; a pull, merge, reset or rebase is
  journaled with actor `git`. A file counts as written by Git only when its
  content is the new commit's blob and that blob differs from the old one, so
  carried and concurrent edits are still journaled. Rows are stamped with the
  HEAD just read, not the watcher's copy of the root. The worktree sync seeds
  the HEAD last indexed, so a switch made while Ambio was closed is caught up
  quietly.

## Pipelines

**Indexing** (`internal/indexer`, `internal/parser`, `internal/watcher`):
walk the root with ignore rules and the 1 MB / `*.min.*` limits → parse with
tree-sitter → symbols, imports, calls, variable references, package imports
and environment reads → call graph → infra detection. A first index
(`IndexRoot`) parses each file once, in parallel, and stores many files to a
commit (`storeInBatches`); imports and calls come from the same parses. It
broadcasts `indexing:progress` with a `phase` (`finding`, `reading`,
`linking`; `progress.go`) at most ten times a second. Before that, setup's own
scan (`electron/scopeEstimate.ts`, `scopeDefaults.ts`) runs in a worker thread
(`scopeWorker.ts`, owned by `scopeScanner.ts`), never on Electron's main
thread, and reports over `fs:scope-progress`. fsnotify
changes are gathered into bursts (150 ms quiet, at most 2 s) and a 1.5 s
settle debounce; hitting the OS watch limit degrades loudly. A burst of
fewer than 8 files is indexed file by file and animates; a larger one, or any
holding a file Git wrote (`indexer.GitWroteAny`; a save in the minute after
a cherry-pick still animates), and a reconcile
of 8 or more files, go through `indexer.ReindexBatch`: each file read once,
imports and calls rebuilt from one parallel parse of the project (the
changed files' parses reused, and a file's imports rewritten only when they
differ), one relationship diff, no per-file canvas patches (the settle sends
`classification:updated`). Per file, a switch had cost a whole-project
reparse and an animation each. A single file that is new, moved, deleted or
changes its symbols rebuilds the graph the same way. The rebuild keeps each
file's imports and calls in memory (`internal/indexer/parse_cache.go`) and
parses again only files whose size or time changed, or that were written in
the 2 seconds before they were parsed; closing the project drops them.
Changes to one root's map are serialized
(`lockRoot`). One-time evidence refreshes wait on the same lock. Relationships a switch shifts between files it did not touch
are not journaled; after a pull they are Git's. The Floor moving to another
checkout (a quiet-all reconcile) always takes the batch path, so it replays
nothing on the canvas, and Review Changes neither diffs nor saves an
architecture snapshot while any root of the project is syncing
(`workspaceSyncing`); the sync's `delta:ready` re-reads it. Calls resolve by name only to
code in the caller's language family (JS dialects, C/C++, JVM) and, in a
folder of several repositories, its own repository unless it imports the
file (`internal/indexer/call_scope.go`). A file Git holds as unmerged with
conflict markers in it (a merge, rebase, cherry-pick or stash pop stopped on
a conflict) is not reindexed until it is resolved: parsed, the markers lost
its relationships (`internal/indexer/conflict.go`). Renaming the branch a
checkout is on (`git branch -m`, read from HEAD's reflog) is not a move: the
branch's journal, watermark, snapshots and agent history are carried to the
new name (`db.RenameBranchHistory`). Re-scoping (changing which folders are
read) is journaled quietly so it never shows up as code change. Content hashes
distinguish content changes from file touches for live canvas marks and the
Review Changes journal. They also make reconcile after a closed period exact.
A file moved on disk arrives as a delete and a create in either order. The new
path can take over a vanished file's identity within the same checkout
(same content, or the only vanished file with that name, within 30 s).
This keeps its system, layout and history. Both the live index and recent
deletions respect nested Git boundaries. A sibling repository can contain
an identical file with its own placement (`internal/indexer/moves.go`).
A project opened by a request rather than by the app (an agent's headless
daemon, or a project the app does not have open) is made live the same way:
the root holding its indexed map is reconciled and watched
(`Server.keepWorkspaceLive`); indexing a project for the first time stays the
app's decision.

**Language depth:**

| Languages | Symbols | Import edges | Calls | Data flow | Infra from packages | Runtime |
|---|---|---|---|---|---|---|
| TS/JS, Python, Go | ✅ | ✅ | ✅ | ✅ | ✅ | recorded (Node instrumentation, Python `sys.settrace`, Go source overlay) |
| C# | ✅ | via `using` + namespaces | ✅ | - | regex | recorded (build rewriter) |
| Rust, Java, Ruby | ✅ | `mod`/`use`, `import`, `require` | ✅ | - | regex | recorded (Cargo wrapper, JVM agent, Ruby recorder) |
| C++, C | ✅ | `#include`: quoted, and `<dir/file.h>` project headers | ✅ | - | - | gdb or lldb-dap |
| Kotlin, Scala, Groovy | ✅ | JVM `import`s | - | - | - | recorded (JVM agent) |
| PHP | ✅ | `require`/`include`, PSR-4 `use` | - | - | - | recorded (prepended recorder) |
| Swift, Lua, shell, Elixir | ✅ | `import`, `require`, `source`, `alias`/`use` | - | - | - | exit code and output |

CSS, Sass/SCSS and Less are mapped with stylesheet imports and symbols.
`.h` is read as C. Main's readers (`parser/imports_more.go`) cover Java, Rust,
Ruby and C/C++; `parser/imports_text.go` covers the rest and C/C++ project
headers, resolved by `indexer/imports_other.go`. What a run can see per
language, and the toolchain each needs: [INVESTIGATION_RUNTIMES.md](INVESTIGATION_RUNTIMES.md).
The [desktop guide language table](GETTING_STARTED.md#file-policy) lists supported file
extensions and investigation run capabilities.

**Architecture mapping** uses the file, symbol, import and call evidence.
The agent drafts systems and memberships for review or makes explicit live
edits through the meaning API. Schema 21 retires unconfirmed automatically
created systems and their memberships from the Floor and saved branch maps.
It preserves indexed evidence, authored systems, and Git frames. Existing hand-placed root layouts still count as
placed.

**Review Changes** is a history of entries, each with a code half and a map
half; nothing in it is acknowledged (DECISIONS 2026-11-17).

- *Entries and code* (`electron/changeHistory.ts`): before and after every
  agent turn Ambio runs (`deliver` in `electron/main.ts` for CLI agents, the
  `turnStarted`/`turnEnded` hooks of `AgentChat`), the checkout's whole working
  tree is written as a Git tree through a copied index (`GIT_INDEX_FILE`), so
  the person's index, stash and branches are untouched and shell or script
  edits are caught. `commit-tree` wraps the two trees as an Ambio-authored
  before/after pair kept by one ref, `refs/ambio/history/<turn>`, until the
  turn leaves the 30-day history. Turns are stored per workspace in
  `~/.ambio/history/<workspace>.json`; a turn still running when Ambio closed
  ends as interrupted the next time the history is read. Work Ambio did not
  run is listed as the branch's recent first-parent commits (those made during
  a turn are left to the turn) and as the uncommitted working tree against
  HEAD. IPC: `history:list`, `history:files`, `history:versions` (both sides of
  one file, through the checkout's filters); `history:changed` tells an open
  panel to read again.
- *Map* (`internal/api/history.go`): `/api/history/mark` saves the root's
  architecture snapshot at a turn's start and end (3 s after it, so indexing
  catches up); `/api/history/map` answers each entry's window of time with a
  `delta.Summary`. Journal events are filtered to the window minus the spans
  it excludes (turns, for commits and uncommitted work); snapshots at both ends
  are compared only for windows without exclusions.
- *Claims* (`internal/delta`): aggregate the journal to net effect, compact
  call sites and imports into claims with evidence, rank them, attribute them,
  and classify realisation against sent work orders (MATCHED / FLEXED /
  DRIFTED / MISSING / UNKNOWN). The delta compares topology at both window
  boundaries before describing a system dependency as new or gone. Without
  that evidence it describes the recorded link changes.
- *Renderer*: `historyStore` loads the list and the map windows;
  `ReviewChangesPanel` floats over the Map and replaces `SourceExplorer` in
  the Code workspace. Selecting an entry hands its summary to
  `graphStore.showDelta`, which the canvas frames; a file opens a `diff` tab
  (`sourcePreviewStore.openDiff`, `HistoryDiff`, CodeMirror's unified merge
  view, read only). Internal claims fold under "Changes inside systems";
  work-session narration expands beside its claim.

**Work orders** (`internal/api/inbox.go`, `sheet_work.go`): send freezes the
sheet, build spec and comparison in one transaction → Ambio holds the turn for
the agent it runs (`holdTurn` in `electron/main.ts`: claim by ID with a
15-minute lease, renewed every five minutes) → the agent is given the request,
attachments, sheet (its frozen build plan, notes and context names; the frozen
JSON stays in Ambio) and (for a fresh session) the conversation and a note that
images it links are shown in its prompt (`electron/directTurn.ts`;
`IMAGE_INSTRUCTION` and `messageImageSource` in `src/shared/agentMessageFormat.ts`
say what it may link and how a reply reads it; videos play from disk through
the `ambio-media:` scheme, `electron/mediaProtocol.ts`, in Ambio's own
player, `VideoPlayer.tsx`, and open large in the viewer images use, the one place
the page may go full screen; HTML files open in the
Browser panel through `ambio-page:`) → when the run completes, its last text is recorded as
the reply (`/api/canvas/reply`); a run that stops or fails without one releases
the claim (`/api/canvas/release`). Ambio compares the sent structure with the
live architecture. Review Changes groups recorded edits by conversation.
Agents receive feedback as a follow-up turn. The old app review records remain
readable, and results agents previously reported stay labelled as agent reports.
The MCP inbox tools were retired in the 2026-11-16 decision.

**Delivery** (`electron/agentDelivery.ts`, `AgentDelivery.tsx`): the send panel
lists only agents Ambio runs, and Ambio chat. Claude Code, Codex, Copilot CLI, Antigravity CLI,
Grok Build, Muse Code (and, experimentally, Cursor and Devin) start fresh local runs after the request
is durably saved; agents in editor and desktop apps are asked in those apps and
refused by `agent:deliver`. A second Send of a turn that already has a run
returns that run. The main process verifies the
registered project and current request state, holds the turn, supplies
workspace-bound MCP config, and records launch receipts/output under
`~/.ambio/delivery/`. Receipts prevent duplicate execution across retries and
reloads. One managed run edits a root at a time.
The runner's `ended` hook hands the finished run and its events back so Ambio
can record the answer or release the turn. Runs edit the existing
graph root unless a first Build asks for its own worktree (see the checkouts section
above), can be stopped in the inbox, and are asked to stop when Ambio quits.
See INBOX_PROTOCOL's host table and recovery limits.

**Background tasks** (`electron/backgroundTasks.ts`, `src/shared/backgroundTasks.ts`):
a turn ends with the agent's reply, not with its process. When tasks still run,
`DeliveryRunner` holds the process (`held`), records the tasks on the run, and
the conversation's next turn goes on in it. An agent that speaks by itself when
a task ends gets a turn Ambio opens for it (`onWake`, a `taskWakeNote` message).
Claude, Codex, Grok and Muse report and stop tasks one by one. For other ACP
agents a command still open once the agent has gone on is a task, and stopping
it ends the process (`stop: 'session'`). A one-shot CLI still running after its
reply takes no message until it exits (`tasksHold`). Team tasks and mapping
turns are never held. A held Claude session with no task left is closed only
once it says it is idle (`session_state_changed`): its reply about the last task
may start another. One closed with work still running refuses a message rather
than keeping it waiting. Quitting stops everything; `recoverTasks` ends what a
crash left running. Each task keeps the message whose turn started it
(`origin`) and the step that started it (`step`), so that turn shows it running
after its reply; the composer's Running now button lists what runs, with the team's tasks. A phone
uses `task.list` (with `all` for ended ones), `task.output` and `task.stop`;
`remoteTasks` (`src/shared/remote/changes.ts`) renames each step to the phone's
turn item id. Edits made by background agents between turns are not in Review
Changes.

**The agent's to-do list** (`electron/agentTodos.ts`, `src/shared/agentTodos.ts`):
each client's own list, read into one shape and saved on the run (`run.todos`).
Most clients send the whole list each time: Codex `turn/plan/updated` (with its
reason as the note), ACP `plan` updates, Muse `session/todoListChanged`,
Antigravity's `update_steps` tool, Ambio chat's `todowrite`. Claude's task tools
and Cursor's merges change single steps, so `TodoTracker` keeps the list between
them and goes on with an unfinished one in the next turn. Claude Code gives its
newer models these tools only when `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`, which
`DeliveryRunner` sets outside mapping. `currentTodos` decides what shows: a
finished list leaves with the next message, an unfinished one when a reply ends
without touching it. `isTodoTool` keeps these calls out of the transcript. A
phone polls `todo.list`.

**Clients' own memory** (`electron/clientMemory.ts`, `src/shared/memory.ts`):
the Memory panel reads and writes the files the clients keep; Ambio stores no
copy. Claude Code's notes are `projects/<main checkout>/memory/*.md` in its
config folder, shared by every worktree, with titles from the `MEMORY.md` index,
which Ambio keeps in step. Codex's are in `memories` (else `memories_v2`) and
cover every project: the files it generates are read only, and a new note goes
in `extensions/ad_hoc/notes`. Grok Build's are in `~/.grok/memory-v2` when its
config or that folder says so (`topics/*.md` can be edited, `observations` are
read only, the generated `MEMORY.md` is hidden), else `~/.grok/memory` (one
`MEMORY.md` for the project and one for all, where a new note is a new
heading). Its project folder is `<name>-<8 hex of BLAKE3>` of the origin's
`owner/name`, or of the path without one (`grokWorkspace`). Muse Code's are the
repository's `.agents/memory`, with an index Ambio keeps in step; where it keeps
private notes is not documented. Copilot and Devin keep theirs in their own
service, so their rows are links. Cursor has no memory apart from its rules, and
Antigravity's is not released yet (its `/learn` writes `AGENTS.md`, in the
project or in `~/.gemini/config`), so they appear only beside the instruction
files they read. Every save names the version it was based on, and a file changed since is
a conflict, never overwritten. `settings.codexMemory` is `auto` (on unless
Codex's config says no), `on` or `off`, passed to each launch as
`features.memories`; mapping turns do not set it. `settings.grokMemory` is the
same for Grok Build, passed as `GROK_MEMORY`.

`TurnMemory` records what a turn saved. Claude's `PreToolUse` hook names a memory
file before it is written; for Codex a new note counts when the turn's events
name it, and for Grok Build and Muse Code a note that differs from the start of
the turn counts by the same rule. The result is on the run (`run.memory`), and what Undo needs is beside
the receipt (`<key>.memory.json`). Undo is refused once the note has changed
again. `run.instructionFiles` holds the files the client itself reported
loading (Claude's `InstructionsLoaded` hook, Codex's `instructionSources`),
which the panel shows as read in this conversation. The parts of an instruction
file between Ambio's markers cannot be edited: the code editor locks them
(`lockAmbioText`) and `saveInstructionFile` refuses a changed one. A phone uses
`memory.list`, `memory.saved`, `memory.note` and `memory.file` to read;
`memory.save`, `create`, `delete`, `undo` and `saveFile` need the converse grant
and a ceiling of at least edits. The desktop's panel describes the checkout on the
map; a phone sends its conversation and gets the checkout that one works in.

**Context meter** (`src/shared/agentContext.ts`): a `ContextReading` (tokens used,
window size and, where known, its parts and compaction point) is kept on the run
(`DeliveryRun.context`) or the Ambio chat conversation, apart from `usage`, which
counts spending. Claude Code is asked (`getContextUsage`) while it works, after a
compaction and before its process closes; Codex reports its last call against its
window; ACP agents send `usage_update`; Ambio chat uses its last model call. A
resumed turn starts from the earlier turn's reading. A client that says nothing
has no gauge. Compactions by Claude and Codex are `compacted` events, shown as
quiet lines in the turn's work where they happened. The host copies the reading to
`ConversationSummary.context` (`engine.context`) for the phone.

**Client discovery and executable selection** (`src/shared/agentDelivery.ts`,
`electron/agentClientDiscovery.ts`, `agentExecutableOverrides.ts`): a stable
catalog lists every supported terminal and app route, independently of local
availability. Settings → Agents and setup show them as name-and-logo pills
(`AgentCards.tsx`, `ConnectorLogo.tsx`), switched between the agents Ambio
runs and the ones in other apps, using bundled assets whose sources are
recorded in `assets/connectors/SOURCES.md`. Each pill says its state in words
and in its outline; the chosen agent's card is below. A project without a map
opens `ConnectAgentScreen`, whose phases (set up, mapping, review) follow from
what exists. It also watches for a map drafted by an agent Ambio did not start
(`outsideProposals.ts`): a new one moves the screen to review, and one that
was already there is offered above setup. Setup opens at any time from the
Agent menu, as a window of its own.
Ambio chat's connection links use `modelServiceNavigation.ts` to carry a typed
provider destination through Settings into `ChatProviderSettings`, which selects
and focuses the requested setup after mounting. Existing untargeted model-service
events still open the connection section. Navigation never initiates OAuth or
mutates a saved service.
Codex/Claude IDE and desktop surfaces keep separate installation
evidence while sharing their existing canonical installer's MCP configuration;
app-specific actions resolve to that installer rather than writing competing
connections. Installation/configuration evidence is shown separately from CLI
availability, and does not establish sign-in or a live connection from a
particular surface. Private Codex binaries injected into PATH by its extension
or desktop app are not automatically classified as a standalone CLI.
The file picker can remember a native executable or npm entrypoint under
`~/.ambio/agent-executable-overrides.json`. Known npm shell shortcuts resolve
to their entrypoints; prompts never pass through a shell. Explicit selections
receive a bounded version/identity check where supported; ACP server selection
does not start a protocol session merely to inspect it. Discovery and actual
delivery use the same resolver, recheck saved paths, and expose broken overrides
instead of silently substituting another executable. Setup refreshes app, CLI
and model-service sources; bounded requests and generation guards retain the
catalog and expose errors without letting late results overwrite newer scans.

**Conversations** (`db/inbox.go`, `SendToAgentDialog.tsx`, `inboxModel.ts`):
a request is a turn in a thread (`canvas_outbox.thread_id`); `canvas_outbox.plan`
marks one sent with /plan (schema 23 replaced the old `mode` column). Below
archd nothing keeps a turn kind: drivers get `DriverTurn.readOnly`, true for a
/plan turn, Codex's /review and Ambio's own probes, and Ambio chat picks
`ambio-plan` or `ambio-build` from the same flag. The lowest access level is
`confirm` (shown as Ask me); the routes table in `src/shared/remote/routes.ts`
maps each client and level to what it can actually do, for the host and the phone.
Built-in conversations used `chat:<native session ID>` for the work orders of
their older Build turns; `db.EnqueueCanvasMessage` allows an addressed one to
start that reserved thread. Chat turns now go to the chat directly
(DECISIONS 2026-11-23).
The claim Ambio makes for a turn returns the thread's earlier turns
(`db.InboxConversation`); a turn that starts a fresh host session is given them
in its prompt, so context does not depend on the host. `electron/agentDrivers.ts` holds one
driver per started host: how to start a turn, continue the host's session,
apply the turn's mode as permissions, and read its output. The runner stores
host sessions per conversation and a run's activity events; `acpClient.ts`
drives hosts that speak the Agent Client Protocol and `museClient.ts` drives
Muse MSP sessions. Claude Code runs through the Claude Agent SDK
(`claudeAgentSdk.ts`) over the person's installed executable, never the SDK's
own copy: `pathToClaudeCodeExecutable` is always set and the runner spawns the
process itself through `spawnClaudeCodeProcess`, so the pid in the receipt, the
raw log and the hidden console window stay the runner's. The opening message
and anything sent mid-turn go into the SDK's input queue; Stop calls the SDK's
`interrupt()` and closes the queue, so anything already sent is still answered.
`checkClaudeVersion` refuses Claude Code older than `MINIMUM_CLAUDE_VERSION`.
The SDK library ships under its own terms (approved by name in
`scripts/third-party-notices.mjs`); its per-platform Claude Code packages are
left out of the app by `build.files` and skipped by the notices. Every host that takes a
message mid-turn goes through one `DeliveryRunner.steer`
(`agent:delivery-steer`), allowed while the run's `canSteer` is set: a Claude
Code message resolves when the SDK replays it (`delivered`),
Codex and Muse send `turn/steer` with the active turn as precondition, and an ACP agent
steers its session. Each accepted message is recorded as a `sent` event in
the transcript. Ambio chat and routes without live steering stop the active
turn and send the correction as a new message in the same conversation.
A message holds up to 50,000 characters (`src/shared/messageLimits.ts`, and
`maxMessageLength` in the daemon, which counts UTF-16 units as the app does).
Hosts that take the prompt only as an argument (Cursor, Copilot's print
fallback) are given a file to read when it would not fit a command line
(`fitArguments` in `electron/agentDelivery.ts`).
The composer shares one slot for Send and Stop. The CLI turn card appears as
soon as Send is pressed, with the same message ID through save and launch.

The Dictate button opens an audio-only permission request from the trusted
renderer. An AudioWorklet streams mono PCM to `DictationRecording`
(`src/shared/dictationRecording.ts`), which has no time limit: it cuts the audio
into segments of at most 28 seconds, at the quietest moment of a full one, and
drops a segment's audio once it has its final words. Electron pipes each
segment, and previews of the one still growing, to the bundled `whisper.cpp`
process.
While recording, an analyser in the same audio graph drives the waveform in
place of the composer toolbar. Each preview replaces the previous one without
saving it to the draft. Only one preview decodes at a time, and a final decode
stops it. Stopping restores the editable composer while the last segment decodes. Editing during this pass
keeps the visible draft and cancels the pending result. Builds verify and
bundle the quantized multilingual Whisper Base and Silero speech detector
weights. Transcription runs offline.
Recorded audio stays in memory. Only Cancel (Escape) discards words. Recording
carries on while the window is hidden and across conversations, since the draft
belongs to the project. Closing the panel, a disconnected microphone or a full
draft finishes it. When the composer goes away at once (another
project, closing the window), the words on screen are saved to the draft
without a final decode. `/worktree` sets the launch destination for an
eligible new Build draft. The draft shows a removable Worktree chip.
During an active turn, Send queues the follow-up in the transcript with a
Steer now action under its text. `SendToAgentDialog` saves queued
messages and their destinations per workspace. It dispatches in conversation
order after the preceding turn settles. It runs while the project is open,
including when its panel is hidden, and reloads the queue when the project reopens.
Edits and removals are available until dispatch starts. CLI work-order and
launch receipts and integrated chat's persisted request IDs prevent replay
after a lost acknowledgement.

Message Agent builds the slash picker for the selected client and connection.
It opens wherever a command is typed (`typedCommand`, from the caret), on the
phone too. Agents only run a command a message starts with, so choosing one
puts it first and keeps the rest (`placeCommand`); Ambio's own commands act and
leave the message.
It derives the checkout and session from delivery receipts. ACP and Claude
SDK session updates replace startup discovery for the same checkout and
session, including an empty inventory. Antigravity can start with its model
catalog's command list and refresh commands in the conversation's checkout.
Codex discovers enabled skills through App Server and verifies the chosen
skill path in that server before sending it. Type `$` to browse Codex skills.
Ambio keeps `/plan` and its other composer actions under their own names.
The picker uses `/agent:plan` when the CLI also advertises `/plan`.

A command's first line contains its arguments. On ACP and Claude, text on
subsequent lines becomes a follow-up after the native command succeeds.
A standalone command sends only its native invocation. Codex review and
Codex or Muse compaction run as native operations and complete before the
queue advances. Queue entries save the command and its original client.
**Send next** moves the entry ahead of later work without interrupting the
active turn. An unavailable command keeps its draft or failed queue entry.
Native operations never fall back to print, replay during team failover, or
resume automatically after a usage limit. Cursor and
legacy Codex exec keep the Ambio composer actions.

Integrated Ambio chat gets the bundled OpenCode inventory from `GET /command`
and runs direct templates through the session command endpoint. The bridge
keeps project OpenCode config isolated and filters templates and arguments
that would invoke implicit shell or file substitution. This route uses the
configured Ambio build agent and is offered in ordinary Build conversations.

Activity events may carry a stable `id`. A later event
with the same id replaces the earlier one when read. Codex uses it for its
provider items, and text a driver reads as `partial` becomes one `live:N` item,
saved at most every 250 ms as it grows and replaced in place by the whole
message. The permission desk (`archd-go/internal/api/agent_permission.go`)
holds both kinds of waiting request: permission (allow or deny) and the
agent's own questions (answered with choices or the user's words; Claude's
AskUserQuestion through the SDK's `canUseTool` callback, answered in
`updatedInput.answers` at every access level, and Codex's `item/tool/requestUserInput` through its runner callback).
Codex questions wait until answered, map text-keyed desk answers back to provider
question IDs, and refuse unanswered or cancelled requests with a request error
rather than a fabricated answer. The runner releases a turn's waiting requests when that turn
closes (`/api/agent/permission/cancel`), so no card outlives its turn on any
host. Claude Code's tool calls are items too (`claude:<tool_use id>`): the
call shows as running and its `tool_result` replaces it with how it went, a
command's output and exit code (Claude reports a failed command as an error
result starting "Exit code N") and an edit's diff from
`tool_use_result.structuredPatch`; the turn's `result` carries its usage, kept
on the run like Codex's (per turn, not a thread total). A driver's `access` lists the levels it honours (`AgentAccess`,
remembered per agent by `AgentAccess.tsx` and chosen with `AgentAccessChoices`
in the agent's guide or Settings → Agents; nothing is preselected, and the
composer sends nothing while `useAgentAccess` reports `needsChoice`);
`claudeSdkOptions` maps them to Claude's permission modes, with `canUseTool`
posting to the desk below full access, and native Codex maps Ask me to `on-request` with the human reviewer,
qualified Auto to `on-request` with `auto_review`, and Full access to `never`. An exec Codex conversation offers no choice and refuses one. A started
agent's permission questions wait in archd (`api/agent_permission.go`, in
memory) and are answered in the panel (`store/agentPermissionStore.ts`), on the
agent's pointer or in a notice. `store/agentAskStore.ts` holds every open ask
with its conversation, Ambio chat's approvals included; `AgentCursorLayer`
says which it shows, and `AgentAskNotices` raises the rest in the interruption
lane. `inject_value` asks through the same desk (`api/inject_permission.go`).
Claude Code signs in through the same installed executable and profile that
Ambio runs for turns. `electron/claudeSignIn.ts` reads `claude auth status
--json` and starts `claude auth login --claudeai` with pipes. Claude opens
its own browser page. Ambio can show the validated URL again and hand the
one-time code to the CLI through stdin. The CLI stores the account, so
terminal sessions and Ambio share it. `claude auth logout` is available for
CLI-managed accounts while no Claude turn is active across projects.
`electron/agentSignIn.ts` keeps one active flow per client and caches status
for a minute. The shared `AgentSignIn` component adapts its layout for
Settings, the agent guide and signed-out turns. Account and plan appear on
separate lines. When a turn ends without an answer, **Try again** retries launch failures in place and explicitly resends any already-executed run as a new turn in the same conversation while preserving the failed run receipt (`agentTurnRetry.ts`); `claudeNeedsSignIn` recognizes expired OAuth logins alongside signed-out prompts.

New Codex conversations use `codexAppServer.ts` over the installed CLI's stdio
App Server. The connection initializes with Ambio's own client identity, then
starts or resumes a provider thread in the conversation's existing checkout.

Codex sign-in uses a separate stdio process in `codexSignIn.ts` and the
shared provider registry in `agentSignIn.ts`. The account process uses the
selected CLI and Codex's own profile. It opens the ChatGPT authorization page
and can switch to a device code when the browser callback is blocked or the
person asks for a code. Codex stores its credentials and reports the
account and plan. Settings → Agents and the agent guide use the sign-in
capability advertised by the main process for each registered provider. They
share a 60-second status cache with failed turns, including on window focus.
A new authentication failure invalidates a cached signed-in result. Recovery
controls in failed turns hide once the account is signed in. Sign-out
is available once Ambio-launched Codex turns across all projects have finished.

Each run owns one process; subsequent runs resume that provider thread. Receipts
pin the connection per conversation (legacy receipts mean exec); exec is an
explicit choice for a new conversation. Native errors never replay a prompt
or replace a missing thread automatically. The existing MCP configuration and
scoped mapping credentials travel on the CLI configuration boundary. Scoped
mapping replaces the inherited MCP table, disables factory app/plugin/browser
endpoints and the injected Node REPL server, and leaves only Ambio enabled;
normal turns retain user MCP configuration. Disabled entries may remain in
server metadata with no exposed tools.
The composer sends acknowledged corrections with the active provider turn as
a precondition. Stop first interrupts, then terminates the process tree if it
does not exit. Full access (the default) preserves the recorded full-access
policy. Ask me and Auto, chosen in the shared access menu, select a project
sandbox for an ordinary turn and read-only for a /plan turn. The qualified Windows profile
uses the restricted-token unelevated sandbox; failures never widen access or
retry with the retired `untrusted` policy. Native initialization supplies the
version for minimum Auto qualification (semantic version >= 0.162.1); unknown
or older versions fail closed. Host listing reads only cached qualification,
starting cold discovery in the background and marking the host
`accessPending`; an open inbox reads the host list again on each poll only
while a host is pending, so Auto appears within a poll of discovery
completing without a full CLI scan every poll. A server that will not start is
retried after a minute rather than on every read. The UI and runner gate it, and
an unavailable remembered Auto selection never falls back to Full access.
Max approved these Windows profiles on 2026-11-05, superseding the earlier
every-mode full-access rule; the original decision remains in the dated record.
The server must confirm the effective sandbox and reviewer before the prompt. Approval callbacks wait on the existing permission desk
and are aborted when their owning request/turn ends. Native review runs inline,
then passes its findings into the same turn, whose answer Ambio records as for
any other run. Models come from native `model/list`,
with the CLI cache available when discovery fails; usage is explicitly a thread
total, rather than mislabelling the last inference as a complete turn.
Codex activity keeps stable item identities for streamed updates, bounded command
output and diffs; the runner compacts repeated snapshots without a count cutoff
on either stable or ordinary events. Above 2,000 cached items, the adapter evicts
completed items only after flushing them, keeping active output available while
the whole history stays on disk. A quiet turn says it is
thinking and for how long (`betweenSteps`). Child collaboration and tool items carry
agent path/name, task and status; unrelated threads and child prose stay hidden.
Automatic approval-review lifecycle and rationale use the same activity items. Every agent's turn
renders through `AgentTurn.tsx` (DECISIONS 2026-11-06), and on the phone through `mobile/src/ui/TurnView.tsx`.
Both use `src/shared/turnPresentation.ts` with `src/shared/agentActivity.ts`.
Delivery events, Ambio chat parts and host turn items become the same
`WorkItem`s; `stepView` words each step; `turnWork` drops the streamed answer, a printed-then-reported
error and the error the ending already says; `turnEnding` gives the one sentence under a turn that ended
without an answer. Its reason is the run's `failure` (`AgentFailure`), which the runner now records for
every failed or launch-failed run (`failureFrom`), else the agent's last error; a run's `detail` is a
status note and is not shown as a reason.

The phone's `TurnActivity` shows the same disclosure as the desktop, from the same `activityBlocks`,
`stepGroup`, `stepView` and `workSummary`: open under "Working…" with thinking and updates inline and
adjacent tools grouped, then folded to "Worked for …" above the answer. A turn without an answer stays
open, except one that ran out of usage (`turnFolds`): it folds above its usage line, and the message that
continues it (`RESUME_MESSAGE`) is not shown, since nobody wrote it: the new turn says enough. The clock and the animated Lookout sit in the heading only while it works. `currentActivity`
(`src/shared/remote/activity.ts`) words the step under way for the inbox and the Live Activity. The phone
derives all of it from the turn without extra relay events.

On desktop, work items stream into the reply card while the agent works, then fold into a "Worked for …"
disclosure (with usage and the run's output) above the answer. The same timeline
opens automatically under Working while the agent runs. Thinking appears inline,
adjacent tools share a disclosure, and single calls appear directly. Only a tool
call or background command that still runs shimmers: thinking, Working… and the
lines between steps stand still. Ambio keeps unclassified trailing text until a
later step establishes it as an update or turn completion confirms it as the
reply. The work disclosure keeps trailing prose out throughout its closing
animation, including when saved replies arrive ahead of activity snapshots.
Afterward, Ambio progressively reveals the confirmed reply. Saved turns and
reduced-motion views show it immediately. A
collapsed tool group names the latest running call in its summary and an open
group shimmers on the running rows. Reduced motion and forced colors use still
text. The disclosure opens on request or when you
follow a file activity link. Stopped CLI turns keep their run card and events
regardless of work-order status. Integrated chat saves the stopped turn's
partial history before allowing another prompt and reuses that transcript when
it loads history from the harness. The stopped label sits in the turn header.
Work-order metadata and feedback live inside the activity disclosure. Review
Changes presents the code and map evidence.
Drivers keep prose whole (`prose()` in `agentDrivers.ts`, a 64,000-character runaway guard)
and clip only one-line tool labels, at 1,000 characters. A turn in a worktree is told the checkout to edit
and the project it belongs to.
Driver events are `text`, `tool`, `error` and `thinking`; the turn shows the
latest few while it works. Thinking comes from Claude Code's `thinking` blocks
(when the model fills them), Codex's reasoning summaries
(`model_reasoning_summary="auto"`), Cursor's streamed `thinking` events and ACP
`agent_thought_chunk` updates. ACP keeps each streamed thought or reply under a
stable ID and settles it when the next kind of activity begins. Tool calls
update by the provider's ID, including Cursor, Muse and
Codex exec calls with no file target. A driver can also `follow`
what its host records outside its output: on the legacy exec route, in code mode (codex-cli 0.165) Codex
works through JavaScript `exec` snippets, and one that only works on data in
memory prints nothing on `--json`, so `codexTranscript.ts` tails the session's
`$CODEX_HOME/sessions/…/rollout-…-<thread id>.jsonl` and reports each
tool-free snippet as a `Script · …` tool event. The transcript is Codex's
internal format: a missing file, an unrecognised shape or a read error stops
the following with a note in the run's raw log and the turn carries on.
Mapping turns also send `MAPPING_PROGRESS` after the contract, asking the agent
for a one-line progress message before each major step. Ambio chat keeps OpenCode's
`reasoning` parts as a `reasoning` chat part, shown collapsed above the reply.

**Required CLI setup** (`RUN_NEEDS_INSTALL`): Cursor reads
Ambio’s registration from its app’s MCP settings. Its CLI card shows
the shared registration separately from sign-in and call the same installer
as guided mapping. A blocked conversation links to the CLI card. While the
composer is open, it reads the selected CLI's registration directly from the
same check as the launch guard. It rechecks on changes reported by this Ambio
instance, on window focus and every two seconds to pick up writes from other
processes. This check uses project and profile settings and config overrides.

**CLI model lists** (`electron/agentModels.ts`, renderer `store/agentModelCatalog.ts`):
Main owns model discovery and cache expiry. Setup, Message Agent and Teams
read the same renderer catalog by client ID. Refresh models asks main to run
discovery again. Main publishes a change to every window, while the windows
keep their last list visible during discovery. Ambio chat reads models from
the selected connection.

**Antigravity models** (`antigravityTransport.ts`, `antigravityCatalog.ts`):
Selecting the CLI or reopening the agent panel reads its saved catalog for the
local profile. Ambio loads a missing catalog from the CLI and refreshes a
catalog at least 24 hours old in the background. Catalogs from older builds
are rediscovered before the picker offers their choices.
Refresh models bypasses the age check. A refresh opens one empty native
`agy acp` session without a prompt or supplied MCP servers, reads model
capabilities and slash commands.
On Windows these probes run inside a private
pseudoconsole via `archd agent-catalog`, with standard streams on pipes.
Only the discovery probes write the picker catalog. ACP turns validate the
selected model against their own session. Canonical model options
retain legacy model aliases and separate thinking choices. A conversation can
change model on any turn. Default leaves the model to Antigravity. Every
Antigravity turn runs over `agy acp` (DECISIONS 2026-12-22), including
conversations begun in its former print mode, whose IDs the ACP server also
opens. The former separate "Antigravity ACP agent" client is retired;
`currentClientId` (`src/shared/agentDelivery.ts`) reads its saved receipts
sessions, remembered destination and `agy` location as Antigravity
CLI, and drops a saved path to the obsolete `agy_acp_server`.

**Grok sign-in** (`grokSignIn.ts`) runs `grok login`, which opens the browser and
catches the answer itself; "Use a code instead" restarts it with
`--device-auth`. Status is what Grok advertises when it connects, or for 2.x
whether it opens an empty session, which is then deleted. An API key is named
and cannot be signed out of. Plan limits are `grok usage --json` on 2.x and
`x.ai/billing` on 1.x. All of this follows xAI's published source and other
apps' use of it; `grok-muse-live-validation` checks it signed in.

**Muse** has no sign-in here: it documents no way to read whether it is signed
in. A turn that ends with `authRequired` says to run `muse login`. Its limits
are `usage/read`, which gives only what that process has seen, then
`muse usage` in its own words on 1.4.13 and later (`electron/museHeadless.ts`).

**Copilot sign-in** (`agentSignIn.ts`, `copilotSignIn.ts`) runs `copilot login
--web-flow` on the profile the terminal shares. Copilot opens the browser and
catches the answer itself; Ambio shows its link only when it is GitHub's own
page. "Use a code instead" restarts it with `--device-code`. Status and
sign-out go over the headless connection (`auth.getStatus`, `account.logout`).
Copilot also uses the GitHub CLI's account or an access token when it has none
of its own; those are named and cannot be signed out of from Ambio. A changed
account reads the model list again.

**Antigravity sign-in** (`agentSignIn.ts`, `antigravitySignIn.ts`) uses the
same launcher and profile as terminal and Ambio turns. The main process
serializes sign-in per host and caches status for 60 seconds. It checks for
`agy acp --login` support and opens an empty ACP session to check the cached
login without a browser. `agy acp --login` supplies the manual Google link.
Ambio validates the Google origin, redirect and OAuth state before opening the
link, then sends the pasted code or matching callback URL to the CLI on stdin.
Antigravity stores the login. Ambio keeps the URL and code in memory during
sign-in and uses plain failure messages. Cancel and the ten-minute deadline
terminate the process tree. A successful sign-in verifies the same launcher
again and refreshes its model catalog. A signed-out run offers the shared
sign-in component.

The shared ACP client applies model and thinking configuration before prompting.
When the agent cannot reopen its session, the client starts a new one and sends
`freshPrompt`, the request with the conversation so far; Muse does the same. A
native command never runs in such an empty session.

Access levels (`AgentDriver.acpAccess`, `AcpTurn.access`) map to each agent's
own controls: a session mode (Antigravity), a session option plus launch flags
(Copilot `allow_all`, `--allow-tool`, `--deny-tool`) or `session/new` metadata
(Grok). Muse gets one of its built-in permission profiles as the session opens
and an approval mode after it (`AgentDriver.museAccess`): Ask me is `:ask-me`,
Allow edits is `:ask-me` with `promptUnmatched`, Auto is `:auto-review` and
Full access is `:unrestricted`, which has no sandbox. Muse edits inside the
project without asking at every level. They are set on every turn, since a continued session keeps the last
one. A level or plan mode the agent lacks fails the turn before any prompt.
Below full access, `session/request_permission` goes to the daemon permission
desk, except for Ambio's own tools (`ambioToolCall`) and, for Grok at Allow
edits, edits inside the project. Text is cut to the desk's byte limits first,
because the desk refuses what is too long. Pending waits are cancelled on Stop
and process exit. A /plan turn still refuses requested file edits; vendor
permission rules may allow actions without a callback. Devin approves
everything.

An agent's questions (`electron/acpQuestions.ts`) come as `elicitation/create`
forms (Antigravity, Copilot) or Grok's `x.ai/ask_user_question`. They become the
desk's question cards at every access level, and the answers go back in the
agent's own shape. Mapping turns do not declare the capability.

Copilot holds its prompt open until everything it started has ended, and marks
the step that started background work "completed". Ambio asks for its event feed
(`AcpTurn.copilot`, `github.com/copilot/sessionEvent`, checked on 1.0.129):
`assistant.idle` ends the reply, and background commands and subagents become
background tasks. Messages tagged with a subagent's ID stay out of the reply; its
steps after the reply are its task's progress. An idle Copilot with nothing
running that leaves its prompt unanswered for 15 seconds (github/copilot-cli#5815)
is taken as finished. Detached commands are not tracked, since they outlive
Copilot.

Corrections go to Grok with `x.ai/interject`. It reports taking one in, and runs
one that came too late for the reply as a turn of its own, with no answer to a
prompt; `lateTurns` in `acpClient.ts` holds the run open until that ends.

Corrections go to Copilot with `_session/steering`, which it says it supports
when it connects (1.0.125 and later; an older one takes none, and `canSteer`
stays off). A second `session/prompt` would cancel the first. Copilot reads a
correction after its current sentence or step, moving a running command to the
background, and reports that with `user.message`: only then is the `sent` event
recorded and `steer` resolved. One it refuses, or is stopped before reading,
stays a draft.

Antigravity runs
accept composer corrections through the running session, retaining the process
until both the original request and any steered replacements finish. A completed
request is acknowledged before its composer draft is cleared. The client reports
the agent's message as one `live:N` item while it grows (saved at most every
250 ms) and replaces it with the whole message; each tool call is one item keyed
by its `toolCallId`, so updates replace it and keep detail they do not repeat.
ACP tool content uses the shared fields: text as `output`, file diffs rendered as
unified diffs in `diff`, and agy's `rawOutput.exit_code` as `exitCode`. Usage on
each `session/prompt` result (agy 1.5) is summed across corrections into
`run.usage`.

**Agent replies** (`AgentMessageContent.tsx`, `agentMessageFormat.ts`): replies
render as Markdown (react-markdown + remark-gfm, raw HTML shown as text).
Replies and sticky notes share `markdownMath.ts`. Its parser recognizes inline
and display LaTeX in dollar, backslash and GitHub delimiters, plus `math`
fences. Single-dollar math requires tight delimiters to preserve ordinary
prices and shell variables. The Markdown parser keeps code and link destinations
literal and gives formulas their own nodes before Ambio resolves references.
KaTeX renders visual HTML and accessible MathML with trusted commands disabled.
Vite bundles its stylesheet and fonts locally.
`normalizeAgentText` repairs what agents commonly break (a `\b` decoded into a
backspace, one-backtick fences, absolute project paths). Every way a client
names a code location - inline code, plain prose, file://, vscode://file/ and
relative links, `:12`, `#L12-L20`, `(12,5)`, "line 12 of `a.py`" - is read by
`codeReference.ts` into one file-and-line reference, and the
`remarkCodeReferences` plugin rewrites each into an `ambio://code/` link that
renders as one chip; a shortened or differently-cased name counts when exactly
one indexed path matches it. A chip with a line opens the app-wide source
viewer there (`useSourcePreviewStore` → `SourcePreviewHost`, the one viewer
symbol rows and search also open). The store keeps one tab per file; the host
keeps every tab's editor mounted and hides all but the one in front, so edits,
undo and scroll survive switching, and opening an open file again points its
tab at the new lines instead of remounting it. Closing the editor only hides
it (`visible`); tabs close from the tab strip, those with unsaved changes
asking in turn (`closing`). Each project's tab list is kept in localStorage
(`ambio.sourceTabs.<workspace>`); unsaved text is kept apart, as drafts. Inline code shaped like a symbol (`run()`,
`Scene.update`, `a.py::run`; `symbolReference.ts`) becomes an `ambio://symbol/`
link carrying the files its paragraph and the reply name; the chip asks archd's
symbol search for exact matches (`symbolLookup.ts`, cached until the files
list changes) and becomes clickable only when one definition is clear, a
class before the name being matched by line-range containment. Otherwise it
stays code. A file chip without a line, like a row
under To review, brings the map to its node through `useShowOnMap`, which
opens a collapsed system, selects the node and fits the view once React Flow
has measured it. The toolbar reserves the combined sidebar width as
`--workbench-sidebar-inset` and the canvas area ends at the stack's edge, so every
fit and selection centres in what is visible.

The editor explorer (`SourceExplorer.tsx`) has two views. Systems groups
source files by live system membership and uses the shared document
file kind for its Documents group. It initializes expansion from the first
active item's ancestors and reads note membership from canonical Floor and
visible sheet layouts. Files uses the current checkout's indexed relative
paths to group the same files and documents by folder. Both views use the
same file IDs to open tabs and keep their own expansion and scroll position.
Their shared row context menu uses file IDs to reveal the matching row
in the other view and uses the existing canvas navigation, Properties,
clipboard and desktop shell actions for each supported item.
Map / Code commands switch the workspace below the shared toolbar. App keeps
the map mounted and measured, but inert and hidden during Code, and provides
the `ambio-code-workspace` portal target for `SourcePreviewHost`. The editor
fills that space beside its left drawer. The drawer's divider
resizes by pointer or keyboard and remembers the preferred width in
`ambio:source-explorer-width`. It narrows when the editor needs space.
`SourceTabs` renders one strip above the editor with keyboard navigation,
horizontal scrolling and a menu that appears when tabs overflow. The global
toolbar anchors one full project search beside Terminal in both views.
Map results reveal the map, symbols open their source, and conversations open
in Message Agent. Escape does not leave Code, and closing
the final tab leaves its empty explorer/editor workspace.
The Code command restores saved file tabs for the current project.
Both workspaces reserve the animated `--workbench-sidebar-inset` and keep
sidebar contents and terminal processes across view switches. Code uses flat
dividers beside the sidebars. Map keeps their panel shadows.
Ask agent attaches the file or selected lines while retaining Code beside chat.
App hosts the interruption lane outside the hidden map so decisions remain
accessible in Code; hidden map keyboard handlers cannot pan or delete nodes.
The left drawer is `MapDrawer.tsx` on Map and `SourceExplorer.tsx` in Code. Both
start with `ui/DrawerButtons.tsx` and keep which list is open in `drawerStore`,
saved separately for each view and shared with the View menu. The workbench
animates `--drawer-inset` to move the drawer, resize the canvas and position the
interruption lane together (`styles/drawer.css`). The Drawings contents stay
mounted, hidden while another list shows, and the drawer is inert while closed.
The primary canvas supplies the editor host with the same note text sessions
used by the canvas cards, including revision checks, drafts and surface
editability.

**Source editor** (`SourcePreviewDialog.tsx`, `sourceEditor.ts`): the source
viewer is a CodeMirror 6 editor (DECISIONS 2026-11-03), loaded with
`GET /api/files/<id>/source`, which returns the content, its SHA-256 `hash` and
whether it is `editable` (UTF-8). CodeMirror loads language support from
`@codemirror/language-data` on demand. The live color worker
(`sourceTokenColors.worker.ts`) uses the same lazy Shiki grammars and Dark
Modern palette as the code previews. It colors the latest editor text after a
short pause and returns token and bracket ranges. CodeMirror maps the previous
ranges through edits and accepts results only for the matching document.
Native highlighting covers unsupported or oversized input and worker failures.
The editor keeps
the file's dominant line separator (`EditorState.lineSeparator`), so
`state.sliceDoc()` - never `doc.toString()`, which joins with LF - returns the
file's bytes. The pointed-at lines are a decoration field mapped through edits.
A save is `PUT /api/files/<id>/source {workspaceId, content, baseHash}`: archd
looks the file up by ID only, checks it resolves inside its root, and under one
lock compares the disk hash with `baseHash` - a mismatch writes nothing and
returns 409 with the current file, which the dialog shows as a unified diff
(`@codemirror/merge`) with Keep mine (saves over the new hash) or Use the file
on disk. Files are written in place; the watcher reindexes them like any save.
Mapping credentials cannot reach the route.

Change marks (`sourceChanges.ts`) compare the editor with
`GET /api/files/<id>/committed`, which returns the file at HEAD
(`gitworktree.CommittedFile`: `rev-parse HEAD:./name`, `cat-file`) and, from the
structural journal, who changed the file since its last commit
(`db.FileAuthorsSince`: `file.created`/`file.updated` rows grouped by actor and
work session). `Chunk.build`/`Chunk.updateB` from `@codemirror/merge` keep the
changed ranges current as the person types; the gutter and an overview ruler
(a view plugin over the scrollbar, scaled to content height) draw them. A line
is "mine" when a person edit (`input`, `delete`, `undo`, `redo`, `move` user
events) touched it in this editor; otherwise it is an agent's when every
author since the commit was an agent, else unattributed - the journal knows
files, not lines. Revert replaces a chunk with the committed lines in the
file's own line break. The outline (`sourceOutline.ts`) maps the indexed
symbols to positions and through edits, for the current symbol in the status bar and same-file
Ctrl+click; other names resolve through `symbolLookup.ts`, and following one
pushes the current place on `useSourcePreviewStore`'s history for Back. The
dialog watches its file's record in the graph store: a `file:updated` patch
refetches the source, and a new hash reloads an unedited editor through a
minimal diff (`replaceWithin`) or raises the conflict bar over edits. Unsaved
edits are written to `localStorage` (`ambio.sourceDraft.<workspace>.<file>`)
with the hash they were made against and offered back on the next open.

Ask agent (Ctrl+I) attaches code to the next message rather than writing it
into the text: it dispatches `ambio:open-agent-dispatch` with
`code: [reference]`, and the composer keeps those references beside the map
selection as chips (persisted with the draft). A range is an ordinary file
reference with a `lines` parameter (`codeReference` in `inboxModel.ts`:
`ambio://file/<id>?label=path:12-20&lines=12-20`), so archd's selection
validation, retries and history need nothing new; a turn's prompt names the
lines, and Ambio chat's hidden context carries the reference as written.
References are parsed with a pattern, not `URL`: Electron 31's Chromium gives
custom schemes no host.

**A quiet agent** (`betweenSteps` in `src/shared/turnPresentation.ts`): a turn
always says what the agent is doing. Claude is asked for its thinking in
summary (`thinking-display`), since newer models otherwise report nothing for
minutes; a tool call it is still composing has the status `writing`.

**Infra detection** (`internal/infradetect`, `internal/registry`): a pure
analysis of package imports, environment reads, the import graph and config
files (compose, `.env`, Dockerfile, Procfile, fly/vercel/netlify/render/railway,
GitHub workflows, outside the folders the project leaves out) against a 212-service registry; results are proposals until
confirmed. A generic role's entry matches only packages no named service
claims, and folds into the one named service of its role when there is one.

Several nodes of one service share its name and differ by `subtitle`
(`infra_nodes.subtitle`): each Docker container is "Docker" with the compose
service that builds it, else its folder, with any Dockerfile variant
("backend (dev)"). The instance stays the node's key, so renaming never
breaks a dismissal; `Apply` moves names stored before subtitles ("Docker /
api") into the subtitle once and keeps names a person chose. One-line text
(search, Review Changes, agents' `get_architecture`) reads "Docker
(llm-manager)" through `src/shared/infraLabel.ts`; frames, the sidebar and
the review list show the subtitle beside the name. People edit it in the
inspector or the review list, agents with `edit_infra` update, and a mapping
agent with `edit_systems` `label_host`, kept on the draft (`host_labels`) and
applied at submission to hosts still awaiting review.

Hosting evidence uses `hosts` items with a source directory or file and an
optional Docker instance (`via`). `hostingPlan.ts` chooses visual parents for
unplaced confirmed hosts from those paths and explicit deployment edges. The
Floor scene worker sizes and places the resulting subtree through the shared
system packing and incremental layout, then the regular Floor batch persists
its geometry and containment. Confirm All stages the confirmed frames until
its decisions have been submitted so the worker can place them together.

Infrastructure as code is read first (`iac.go`), because declared services
settle ambiguous imports later: CDK files (found by their CDK package imports,
read through `ReadSource`) map each `aws_<module>` to the service whose
`AWS::<Namespace>::` resource prefix it wraps; CloudFormation/SAM, serverless.yml,
Terraform, Bicep/ARM, Kubernetes/Helm, wrangler, firebase.json, platform files
and CI deploy steps match the registry's `resources` prefixes (longest wins).
Function handlers resolve to files (`fileForHandler`) and become RUNS_ON edges
plus a `hosts` folder. Package matching (`matchPackages`) treats a package one
service owns as that service; a shared package or an umbrella SDK (registry
`sdks`: boto3, aws-sdk, firebase, openai) is settled by what the file names
(`namedBy`: URL literals, `clients`, `codePatterns`), and the file reaches every
service it names. A use that names nothing waits for `settleUndecided`, which
gives it to the project's one candidate service or leaves it unresolved; an
umbrella SDK alone never creates a node. `Load` also collects the URL literals
of source files (`fileURLs`, cached by path, size and modification time), which
`matchURLs` turns into uses of the services whose URL patterns they match, and
which count toward naming a service in the files that import them; an
`api.<vendor>` host no service claims becomes a `generic/http-api` instance per
vendor. A facade (`dedicatedFolder`) needs a folder given to its role.
`secrets.go` reads secret stores: secret names from SDK calls, Vault Agent
annotations and consul-template files become contents and requirements of kind
`secret` (`Apply` keeps the kind; requirements name instances as
`service#instance`).

**Infrastructure profiles** (`internal/registry/infra_profile.go`): what is
worth recording about a resource, composed from what every resource shares,
its category, its subtype, its provider and its catalog entry
(`recordFields`, `itemFields`, `itemNames`). A profile has sections and
settings. A section's items are `infra_contents` rows, the ones detection
writes; `detail._by` names who wrote each attribute, and `mergeDetail`
(`internal/db/infra_contracts.go`) lets a person or agent change only what
they send while detection replaces only what detection found. Settings are
`infra_record_entries` rows (`internal/db/infra_records.go`): scoped to an
environment, attributed, with history, and refused when written against a
stale revision. `GET/POST /api/infra/:id/record` serves the profile and
settings; `POST /api/infra/:id/contents` validates item attributes against
it. The inspector (`InfraProfile.tsx`, `InfraContents.tsx`) and agents
(`edit_infra` ops `record` and `contents`) read and write the same rows. See
[Infrastructure profiles](INFRA_RECORDS.md).

**Investigations and runtime** (`internal/runtime`, `adapters/`): hypothesis
runs record watched functions in-process with each language's own toolchain:
Node load-time instrumentation, Python `sys.settrace`, Ruby and PHP recorders
loaded ahead of the program, a JVM agent (Java, Kotlin, Scala, Groovy), a C#
build rewriter, a Go source overlay (`-overlay`) and a Rust Cargo wrapper;
C/C++ runs under gdb or lldb-dap. A run can start a server first (`server`,
`port`) and then the command that exercises it. `GET
/api/investigation/readiness` says what runs can see per language in the
project (shown in the investigations menu). On Windows a run's command reaches
`cmd.exe` as written (`windowsShell`), and a server's process tree is killed
while its root is alive. DAP inspection for other languages is behind the MCP
debug profile. See [INVESTIGATIONS.md](INVESTIGATIONS.md) and
[INVESTIGATION_RUNTIMES.md](INVESTIGATION_RUNTIMES.md).

`CasePanel` is a bounded step carousel with one scrolling body; its styles
live in `investigations.css`. The pure `caseSteps` projection in `caseFile.ts`
turns existing events/state into stable questions, experiments, observations,
assessments, guidance, findings and proposed-fix cards without changing saved
captures or the tool protocol. Automatic following queues new steps with a
reading interval; only explicit pause or step browsing disables it. Resume
advances queued work immediately. Hover, focus and evidence interaction leave
following enabled. A compact header and single bottom control bar surround the
full-height body, with available height measured above the bins panel.
The step index, previous/next controls and pagination dots share the cursor.
For saved recordings, `caseReplayFrames` projects the complete immutable deck
with an event index and event-time case for each card. `ReplayState` owns this
deck, the selected card, applied event prefix and play/pause state;
`CasePanel` is the only player: its chevrons, dots and index seek/rebuild the
map prefix, and its Play/Pause button drives `replayNext` on a reading-time
schedule (`useReplayPlayback`). There is no separate timeline bar.
A conclusion can yield finding/fix cards at one event; bookkeeping events keep
raw counts distinct from reader steps. Recorded case IDs normalize only inside
replay; live guards remain intact. Runtime-only captures have activity cards,
and live start/stop markers cannot hijack replay. `SendToAgentDialog` accepts an
explicit investigation reply context from the card and sends through the
existing `sendCaseMessage` queue while keeping ordinary turn submission
separate. It shows queue/delivery status and preserves drafts through failures
and case changes. `caseId` is checked under the runtime's active-case lock;
feedback events and HTTP acknowledgements cannot spill into replacement cases.
The optional ID keeps existing clients and older saved recordings compatible.

## MCP surface

Five tools (`get_architecture`, `edit_systems`, `edit_infra`, `edit_sheet`,
`investigation`; DECISIONS 2026-11-19), and four prompts (`name-architecture`, and the
loop prompts `propose`, `implement`, `review` in `mcp/prompts.ts`). About 80
legacy tool names still route but are not advertised. Budget and merge rules:
[MCP_SURFACE.md](MCP_SURFACE.md). Installers for ten agent hosts live in
`electron/agentInstallers.ts`.

### Ambio tools (other MCP servers, once for every agent)

A person adds an MCP server once in Settings, MCP servers, and every agent
Ambio is installed in gets its tools. The list is `~/.ambio/tools.json` in
the `mcpServers` shape servers document (global), plus
`projects[root].mcpServers` (one project; wins over a global server of the same
name). A server ticked for several projects is saved under each root and
Settings groups identical copies into one row. `src/shared/toolServers.ts` reads what READMEs say to paste: an
`mcpServers`/VS Code `servers` block, a bare entry, one server object, or a
`claude`/`codex`/`gemini mcp add`, `claude mcp add-json` or `code --add-mcp`
command, and flags unfilled placeholders.

`electron/toolsGateway.ts` runs in the main process while Ambio is open. It
holds one MCP client per server (stdio, Streamable HTTP, falling back to SSE),
starts global servers at launch and a project's servers when an agent first
works there, expands `${VAR}` from Ambio's environment, follows each server's
tool list changes, and watches `tools.json` for hand edits. It serves the
combined list on a loopback port with a bearer token, refusing requests that
carry an `Origin`; the port and token are in `~/.ambio/tools-gateway.json`.

On startup `refreshAmbioEntry` points every `ambio` JSON or TOML entry that
launches an Ambio MCP server (`ambio-mcp.ts`/`.mjs`) at the running build,
keeping the arguments after the script and the entry's other fields. An entry
someone pointed at another command is left alone. Without it, whichever build
last installed Ambio kept serving its tools to every agent.

Agents reach it through `mcp/ambio-tools.ts` (bundled as
`out/mcp/ambio-tools.mjs`), a separate `ambio-tools` entry so agents can tell
these tools are not Ambio's. `installToolsEntry` writes it beside every
`ambio` JSON or TOML entry, launched the same way and carrying only the
`ambio` entry's transport fields. That happens on install, on startup and
when a server is saved, but only once a server exists; uninstall removes it
with `ambio`. JetBrains' XML is not covered. The bridge sends the
agent's working folder, names tools `server__tool` (64 characters at most)
and builds its instructions from each server's description and own
instructions. It long-polls the gateway and sends `tools/list_changed`. Above
`TOOL_LIST_LIMIT` (100) tools it offers `list_tools` and `call_tool` instead.
Without Ambio running it has no tools and its instructions say so. Mapping
turns don't get it (Claude Code `--strict-mcp-config`, Codex's replaced
`mcp_servers` table).

Every client gets it, by how that client takes MCP servers:

- Installed agents: `installToolsEntry` writes it beside `ambio` in each host's
  JSON, TOML or JetBrains XML (all twelve installer hosts), and uninstall
  removes it.
- Agents Ambio runs: drivers name it beside `ambio` through `toolsServer`
  (`DriverTurn.tools`): Claude Code's `--mcp-config`, Codex's `-c
  mcp_servers.ambio-tools.*` (exec and App Server, without Ambio's own
  auto-approval), Copilot CLI's `--additional-mcp-config`, and `session/new`
  `mcpServers` for ACP and Muse agents (Antigravity, Grok, Windsurf's Devin,
  Muse), which offer the model only servers the session names. Cursor CLI reads
  its installed config. `AMBIO_TOOLS_CWD` carries the turn's folder.
- Ambio chat: its harness config names it, and `<ambio-tools>_*` asks in every
  turn; a /plan turn can allow those calls (`isAmbioToolsPermission`).

Runs and Ambio chat always get the bridge (with no servers it lists nothing),
so a long session picks up servers added later. Tool names stay within 46
characters so a client's prefix (`mcp__ambio-tools__`) keeps them under 64,
and `toolListLimit` lowers the list/call threshold for clients that send the
model fewer tools (Cursor, Windsurf). Below full access Antigravity asks
about `ambio-tools` calls; Ambio does not allow `mcp(ambio-tools/*)` for the person.

What agents are told has one source, `src/shared/agentWorkflow.ts`.
`AGENT_GUIDE` is the MCP server's instructions (`SERVER_INSTRUCTIONS`), and
Ambio chat and Claude Desktop's project prompt carry it too: check the map
before a change across systems, keep the map matching the code, draw
substantial designs on a sheet and stop for approval, build only what is
approved and bind it after, investigate by running. `AGENT_RULE` is one line
pointing at those instructions; `electron/agentRules.ts` writes it into
host-specific project rule files in a hashed managed block, and at launch
`refreshAgentGuidance` (`electron/agentInstallers.ts`) brings every known
project's unedited block up to today's rule and removes retired skills beside
an installed map skill. Ambio chat gets the guide only from the MCP server
instructions, which OpenCode passes to the model; inspection detects missing/edited rules and uninstall keeps authored
text and rules still shared by another configured host. `edit_sheet(connect)`
draws typed planned edges through the existing workspace-scoped sheet API; a
live system or file not yet on the sheet is added to it, and a planned node
must already be on that sheet. `edit_sheet(draw)` takes `parent` (a live or
planned system) and `owns` (existing files/systems moved into the new one);
`edit_sheet(move)` and `edit_sheet(rename)` propose moving and renaming existing
nodes (schema 6-7). `edit_sheet(get)` returns the approved build plan and the
sheet's notes with it. A turn's prompt (`electron/directTurn.ts`) is the
request with its mode rule; the conversation so far is added only when the
agent's own session cannot be resumed.
Agents read the map by path, never by ID: `mcp/mapOutline.ts` builds one
index of systems, files and the hosts top-level systems deploy to, and renders
the outline (breadth-first, a whole level at a time within a budget, files only
once every system below is shown), lookup by word or file, and one system with
its links. `mcp/sheetView.ts` renders a sheet as what it changes. Counts
include sub-systems. Host coverage
and validation limits are in [testing/AGENTS_DRAW_FIRST.md](testing/AGENTS_DRAW_FIRST.md).

## Renderer

Sheet deletion and architecture draft discard share `components/ui/ConfirmDialog.tsx`.
It uses the workbench dialog styles and the browser's modal top layer for
background inertness and focus restoration. Each caller supplies its own
operation, and failures stay in the dialog so the person can retry.

Text fields use Chromium's local spelling and edit history. The Electron
main process sends context-menu suggestions and edit availability through
preload. `components/TextFieldMenu.tsx` matches the request to the renderer's
text field and uses the shared `ContextMenu`, keeping the field focused while
the menu is open. Native editing commands preserve the field's input and paste
events, including attachment handling in the Message agent composer.

The Floor and proposed-architecture review share `canvas/AmbioCanvas.tsx`.
Camera updates change the viewport without rebuilding the layout. Review nodes
are already fully visible, so camera movement does not restamp their controlled
array. Review/bin selectors ignore live-only agent/runtime channels. Empty flow
and trace overlays do not subscribe to the camera; active overlays subscribe to
zoom and cache world-space routing separately from screen-size pulse/callout work.
`canvas/canvasZoomChrome.ts` tracks mounted activity badges and writes camera
scale only to those elements; the registered non-inheriting `--ambio-zoom`
property avoids invalidating the full diagram's styles each frame. Each nested
canvas owns its own badges and camera. Performance regressions are covered by
`tests/e2e/canvas-performance.spec.ts`; measurements and limits are documented in
[testing/CANVAS_PERFORMANCE.md](testing/CANVAS_PERFORMANCE.md).

`canvas/sheetArrangement.ts` arranges a sheet's top level inside the scene
worker once every frame's size is known, from the homes and placed set the
scope gives it. `canvas/sheetSceneScope.ts` restricts the scene worker's sheet input to the
members of the visible layers, referenced live context, descendants, and
dependencies within that scope. The Floor keeps its own model and viewport.
New Sheet from Selection reads the projected Floor geometry, including nested
scales, and saves member rows and normalized layouts in one daemon transaction.
Initial layouts are presentation-only in structural comparison. Reparenting
on the sheet turns the affected layout into a placement requirement.

Sheets cache geometry and authoring callbacks independently of camera, selection,
layout-transition flags and runtime changes. Unchanged sheet-list polls preserve
layer identities and do not repack the canvas. `canvas/sheetPresentation.ts` merges live flags and selection
while preserving unaffected node identities. React Flow dimension notifications
are retained separately from saved layout and drag/resize snapshots: dropping
`measured` resets handle bounds and forces off-screen cards through mounting again.
Viewport culling uses the composed scene count, including planned sheet nodes,
and stays active whenever the Depth fader is set to a fixed level.
`canvas/semanticZoom.ts` caches ancestry order and reveal/detail thresholds per
immutable scene array; between thresholds an easing frame performs a binary
search and reuses the scene. Geometry/measurement edits invalidate the cache.
The fader uses the deepest prepared descriptor for the active surface; when
nothing is nested (`maxDepth <= 0`), it renders locked to `Auto`.
`CanvasViewControls.tsx` keeps fractional scrolling in the control, recycling
seven ticks. It sends whole depth levels to the canvas and defers the commit
of a fast drag until the ruler settles. Its Fit button dispatches the existing
`view.fitView` command. Fixed
depth and camera zoom share one scheduled semantic pass, with fixed depth
using the detail thresholds only for zoom changes. The resulting visibility
feeds the existing spatial worker and detail budget without a new scene fetch.
Fixed-depth exposure also stages new card shells in viewport-priority order
through the admission scheduler, with a limit of 12 per frame that drops after
slow frames. Explicit interaction targets and relationship endpoints retain
their existing priority.
Selection likewise preserves untouched objects. Search and agent reply pills use
`canvas/useShowOnMap.ts`: the latest pending request waits for a visible, measured
target and cancels wheel easing/pending growth fits on its own canvas before
flying. Cursor and bin drag diagnostics require `window.__ambioCursorDebug = true`
or `window.__ambioBinDragDebug = true`.

`canvas/scene/canonicalScene.ts` keeps the complete scene, stable ID order and
absolute geometry outside React Flow. `useCanvasRenderBudget.tsx` materializes
buffered visibility, required ancestors, selected/live nodes and endpoints of
admitted relationships. It iterates admitted IDs on camera replies instead of
mapping the project array. Flow owns a disposable interaction subset; its own
component culler can release DOM within that subset. During layout glides the
outgoing subset is retained, rather than adopting the entire project.
For a Floor projection whose initial semantic visibility is already prepared,
the preparation hook also constructs records, ID order and absolute boxes in
cooperative tasks before publication. An exact-array weak cache lets adoption
reuse those completed indexes. Selection and the runtime/slice/focus/trace
overlays carry them forward only because they preserve geometry, order, hidden
state and semantic detail; ordinary geometry/visibility edits miss that cache
and use the normal reconciliation path. Equivalent model echoes reuse record
and geometry identity. Idle overlays return the original array without stamping
unset booleans to false. Saved scenes build persistence lookups only when rows
need writing; review saved-row membership uses a set instead of nested scans.
The integrity audit remains authoritative. Floor preparation now runs that audit
cooperatively before publication, against the independent model membership. Its
completed result is cached for the exact immutable node array and membership
identity; selection/activity stamps retain it alongside the semantic visibility
index. Adoption can consume that result without repeating a project-sized audit.
Geometry, visibility, ordering or membership edits invalidate reuse and still
take the ordinary audit path. Review/sheet transforms retain their own validation.
Semantic index preparation uses bounded stable sorts (256 entries per native
sort and cooperative merges), with a linear path for already depth-ordered nodes.
No reveal threshold or camera/authoring contract changes.

Floor file projection reuses `binModel.ts`'s single-pass partition when the
canvas and bins share an indexed population and placement rules; the partition
retains all source files in input order as well as placed/unclassified/docs.
Review-specific populations keep their own filter. `DeltaPanel` leaves file and
system subscriptions inactive without a delta and builds filter lookups only
when review opens. These avoid synchronous cold-store consumer work; measured
controls and limits are in [the cold-input follow-up](testing/CANVAS_COLD_INPUT_WIN.md).
Loose-file layout membership is built only when a placement query needs it,
once per immutable layout revision. Canonical membership remains independent
of candidate geometry and is populated without temporary ID arrays. App's
authored-system decision reads system sources only; source counts are computed
when the setup screen is displayed. The [budget confirmation](testing/CANVAS_COLD_INPUT_BUDGET.md)
records repeated native cold-input results and remaining limits.
Initial-mapping Review stamps `omitConnectionHandles` in presentation data,
so full and compact nodes omit inactive React Flow endpoint components and
their store subscriptions. Disabled Floor/sheet endpoints still mount for
relationship geometry; the flag is independent of connection permissions.
The Floor and initial-mapping Review both mount the same `DocumentsPanel` in
`App.tsx` when the Documents bin or menu opens it.
`useCanvasKeyboardPan` moves the camera on one animation loop for WASD and arrow
keys. WASD ownership follows browser pointer-move and boundary events, including
surfaces appearing under a stationary pointer. Arrow keys require focus on the
canvas root, which leaves node and control navigation with the focused element.
[Dense Review measurements](testing/DENSE_REVIEW_FRAME_COST.md) retain native
controls, rejected prototypes and the remaining keyboard frame-budget miss.
See the [final adoption follow-up](testing/CANVAS_FINAL_ADOPTION.md).
`useCanvasFitView.ts` fits canonical bounds when nodes are not adopted; search
waits for accepted preparation before using a target's current measurement.
An empty scene skips new fits and releases any fit React Flow was waiting to
measure, so switching from the Floor to an empty sheet frees the camera.
Drop/initial-fit controllers have canonical geometry fallbacks. Resize snapshots
include unadopted children and apply their compensation through the normal
controlled-node callback. Only active resize owners need remain adopted.

Initial-mapping review still shows every child rather than applying Floor
semantic hiding. Its empty-pane mouse pan captures the pointer on that surface
without replacing Flow's camera math. Node drags, Shift/lasso and touch remain
native Flow gestures. Review has no edges/connection gestures: its disabled
connection handles use `display: none`, while Floor/sheet anchors stay measured.
During a review pane drag, CSS suspends the card/folder backdrop shadow filters;
resting artwork returns when Flow clears its pane-drag state. No per-move React
state or model mutation is introduced. See [review pan measurements](testing/REVIEW_POINTER_PAN.md).

Large HTTP resync snapshots use `store/snapshotLoader.ts` and its temporary
worker: transfer bytes, parse off-thread, receive acknowledged row batches and
apply only a complete snapshot. Connection changes abort the fetch/reader;
ordered WebSocket buffering remains authoritative. Small replies decode inline.
Full WebSocket snapshots/classification events remain atomic. Numeric input,
input equivalence, React-node projection and initial Floor semantic visibility
prepare cooperatively through `scene/sceneSteps.ts`. Large numeric, prepared and
spatial payloads use `scene/sceneTransfer.ts` batches on the existing scene
worker, with tokens, backpressure and monotonic spatial revisions. Generator
checkpoints and bounded entry counts do not guarantee a frame deadline for an
individual large row or primitive. Complete model storage still scales with
project size. Current lookup objects do not capture earlier canonical scenes;
this avoids retaining the complete scene history through closure contexts.
Evidence: [cold adoption and memory](testing/CANVAS_COLD_ADOPTION.md). The
[main/device handoff](testing/CANVAS_PERFORMANCE_HANDOFF.md) indexes the delivered
canvas changes, remaining scalability work and reproducible checks.

`scene/sceneGeometry.ts` contains numeric alternate-axis initialization and Floor
frame preparation, separate from `floorSceneProjection.ts` (React node data).
`scene/sceneController.ts` shares one `renderBudget.worker.ts` between Floor/sheet
preparation and spatial queries. Numeric jobs yield between loop chunks, coalesce
by channel and reject superseded tokens. Workspace/sheet scopes and immutable
input identity gate adoption and generated-placement persistence. An equivalent
metadata/save echo reuses an accepted or pending preparation. Preparation caches
are cleared when their controller/channel lifecycle is cancelled, so development
effect replay starts a fresh job rather than reusing a rejected promise.
Unchanged layout and semantic-parent echoes preserve identities in
`store/floorLayoutUpdates.ts`.
Timestamp-only layout echoes do not invalidate renderer geometry; authoritative
save timestamps remain in SQLite. Failed initial saves latch the attempt and
surface Retry instead of repeatedly rebuilding and issuing network writes.

The worker indexes conservative endpoint bounds for relationships, matching
Flow's visibility rule, including paths crossing the viewport with both endpoints
offscreen. Disconnected offscreen relationships no longer pull all their endpoints
into Flow. Endpoint shells retain their ordinary measured handles and routing;
this is not the planned batched relationship renderer. Visible high-degree hubs
still cost one edge and its required endpoint geometry per relationship.

`sceneRecords` preserves spatial revisions without JSON signatures. Admission
retention membership is prepared once per spatial revision. Initial shells
already respect the viewport buffer while the worker answer is pending. Rich
detail remains per-node subscribed and admitted in small batches. Small worker
fallbacks prepare cooperatively; scenes/relationships above 2,000 refuse a large
synchronous fallback. A worker error retains coherent content and exposes Retry.
Cancelled work that cannot acknowledge within one second is terminated, covering
an atomic packing primitive that fails to yield; current jobs then surface a
recoverable error. No such failure silently triggers a huge UI-thread rebuild.
`sceneIntegrity.ts` validates changed immutable nodes incrementally and repeats
its full canonical audit for structural revisions. Empty activity avoids full
activity indexes; scene ID signatures do not sort again on selection.

`renderBudgetStore.ts` and `nodes/BudgetedNodes.tsx` retain silhouette, compact
identity and editable detail tiers. Navigation prewarms its destination and
shared symbols while intermediate cards stay compact. Compact cards retain sheet
and checkout badges; focused relationships keep their full presentation.
See [testing/CANVAS_CANONICAL_WORKER.md](testing/CANVAS_CANONICAL_WORKER.md) for
measurements, validation and remaining cold-loading/density limits.

`nodes/VirtualSymbolRows.tsx` bounds symbol DOM work. `symbolCache.ts` owns shared
cancellable requests (four concurrent), revision invalidation and bounded LRU
storage; compact nodes do not fetch just because they are authorable. Ordered
WebSocket dispatch yields between messages through `canvas/frameWorkQueue.ts`
(3 ms / 24 messages per batch); queue overflow uses snapshot resync. Individual
messages remain atomic. `useCanvasFrameTiming.ts` samples active camera windows
and shares one renderer long-frame observer; all diagnostics are local and
bounded. Full geometry snapshots/diffs in `sceneDiagnostics.ts` require
`window.__ambioSceneDebug = true`; this investigative tracer does not run in
ordinary frames. Scene-integrity checks and recovery remain active independently.
See [testing/CANVAS_FRAME_BUDGET.md](testing/CANVAS_FRAME_BUDGET.md) for the
five-part implementation, measured results and remaining scaling limits.

`canvas/perfTrace.ts` adds opt-in stage timings for snapshot resync fetch/decode/application,
geometry/projection and worker transfer/index/query/round trip. The local
`__ambioPerfTrace.start()` switch retains 2,048 samples plus full-session aggregate
counts/maxima; no project identifiers are logged. Scale fixtures and isolated
Electron input/frame/process-memory measurements live in
`tests/fixtures/canvasScale.ts` and `tests/e2e/canvas-scale.spec.ts`; the real
SQLite query/JSON benchmark is `internal/db/canvas_scale_bench_test.go`.
See [testing/CANVAS_SCALE_BASELINES.md](testing/CANVAS_SCALE_BASELINES.md).
`CanvasMiniMap.tsx` has one React Flow store subscription and renders only admitted
marks from `minimapGeometry.ts`. Its width comes from the map's size in that store
(`minimapWidth`), which `CanvasViewControls.tsx` reads too to stay beside it. Camera updates reuse their geometry. Pointer
and wheel navigation translate client coordinates through the SVG transform and
send the shared camera-navigation event before setting the viewport. A captured
drag freezes that SVG transform while the viewport mask follows the camera. Native
E2E checks count actual React wrapper components as well as DOM nodes so hidden
subscriptions cannot regress unnoticed. Complete canonical geometry lives outside
React Flow; Flow owns only the admitted interaction subset described above.
Snapshot decoding, canonical React-node projection, worker copying and total
model storage still scale with project size, though large HTTP decoding is now
off-thread and projection/transfer are staged. This is not a completed progressive
data/adoption boundary.
Inline node fields share `nodes/useCommitOnUnmount.ts`, which invokes the latest
normal commit if a focused field is culled. React suppresses synthetic blur during
deletion; relying on browser focus loss would discard an unfinished edit.
`edges/ClippedDashedEdge.tsx` clips very long static dashed paths to the buffered
camera before SVG stroking; `clippedEdgeGeometry.ts` preserves their canonical
arc distance and real target markers. This avoids millions of offscreen dashes
without changing relationship geometry or editing. Raster parity includes the
HTML camera at ordinary/extreme zoom. React Flow defaults and connection/selection
callbacks retain stable identities: changing the default fit options during a
queued manual fit can otherwise replace its destination and duration.

React + React Flow (`@xyflow/react` 12) with zustand stores. The canvas is
`src/renderer/canvas/` (~21k lines; `AmbioCanvas.tsx` alone is ~5k and is
work item `split-ambio-canvas`). Semantic zoom reveals contents by on-screen
size; layout is deterministic frame packing that never moves persisted
geometry. One command model (`src/shared/appMenu.ts`) drives menus, the
palette, shortcuts and right-click menus. The renderer is sandboxed under a
strict CSP; privileged work goes through `electron/preload.ts`.

Global Settings (`app/GlobalCommands.tsx`, `styles/appChrome.css`) uses an
860 × 640 px frame capped to the viewport with 24 px margins. Sections share
one scrollable content panel, while the header and navigation stay in place;
switching sections resets the panel scroll. At viewport widths of 640 px or
less the section navigation wraps above the content. Shared screen title bars
and the canvas title strip contain branding, menus, status and window controls.

Brand placements use `components/ui/AmbioBrand.tsx` and the outlined SVGs in
`src/renderer/assets/branding/`, so no display font loads at runtime. Native
icons live in `resources/branding/`, copied outside asar on every platform;
`electron/branding.ts` resolves their development/packaged location. The main
process uses the A for the window, dock, notifications and tray. Clicking the
tray restores/focuses the window; it does not change close/quit behavior or
provide the planned agent activity surface. `npm run brand:icons` regenerates
the PNG, ICO and ICNS assets from the approved A. See [BRANDING.md](BRANDING.md).

Finding things by name is one lookup for humans and agents: `⌘K`
(`components/SearchBar.tsx`, results built in `canvas/searchResults.ts`)
matches systems, infrastructure and files from the store and asks archd's
`/api/symbols/search` (`db.SearchSymbols`, ranked exact → prefix → contains)
for symbols - the same endpoint behind the Model Explorer's search.
The same window also finds what Ambio keeps besides code: sheets (store),
what is drawn on them and their sticky notes (each open sheet's layer, read
once when the window opens, plus the Floor's notes), agent conversations
(the host's index, below) and saved
investigations (`/api/investigation/list`). A sheet opens; a drawn item or
note opens its surface and is shown; a conversation opens in the agent panel;
an investigation starts its replay.

**Conversation search.** The host keeps an index of what was said in every
conversation, `~/.ambio/host/search.sqlite` (`host/search/`): titles,
requests, replies and the steps' own words and commands. Reasoning, tool
output and setup mapping stay out. `ConversationIndexer` follows the host
store's commits and catches up at a start by `rev`. It reads older saved runs
and Ambio chats once, and asks archd for messages changed since the last read
(`GET /api/canvas/said`), which covers agents Ambio does not run and projects
that are not open. The index holds nothing that cannot be read again, so a
damaged file or another version is rebuilt.

`SearchIndex` narrows with an FTS5 trigram table that stores no positions,
newest first, then checks each candidate's text with `findMatches`
(`src/shared/conversationSearch.ts`), which ignores case, accents and spacing.
The results, the desktop conversation and the phone use the same function, so
they agree on what matches. A search stops after 150 ms with what it has.

A result opens its conversation with `ConversationFind`, which lights the
matches with the CSS Custom Highlight API and leaves React's nodes alone. A
conversation opened at a match is read to its first message
(`/api/canvas/history?thread=`).

System notifications go through `app:notify` in `electron/main.ts`, gated by
the `workOrderNotifications` setting, one per conversation. Main shows one only
while Ambio is out of sight (`electron/windowPresence.ts`): minimized, on
another virtual desktop, behind a locked screen, or less than half of it
showing. Windows does not tell an app that another window covers it, so
`archd window-shown <handle>` samples a grid of points over the window; macOS
goes by the page's visibility, and Linux, which says neither, by the keyboard.
`systemNotice` (`src/shared/projectNews.ts`) words them from the host's news
below, so a team's task never raises one. `store/workOrderNotice.ts` adds only
the replies of agents Ambio did not start.

What happens in every project's conversations comes from the host, not from the open project's stores.
`ConversationNews` (`host/remote/conversationNews.ts`) decides what is news, once, for both the phones'
notifications (`host/remote/alerts.ts`) and the desktop. `HostRuntime` sends the desktop `ProjectNews`
(`src/shared/projectNews.ts`): every request open now, so an answered one disappears, and the turns that just
ended. `useProjectNews` sends system notifications for every project and raises notices for the projects that are not open, marked `everywhere` so that
`clear` keeps them when the project changes, and `projectNewsStore` holds the project switcher's marks.

## Renderer development server

`electron.vite.config.ts` keeps Vite's detected workspace root in the renderer
dev server's filesystem allow list and adds the resolved directories for IBM
Plex Sans, JetBrains Mono and KaTeX. This lets Vite serve their font assets
when a Git worktree resolves dependencies through a shared `node_modules`.
Packaged builds bundle those assets locally.

## Tests and CI

- `npm run typecheck` - TypeScript with incremental state in `node_modules/.cache`.
- `npm run test:renderer` - node unit tests for renderer, shared, Electron,
  MCP, adapters and scripts.
- `npm run test:archd` - CGO daemon tests through the platform toolchain wrapper.
- `npm run test:mcp` and `npm run test:chat` - integration tests against a real
  archd and the bundled chat harness. CI reuses built outputs via the `:built`
  scripts.
- `npm run test:e2e` - Playwright journeys in Electron.
  On Windows, `playwright.config.ts` starts the run again on a separate desktop
  (`scripts/hidden-desktop.ps1`), and everything it started ends with it. CI is
  exempt; `AMBIO_E2E_VISIBLE=1` shows the windows.
  Every launch gets a home of its own (`tests/e2e/isolatedHome.ts`), so a run
  never reads or changes the profile of the person running it.

CI (`.github/workflows/ci.yml`) runs type and license checks on Linux, and
daemon vet/tests, JS units, app builds and chat integration on Linux, macOS and
Windows. Linux runs the Go tests with the race detector and the live debuggers.
macOS and Windows each exercise the native terminal and clipboard. Linux builds
the app and daemon once for MCP, chat and the eight Playwright shards, and
typechecks and bundles the mobile app for iOS.
App builds restore the compiled Whisper engines and models from a cache
(`.github/actions/dictation-cache`), keyed on `scripts/build-dictation.mjs`,
which copies them into `out/dictation` and compiles only what is missing or out
of date. Releases read the same cache. A tag can only read caches saved on
`main`, so `release-caches.yml` saves the Intel Mac's, which no CI job builds.

Every push to `main` and manual run checks everything. A renderer-only or
Playwright-only PR still runs the app suites with a real daemon build and skips
the standalone Go suite. A Go test-only PR runs the daemon suite. Changes to
`WORK.md`, this file and the canvas contract can accompany either case, and PRs
limited to those three files run only the scope check. Other paths, mixed
scopes and unresolved diffs run everything. New PR commits cancel superseded
runs for that PR.

The daemon job runs its tests through `scripts/archd-parallel-tests.mjs`, which
spreads small batches over one process per CPU, and fails if any test has no
result. Linux and Windows split the batches over two runners. It enables
`gitreadiness` on all three platforms. PRs run
the 13 core Git scenarios. Main and manual runs also exercise independent
clones, interrupted writes, large checkouts and local Git servers. The
native desktop jobs add the branch and multi-repository journeys on main
and manual runs. Linux already includes them in the Playwright shards.
The [Git map stress workflow](../.github/workflows/git-stress.yml)
runs weekly and on demand. Each OS uses the same seed for a sequence of
map edits and Git actions in two disposable repositories.
See the [readiness report](testing/GIT_MAP_READINESS.md#phase-9-regression-checks)
for replay instructions and the remaining release checks.

CI discovers Playwright tests on the tested commit and balances the shards using
`tests/e2e/timings.json`. New or renamed tests use the median duration until they
have a measurement. Each shard keeps one Playwright worker. To update the seed,
download the eight `playwright-results-*` artifacts from one representative main
run and pass their JSON reports to `node scripts/playwright-shards.mjs --record
<report1.json> ... <report8.json>`.

## Known limits

- Single-machine, single-user; no sync.
- The MCP connection binds to one root; multi-folder projects are held.
- Name-matched calls can create false edges; languages outside TS/JS, Python
  and Go get a weaker map.
- Initial indexing and re-indexing still need benchmarks on very large repositories.
- Sheet Note creation persists positioned annotations, but the canvas does not
  yet project or edit them; completion is tracked by `sheet-note-rendering`.
- macOS auto-update needs code signing.

### Sheet presentation defaults

A sheet starts with relationships hidden. Selecting a system reveals its
connections; selecting a relationship in the rail reveals and frames both
endpoint cards and the whole routed path, accents their existing outlines and explains the relationship in
the rail. Show All Sheet Relationships is a presentation toggle shared with
the View menu; it resets on sheet navigation. Proposed relationships remain
reviewable even when their lines are hidden. Moves state their original and
proposed parent in ordinary language. Added/moved markers use `canvasZoomChrome`
to retain a small screen size without invalidating the whole scene during zoom.

`SheetRail` expands contents across the rail width, with warm system headers,
folder icons and trailing disclosures above flat file rows. Nested headers use
a quieter tint instead of accumulating horizontal indentation. Connections use
a separate green-gray toolbar with a connection icon, count and trailing
disclosure. Its eye-button toggles map visibility whether the
connection list is expanded or collapsed; both controls retain their existing
sheet-view actions.
Expanded sheet entries share a backing and continuous accent frame around the
header and contents, preserving ownership without indenting the sections.
The local `SheetDisclosure` in `SheetRail` animates a zero-to-one fractional
grid track around clipped content. Sheet contents mount lazily on first opening
and stay mounted for reversible closing and preserved local disclosure state.
Planned descendants render in nested disclosure ranges while remaining visually
full-width. Closed groups are immediately inert and aria-hidden. The ownership
frame fades with the fold. To review has a CSS bottom-up entrance on mount,
using intrinsic height interpolation where supported and a clipped upward
reveal otherwise. `SheetProposalReview` retains the last pending layer for a
short Web Animations height/fade exit when the active sheet or final pending
decision disappears. `SheetReviewContent` remains inert with disabled actions
and no inspector during that exit. Reopening cancels/reverses it; switching
projects discards the retained layer. Content state stays keyed by sheet, while
the presence coordinator survives navigation. Reduced-motion rules skip the
entrance and exit, including a preference change while closing.

The Service stencil creates an authored planned API surface with protocol,
address/topic and operations metadata. Its endpoint rows use the planned symbol
projection and `UmlMetadataPanel` editor; normal source indexing does not create
planned Service nodes. Stencil help remains in individual tooltips without a
footer instruction block.

`sheetRelationshipGeometry` assigns distinct incident ports from the complete
sheet topology and caches routes by geometry/topology, independent of semantic
visibility. Previously solved routes reserve gutters; unrelated cards and
ancestor header tabs remain obstacles. Terminal leads approach their faces
normally. Each node array is prepared once per scene (absolute rects, shapes
in a grid sized to the scene's area, lane edges sorted per axis), so a route
checks nearby shapes only; candidates are tried cheapest first (length and
bends) and stop once none left can beat the best, and the cache holds every
connection on the sheet. `ClippedDashedEdge` rounds the painted corners within obstacle clearance
after clipping, reserving straight terminal ink for the bounded screen-size
arrowhead. Unfocused routes use charcoal ink with a narrow surface-colored halo
to remain legible over amber proposal borders; arrowheads have the same pale
outline. Halo dashes and opacity follow the foreground ink. Individual focus
and the overview share the same ink, dashes, width and outline; other proposed
edges dim during focus.
`AmbioCanvas` filters/routes the same `revealNodePath` projection it paints, so
revealing hidden endpoints cannot discard their edge. Revealed ancestor titles
fold into their tabs, and connection camera bounds include route detours and
endpoint cards with space reserved for the palette and open sheet inspector.

`compactSheetSystems` reuses `packFrame` and frame insets to size unplaced new
systems and automatic system moves from their contents, recursively. It modifies
only the sheet projection: authored sheet layouts and in-scope live frames
are retained. Resizing/placing a proposal explicitly makes its saved geometry
authoritative, rather than compacting it again on refresh.
