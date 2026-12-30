# Ambio Canvas Behavior Contract

Status: preservation baseline for the renderer refactor  
Baseline commit: `7e55a2a` (`Canvas: stabilize extreme-zoom resize interactions`)  
Last verified: 2026-07-22

Product direction lives in [PRODUCT.md](PRODUCT.md) and open work in
[../WORK.md](../WORK.md). This document records *behavior*; those record
*intent and progress*.

## Purpose

The agent panel permits a text correction during a qualified Antigravity ACP
turn. Stop remains available; model, mode and attachment choices stay fixed
while it runs. Sending waits for acknowledgement, keeps a failed draft, and
never creates a second work order or changes transport. Other ordinary managed
routes retain the disabled-during-work composer. Model selection chooses the
connection for a new Antigravity conversation; existing conversations retain
their connection. Tool output and diffs can be expanded without changing the
canvas selection or camera. (Approved joint Antigravity approach, 2026-11-04.)

An answered turn is complete in every mode. A new reply marks the
Sessions button until it is read; Message Agent has no mark. Changes and sent
plans are available to inspect from the turn. Checks alone stay in Details.
Sheet proposal decisions use the sheet's review controls.

This document records behavior that exists and is intentionally tuned today.
Refactors may change ownership, module boundaries, and implementation details,
but must not change these observable results unless a later product decision
explicitly revises this contract.

The contract protects the current Floor, sheet overlay, semantic zoom, node
presentation, selection, resize, drag, connection, and persistence behavior
while `AmbioCanvas` is decomposed and the application visual system is rebuilt.

## Refactor rule

Every preservation refactor must satisfy all three gates:

1. Existing unit tests and TypeScript checks pass.
2. Canvas interaction smoke tests pass at ordinary and extreme zoom.
3. Approved screenshots remain visually equivalent within the documented
   dynamic regions (timestamps, runtime counts, and asynchronous data).

Structural extraction and visual redesign must be separate commits. A commit
that claims no visual change must not intentionally alter colors, spacing,
typography, silhouettes, reveal thresholds, geometry, or interaction timing.

## Viewport and camera

- Canvas zoom range is `0.02` through `100`.
- The Properties panel is a side panel, not an overlay. It docks beside the
  Message Agent and Terminal stack (or the window edge) and takes its width from the
  canvas with one animated value (`--detail-panel-inset`), so the canvas edge,
  the minimap, the depth slider and fit button and the
  notices over the workspace all move with it and stay visible, together with
  the agent panel's own movement. It takes no room while Code is in front.
  It opens from a node's Properties menu item (or double-clicking a system);
  a link to the map elsewhere (a chip or link in a reply, a reference in the
  agent panel, Show on Map in Code) only selects the node and flies there.
- The canvas ends at the combined edge of the Message Agent, Terminal and
  Browser sidebars (`--workbench-sidebar-inset`), so fits, search results,
  selections and chips centre in the visible area. Opening a sidebar places it
  to the right of any sidebar already open; when there is not room for its
  minimum, the sidebar beside the map gives way first. Closing one returns its
  space to the workspace while the others stay open. Each left divider adjusts
  its own saved width within the available space. The minimum widths are
  360 px for Message Agent, 180 px for Terminal and 320 px for Browser when
  space permits, and shrink together in small windows. When dragged within 12 px of
  the window midpoint or two-thirds mark, a divider snaps there if its own
  width limits allow it. The divider pulses on capture and stays highlighted
  until the pointer pulls more than 24 px away or releases. Reduced motion
  uses the highlight without the pulse. The panel and workspace edges follow
  the drag. In the normal layout the other sidebar keeps its width. Releasing saves the width,
  rewraps the conversation transcript, and fits the terminal grid to the final
  size. Map and Code share this layout, with Code reserving room for Review
  Changes or the expanded explorer plus the editor so sidebars cannot cover
  Review Changes or squish Systems and Files.
- On Map, drag the divider beside the map within 64 px of the map's left edge
  to put the map away. The panels fill the window, or the space beside the
  left drawer when it is open; the drawer stays open and works as usual. With
  the drawer closed its buttons start the leading panel's own header, at the
  exact size and position they have over the map. With several panels open, a
  divider between two resizes the panel to its right and the leading panel
  takes up the difference, down to its minimum. Closing one expands the
  leading panel. Closing the last panel restores the map. Pull the leading
  divider right more than 20 px to reveal the map, borrowing space from the
  other panels if needed. On release the usual map minimum applies. The Map
  command, or choosing a drawing or an infrastructure item, returns to saved
  panel widths. A map that is put away never replaces those preferences.
  On the leading divider, End puts the map away and Right reopens it.
  Switching to Code exits this layout.
- The left drawer takes its width from the space the panels and the map share.
  Opening it squeezes the panels before the map goes under its minimum;
  closing it gives their widths back.
- Closing content is inert and slides underneath any sidebar to its right.
  The canvas edge follows the stack throughout opening and closing. Reduced
  motion applies the layout immediately.
  The workbench map pans horizontally as its width changes, keeping the same
  map point at the center at the current zoom. A camera move already in progress
  finishes before the accumulated width adjustment is applied. The saved Floor
  view follows the same width changes while a sheet is open.
  Terminal and Message Agent headers share a 34 px height and action icons.
  Message Agent keeps a single-line conversation title without a project
  subtitle, and its top-left badge shows the active client icon or splits
  diagonally across the distinct clients used in the conversation; a team
  conversation splits it between the team's lead and role agents, as the
  Teams entries in the agent menu do. While dictation transcribes, the
  microphone button's spinner is the only indicator.
  Terminal has a single control bar, no footer and no visible vertical scrollbar.
  Terminal shells and scrollback remain alive while hidden.
  Ctrl+` toggles the terminal on every
  platform, including when its input has focus. Shell editing, signals and Escape
  stay inside the terminal; the command palette remains available.
  Browser shares the 34 px header: a tab strip with New tab and Hide, then a
  navigation bar (Back, Forward, Reload or Stop, the address field, Open in
  default browser). The address field loads URLs, host names and local dev
  servers (`localhost:5173`, or a bare port), and searches anything else.
  Pages open in a persistent profile shared by every project, only web
  pages load, and a page's new windows open as tabs. Each project remembers
  its tabs; pages stay alive while the panel is hidden and close when the
  project changes. The page is a native view over the panel: while a menu,
  dialog or list overlaps it, or a divider is dragged, a still picture of
  the page stands in. While a page has focus, Ambio's shortcuts still work
  except those the page needs (editing, Ctrl+K and Ctrl+Enter);
  Ctrl+= / Ctrl+- / Ctrl+0 and Ctrl+wheel zoom the page, remembered per site,
  with a percentage badge in the navigation bar that resets it;
  Ctrl+L focuses the address, Ctrl+F opens Find in page (Enter and
  Shift+Enter step through matches, Escape closes), F5 reloads, Alt+Left and
  Alt+Right go back and forward, F12 opens the page's developer tools.
  Local links (localhost, loopback and private network addresses, `.local`
  and `.test` hosts) opened anywhere in Ambio open in the Browser panel,
  reusing a tab already showing the page; other web links still open in the
  default browser, as do local links when no project is open. In Terminal,
  Ctrl+click (Cmd+click on macOS) on a printed address follows the same rule;
  a plain click does not open it.
  The address field suggests pages from the panel's history while typing
  (Up and Down choose, Enter opens, Escape closes the list). A new tab lists
  web servers answering on the usual development ports of this computer,
  with their page titles, and recent pages. Downloads save straight to the
  Downloads folder without replacing an existing file and show at the foot
  of the panel with progress, Cancel, Show in folder and Dismiss. Settings,
  Privacy & Data, Browsing data clears cookies, sign-ins, cache, history and
  zoom after a confirmation; downloaded files stay. Closing the last tab
  hides the panel, which opens again on an empty tab.
  Agents use the panel through the `browser` tool. An agent's first page opens
  in a tab of its own, marked with a sparkle icon (in place of an empty tab in
  front), and every agent action brings the panel on screen with that tab in
  front. With no project open the agent is told to open one. While an agent
  works in a tab, a strip under the address bar says so with Take control;
  the person's first click or key in the page also takes control, and the
  strip then offers Hand back, until which the agent's actions are refused.
  An agent that changed how the page shows (a phone size, dark mode) leaves a
  badge in the navigation bar that shows the page as itself again. Agents
  browse signed out of everything unless Settings, Privacy & Data, Agents in
  the browser says Your sign-ins (or Off); an agent asks before using one of
  the person's tabs, once per tab, and before each upload.
  A page's alert, confirm or prompt shows over the page in the panel, with
  the site's host, and the page waits; "Don't let this page show more
  dialogs" quiets it until it loads again. Dialogs in a tab an agent drives
  are answered for the agent instead.
  An HTML file an agent links in its reply (`![caption](page.html)`) shows
  as a button that opens it in the panel; a file that is gone says so.
  Comment on the page (the speech-bubble button) lets the person click an
  element or drag over an area, write a comment, and Add to message: the
  comment and a picture of that part of the page go into Message Agent's
  draft, and picking starts again until Done. Picking does not take control
  from an agent.
- Navigation from outside the canvas (a file chip in a reply, a row under To
  review, a system in the mapping review list) brings the node into view the
  way search does: it opens a collapsed system, selects the node and fits once
  the node has been measured. All of them share one flight and its framing.
  Search and Model Explorer open the Floor for a live target outside the
  current sheet's scope.
  A file chip that names a line, or a symbol chip, opens the source viewer at
  that line or definition instead, leaving the map where it is. Show on Map
  in the editor menu takes the same flight to the file and keeps its tab
  and edits open. The explorer still provides navigation to systems.
- Initial viewport is `{ x: 0, y: 0, zoom: 0.5 }`, followed by `fitView` with
  `0.14` padding.
  If the scene becomes empty while a fit is pending, the request settles
  without moving the camera and later fits can proceed.
- Automatic live-growth reframes are debounced through classification and
  animate pan and zoom as one camera move. A pending reframe yields while the
  user is using the map - a press, drag, scroll or key on it, including the
  depth control - instead of being discarded or fighting the gesture.
  Zoom In Map, Zoom Out Map, Fit view and Zoom to Selection are navigation
  too: they cancel any pending automatic fit, which never lands on top of them.
- React Flow's wheel zoom is disabled. Ambio owns wheel zoom.
- Each wheel step multiplies or divides the target zoom by `1.15`.
- Zoom eases toward its target by `15%` per animation frame.
- The flow coordinate beneath the pointer remains beneath the pointer while
  zooming.
- Wheel zoom works over revealed file-node content. An explicit `nowheel`
  ancestor opts a surface out of canvas zoom entirely.
- Click the minimap to center the canvas on that point at its current zoom.
  Drag the viewport without changing where you grabbed it, or drag from outside
  it to center the view under the pointer. The minimap keeps its scale and
  origin while dragging, and the drag continues outside its border. Scrolling
  over the minimap centers the pointed area and changes zoom one step, within
  the canvas zoom limits. A continuous scroll at the same pointer position keeps
  its original target. Arrow keys pan while the minimap is focused. These gestures
  operate the camera in any canvas tool mode.
- An overflowing region inside a node (file descriptions, symbol lists, class
  members) owns the wheel even at either end. Reaching the end of text never
  becomes camera zoom. Content without overflow leaves the wheel to the canvas;
  the canvas root itself never counts as node content. Invisible compact/detail
  title copies cannot intercept the active layer's scroll or editing controls.
- Normal mode pans with the primary, middle, or secondary drag accepted by
  React Flow. Selection mode reserves primary drag for partial-box selection
  and limits panning to middle/secondary drag.
- Click empty canvas or tab to the canvas to focus it. Unmodified arrow keys
  pan that canvas while it has focus. Focused nodes and controls keep their own
  arrow key behavior. WASD continues to follow the pointer.
- The canvas does not snap nodes to a grid.
- Off-screen culling activates above 40 composed React Flow nodes, including
  planned sheet nodes (the implementation threshold since the October 13 audit;
  150 is the separate large-scene initial-materialization threshold). A fixed
  nesting depth also enables culling on smaller scenes.
- Camera and selection updates retain measured node dimensions, so already
  initialized off-screen nodes do not remount just to be measured again.
- Search and agent reply file pills wait for their target to be visible and
  measured before flying. A newer pending navigation supersedes the older one,
  and explicit navigation cancels wheel easing and pending growth reframes on
  that canvas. Flight duration remains 850 ms.

## Rendering budget (approved 2026-10-20)

- On the initial-mapping approval canvas, a mouse pan begun on the empty pane
  captures that pointer until release. Node gestures, Shift/lasso selection and
  touch/pinch remain React Flow interactions; nested canvases own their pointer.
  This review surface has no connection gestures or drawn relationship edges,
  so its connection handles are omitted from both full and compact node
  components. CSS hiding alone leaves their camera subscriptions active. Floor/sheet
  endpoint handles retain their ordinary geometry. While this review camera is
  being dragged, decorative card/folder shadow filters are suspended and return
  when panning ends. Resting artwork, node drag/resize chrome and WASD retain
  their normal appearance. This is an intentional motion-cost reduction added
  for the 2026-10-23 review mouse-pan regression.
- Above 40 composed nodes or at a fixed nesting depth, spatial visibility runs in the same worker as
  numeric Floor/sheet preparation. Complete canonical geometry lives outside
  React Flow; its interaction collection contains the admitted region and
  required interaction/relationship ancestors and endpoints. Canonical layout,
  semantic membership and authored dimensions remain independent from culling.
  Pending preparation retains the previous coherent scene and shows progress.
  Only current workspace/sheet/model requests may adopt geometry or persist
  generated placement. Equivalent metadata/save echoes reuse preparation.
  Small worker failures can recover cooperatively. Above 2,000 entities or
  relationships, no huge synchronous fallback is attempted: retain coherent
  content and offer Retry. Unresponsive superseded work is terminated after its
  cancellation acknowledgement deadline instead of blocking newer work forever.
- Large HTTP snapshot reads and canvas preparation publish only completed,
  current results. Byte decoding runs off-thread for large replies; row/geometry
  transfers use acknowledged batches. Projection yields without publishing
  incomplete hierarchy or saving stale placement. Same-scope preparation keeps
  coherent content visible; empty/new scopes release old prepared models.
  Failure remains recoverable without synchronously decoding a huge reply.
  This scheduling change preserves authored geometry, reveal thresholds and
  navigation timing; it does not imply a fully paged project model.
- Floor preparation may precompute canonical indexes before publication.
  Selection and activity overlays reuse these only while geometry, ordering,
  hidden state and semantic detail remain unchanged. An inactive overlay does
  not replace the scene. Geometry/visibility edits still reconcile and all
  candidates still pass the existing integrity audit. That same audit may finish
  cooperatively before Floor publication and be reused only for the exact node
  array and canonical membership, including trusted presentation-only stamps.
  Cancellation never publishes a partial audit; edits invalidate the result.
  Semantic-index sorting yields in bounded chunks without changing stable depth
  order or reveal thresholds. Sheet-specific composition remains authoritative.
- A drop lands in the smallest frame under the cursor that is semantically
  shown. A system folded away inside a closed frame, by zoom or by the Depth
  fader, is never a target: dropping on the closed frame puts the node in
  it. This holds for notes, files, systems and hosting frames alike.
- The detail budget has a 240-screen-pixel buffer and retains recent admissions
  for 450 ms, capped at about two buffered screenfuls, to absorb quick reversals.
  React Flow additionally culls offscreen components; retention no longer requires
  their DOM or subscribers to stay mounted. Fit includes viewport-culled nodes
  and excludes semantically hidden descendants. Canonical geometry remains
  available for camera bounds, offscreen drop targets and resize compensation.
  Relationship admission includes viewport-crossing endpoint bounds even when
  both endpoints are offscreen; disconnected offscreen paths need not adopt
  their endpoints. Admitted endpoints initialize ordinary handles and preserve
  valid offscreen routing after their shells unmount. Layout glides retain the
  outgoing interaction subset until the transition phase ends, so final-position
  culling cannot cut off a moving card.
  While the first spatial answer is pending, root shells already respect this
  buffer; startup must not admit every off-screen root at once. The same active
  node and relationship endpoint exceptions apply.
- The minimap is 100px tall and has the shape of the map on screen, 56 to
  200px wide, so the view fills it. It follows the map's size on every frame as
  the sidebars move, and the view control stays beside its edge; a drag on it
  holds its shape. It retains its colors, rounded marks, viewport mask and
  admitted-node bounds. It has one surface subscription and creates marks
  only for admitted nodes, rather than a subscribed component per project entity.
- Focused inline titles, symbol names and metadata finish their normal save
  before culling removes the input. Escape still cancels the draft. Removing a
  browser input does not itself dispatch React's blur event; drafts must not be
  silently discarded during camera or semantic visibility changes.
- Very long static dashed relationships draw only their buffered viewport
  segments. Their canonical route, dash phase, real endpoint arrows and click
  target remain equivalent to the full route. No arrow is added at a clip cut.
  Explicit search/reply fits retain their target and 850 ms duration through
  concurrent canvas updates; default Fit options cannot replace a queued request.
  Navigation issued during preparation waits for its accepted geometry. A manual
  navigation takes priority over initial automatic framing.
- A node smaller than 8 pixels on its shortest side may use its silhouette;
  anything larger shows at least its icon and name (Max, November 30, 2026:
  blank cards in compressed systems read as failing to load).
  Other background file cards use compact identity while detail waits. Systems
  and infrastructure retain their normal identity at readable sizes. Selection,
  dragging, hover at rest and live visual signals admit the editable component.
- Detail admission prioritizes the viewport center and grants at most six
  promotions per frame, adaptively reducing that count after a slow frame, with
  a 3 ms scheduler deadline. React/browser commit work is not preemptible; this
  is an admission limit, not a guaranteed 3 ms total frame.
- A navigation flight prewarms its destination and symbols. Intermediate new
  file cards remain compact while the camera moves; previously admitted detail
  may be retained. A superseding search cancels its old symbol-prefetch consumer.
- Rich file detail unmounts after its 250 ms exit crossfade. Symbol lists render
  a visible window plus four rows of overscan, retaining a focused editor. Source
  actions, authoring, list scrolling and keyboard navigation remain available.
- Empty editable symbol categories use one compact Add first function/variable/
  class button that combines the empty state and add action. Read-only and
  loading lists retain plain status text. The member tab determines what is added.
- Shared symbol requests have independent consumer cancellation, a four-request
  concurrency limit, revision invalidation, short-lived empty replies and a
  bounded LRU. Large lists do not create one DOM row per indexed symbol.
- Local diagnostics record camera frame tails, renderer long frames, detail
  admissions, requests and background batches. There is no uploaded telemetry
  or idle animation-frame sampling loop. Full geometry mutation tracing requires
  `window.__ambioSceneDebug = true`; scene-integrity protection remains active.

- An initial layout save failure is reported with Retry. It must not create an
  automatic save/repack loop; retry cannot write another workspace's geometry.

## Semantic zoom

- The view control beside the minimap matches its height on the Floor and
  sheets. The depth rail sits above the Fit icon. Fit also works in flat
  scenes and leaves the chosen depth in place.
  When the loaded scene has no nesting (such as an empty map or a flat scene),
  the depth rail still appears above Fit with only the Auto toggle, disabled so
  it cannot be switched.
  Equally spaced ticks of equal weight and opacity scroll past the centered
  level badge. Near either end the ticks stop scrolling and the badge moves
  to the edge of the rail, with Auto at the top and the deepest level at the bottom.
  Click a nearby tick, scroll, or drag slowly to step through levels. Fast
  drags move farther and coast on release. A fast gesture applies its
  destination when it settles. Arrow keys step one level, Page Up and Page
  Down step five, and Home and End jump to Auto and the deepest loaded level.
  Reduced motion skips coasting and animated settling. Auto follows the existing
  rendered-size thresholds. Level 0 shows top-level
  nodes, and each lower tick adds one nesting level from the loaded scene.
  Changing the level keeps the camera in place. The choice carries across a
  project's sheets during the session and starts at Auto when changing projects.
  Fixed depth uses the viewport buffer and existing detail budget. Symbol
  loading and file detail still follow zoom, and explicit navigation can reveal
  its target and ancestors beyond the chosen level.
- At fixed depth, newly visible card shells are admitted in viewport-priority
  batches. Already admitted cards and navigation targets stay responsive while
  a dense view fills in.
- A measurable container reveals its children when
  `sqrt(worldWidth * worldHeight) * zoom` reaches the reveal size:
  `sqrt(mapWidth * mapHeight) * 0.41` screen pixels, between 240 and 480
  (`revealContainerPx`; Max, 2026-12-29). A system so opens at the same share of
  the map whether the map has the window or half of it. Resizing the map
  applies it at once. File detail does not follow it.
- A child cannot reveal before all of its ancestors reveal.
- Hidden descendants fade to opacity `0`, become non-interactive at opacity
  `<= 0.1`, scale toward `0.92`, and blur toward `3px`.
- Opacity transitions over `0.25s ease-out`.
- Opening a system is sequenced (`REVEAL_MOTION`, changed 2026-10-27): its
  centred name fades out over `200ms`, and only then do its tab title
  and the nodes it reveals fade in over `300ms`. Revealed nodes mount already
  visible, so their entrance is played on mount, anchored to the moment of the
  reveal; a node scrolled into view or remounted later has none. Closing is
  immediate: the contents unmount, the tab title fades out over `120ms` and the
  name returns over `240ms`. Reduced motion skips the node entrance.
- A node being dragged or directly interacted with is forced fully visible. It
  is not opened: a container zoomed out to its centred title keeps that title
  while it is dragged. Navigation to a node (search, links) opens its ancestors.
- The mapping review canvas has the same semantic zoom as the Floor (changed
  2026-10-27; it used to reveal every system and file at once): systems start
  closed with their name, and open as you zoom in.
- The Documents bin opens the project document reader during mapping review.
  The proposal review shortcuts yield to the reader and its bin button.
- Revealing a node never makes it draggable when its scene locked it: review's
  approved and live nodes stay in place at every zoom.
- Mapping review draws the hosts the agent placed top-level systems on as
  frames around them, nested as on the Floor (Railway holding the Docker
  container that holds the service). Dropping a pending system into a host
  frame puts it on that host; dropping it out of every host clears its host,
  and a host left holding nothing disappears. The frames themselves are not
  saved with the proposal.
- The first arrangement of a map with nothing saved, on the Floor and in
  review, places the top level only: unhosted systems and outermost hosts.
  A host stands for the systems it runs, at the size of its packed contents,
  and connected neighbours settle beside it. Review arranges by the indexed
  dependencies between the proposal's files and draws none of them. A host
  frame keeps that place while the review is open.
- In review a host frame is dragged like a system and stays where it is put,
  and it does not move when a system beside it does. Its place lasts for the
  session; it is not saved with the proposal or carried to the Floor.
- Review shows the Depth fader and Fit beside the minimap, as the Floor does.
- The review list opens folded at the top level and draws the same tree:
  each host is a row holding the hosts it runs and the systems placed on it.
  Keeping a host confirms it with the hosts inside it and approves the pending
  systems it holds; dismissing it removes its frame, and what it held moves
  up to the enclosing host or the top level. A host row shows its subtitle
  when it has one; the agent sets it, or the inspector on the canvas does.
  Each row carries a line for every level it sits inside. The review screen
  has no step label, key hints or host tags: the list is names, counts and
  the two decisions.
- A hosting frame shows its service ("Docker") as the title and which one it
  is ("llm-manager") as a subtitle: under the title when the frame is closed,
  after it in the open frame's tab.
- The initial fit settles the zoom tier once it lands; a visibility pass queued
  by its last animation frame is dropped rather than folding the scene back.
- File detail reveals when effective zoom reaches `1.075`, where effective
  zoom is viewport zoom multiplied by the node world scale.
- File details crossfade over `0.25s`; hidden details do not receive pointer
  events.

## World geometry and presentation

- A depth-zero file frame is authored at `220 x 110` flow units.
- File cells halve per depth level (`FILE_SCALE = 2`) with floors of
  `80 x 44` flow units.
- Grid gap and system header height are derived from half the file-cell height
  at that depth.
- File content uses a `220 x 110` presentation reference.
- Infra content uses a `260 x 160` presentation reference.
- Systems use their authored presentation base dimensions, falling back to
  their current dimensions and then `620 x 420`.
- Presentation scale is uniform and controlled by the limiting axis. Resizing
  may change aspect ratio without stretching typography or internal chrome.
- Presentation scale is `canonical size / authored design size`. Both terms are
  canonical: it carries no world-scale factor on either side, so it is blind to
  nesting depth and to interior compression. It is computed once, in the
  projection. Components consume it and must never re-derive it from rendered
  dimensions.
- Depth reaches system chrome through `DEPTH_TITLE_PX` and nowhere else.
- A frame has two scales. `scale` is its own size in its parent's space;
  `interiorScale` is how much it compresses its contents. A child's world scale
  is `parent.worldScale x parent.interiorScale x child.scale`.
- A frame's own geometry, chrome, and presentation scale are never expressed in
  terms of its `interiorScale`, so compressing an interior cannot disturb the
  frame itself or anything outside it.
- Containment shrinks inward; it never grows outward (Max, 2026-11-11). When a
  saved frame's children no longer fit (one grew because files were assigned
  to it), the frame keeps its size and position and compresses its interior
  until they do. The shrink is anchored at its children's top-left, so the
  first child stays where it was, clear of the title, and the arrangement is
  unchanged. Only the frame that received new children may grow (or compress,
  hemmed in by neighbours); frames above it never move. Every compression is
  anchored this way, including a frame compressing as new children arrive. A
  saved layout with a child sticking out, or shown under its parent's title,
  is repaired the same way when it is next drawn. A frame, at any
  depth, that cannot fit by compressing grows and moves to the nearest spot
  that keeps the gap from its siblings.
- A frame closes gaps that departures leave among the members Ambio placed;
  positions you set are never moved. Every Floor layout row records who placed
  it (`placedBy`): a hand drag or resize writes `hand`; Ambio's own placement
  (a newcomer's free slot, fitting a frame to its contents, tidy, an approved
  proposal) writes `auto`, and fitting a row you placed keeps it `hand`. Rows
  saved before this existed count as `hand`. When a member leaves a frame by
  any route (an agent reparenting, ungrouping or deleting it, a file
  reassignment, a drag out, or its geometry being forgotten), archd slides the
  `auto` members back into the free space in reading order, never past the
  member before them and within the frame's current width, using the frame
  gap and anchored at the members' original top-left (which already clears the
  tab). Then an `auto` frame shrinks to fit what it holds, anchored at its
  children's top-left like the inward shrink above, and the same repeats up the
  ancestors until the first frame sized by hand. It happens in the departure's
  own transaction, so live clients and a refresh draw the same layout, and
  Undo restores every row it moved exactly.
- Child positions and sizes convert through the parent's **content** scale;
  the parent's own box converts through its own world scale.
- An automatically placed Floor system without saved dimensions starts at
  `320 x 220`. Before placement, it fits its contents from the deepest systems
  up, keeping valid child layouts and placing new children with the normal
  frame gap and tab clearance. The same geometry is used live and on refresh.
- Every layout write replaces a whole row, so `interiorScale` is mandatory on
  `FloorLayout` - a writer that is not about compression must carry it through.
- Node shells fill the live frame synchronously. Shell geometry must not trail
  resizing through a React-state measurement loop.
- Container children remain visually stationary when a north or west parent
  edge moves; their persisted local positions are compensated accordingly.
- Dragging a container moves every descendant as one rigid visual body; child
  wrappers must not ease behind the parent.
- A released node stays where the pointer left it, and a resized node keeps the
  size it was released at; any settling animates from there. On a sheet the
  drag's or resize's interaction snapshot is held until the worker has projected
  the new layout (or failed), because until then the prepared geometry is still
  the layout from before the gesture.

## Node visual states

### Files

- Compact and detailed states share one shell and one frame.
- Detailed symbol content remains `nodrag` and `nopan` but does not suppress
  canvas wheel zoom.
- Dimmed files render at opacity `0.22` with reduced saturation.
- Watched/runtime files can display pulse, call count, args, return,
  exception, rate-limit, perturbation, and verdict feedback.
- Runtime exception, rate-limit, perturbation, and success states keep their
  current semantic colors.
- Live filesystem edits always ping the affected file regardless of writer.
  Updates use teal, creation uses green, and deletion performs a red exit
  before semantic removal.
- Review Changes is where users revisit file changes after the live mark fades.
- A new file without an explicit home waits in the Unsorted bin and does
  not appear on the Floor. The
  bin pulses once for the first arrival of a burst and stays lit until the
  burst goes quiet. Assignment to a system is when the file arrives on the
  canvas, shown as `ADDED`; moving between systems shows as `MOVED`.
- The agent's `get_architecture` scope `unclassified` lists the same files as
  the live Floor's Unsorted bin. The live bin count agrees with a freshly
  loaded Floor after assignments.
- The Unsorted and Documents windows open directly above their buttons,
  right-aligned to them, wherever the buttons are: they move left when the
  agent or terminal panel is open, by that panel's width.
- The header shelf is the strip at the top of a pad and the body below it is
  the page, so the shelf carries the warmth and the body stays plain. On a
  sheet the shelf deepens to pad yellow; on the Floor it stays quiet.
- File connection handles remain invisible until React Flow needs them and
  must never create a large invisible interaction surface at extreme zoom.

### Systems

- The system structural silhouette exists at every zoom.
- The centered identity and the detailed header/grid crossfade according to
  child reveal.
- A change to a hidden descendant surfaces on the nearest visible semantic
  ancestor: its edge flashes in the change's colour. No card pops off a
  system (Max, November 30, 2026): the pointer of the agent working on a
  hidden file stands on the system and names it (Agents on the map).
- Nothing an agent does is drawn on the systems it passes through: no
  outline, scan or ripple on a system (Max, November 30, 2026).
- A hidden file is never outlined where it sits: that marks something you
  cannot see. The system keeps its centered identity throughout.
- A file card carries no change label (Max, November 30, 2026): a changed
  file shows its outline in the change's colour, and what an agent is doing
  is said by its cursor. Other change labels stay screen-sized while they fit
  their target and are not drawn when they do not; there are no change dots.
- An agent's work plays on its session's timeline (Max, November 30, 2026).
  Every file step and map call joins that session's queue, and a player takes
  one beat at a time: the cursor flies to the beat's targets, the beat shows
  what it brings there (an edit, a system
  materialising in green, one dissolving), then pauses briefly. A beat never
  shows while its cursor is still in flight; behind, the cursor flies faster
  (up to 1.8x), pauses shorten, consecutive reads fold together and the
  oldest reads drop, but never a change. Changes from the daemon wait for the
  beat that brings them, however long the queue (a 30 s safety net); new
  nodes are placed at once but veiled so the cursor can fly to them; a
  change no beat claims shows within 0.6 s. Each thing keeps its own order;
  one session never stalls another. An Ambio call names its conversation, so it plays in
  that session's queue even with two sessions of one agent. Work with no
  place on the map (a file in the Unsorted bin) is done in the open, never at
  the bin and never parked on an unrelated file. With no agent at work, every
  change shows at once.
- The timeline plays for someone watching. While the window is minimised or
  covered, every beat shows at once, so coming back shows the map as it is and
  never an agent acting out work it finished long ago. A turn that ends plays
  out its last three beats at most; the rest show at once.
- Dimmed systems render at opacity `0.3`.
- Each branch has its own map (DECISIONS 2026-11-24): the Floor shows the
  map of the branch it is on. Nothing on the map says what other branches are
  doing (DECISIONS 2026-12-25): no tabs, badges or tints on systems or files,
  and no setting to bring them back. The branch menu lists each worktree with
  how much it changes, its agents, and how many systems it shares with another
  branch; Properties lists a system's under "Changing on other branches".
  Nothing on the canvas opens or moves because a worktree appeared.
- Show on the Floor (in the popover, or by opening a session
  on another branch from the Sessions list) moves the Floor to that checkout
  and its branch's map. Files keep their identity; the change in contents is
  reconciled quietly, and nothing is journaled. The camera does not move, so
  a system on both maps stays under the eye. While the map comes in, the
  diagram dims and a notice in the middle of it, clear of the corner controls,
  names the branch it is moving to ("fix-login, Switching from main") beside a
  turning ring. It reads "Now showing its map" and fades once the branch's map
  is there. If it takes longer than 12 s the notice says it is still loading
  and can be dismissed.
- When the project has more than one branch map in play, a label in the Floor's
  lower left says which map it shows ("fix-login, Map over main"). It matches
  the Unsorted and Documents buttons in the other corner.
- Detached maps show the first eight characters of the commit ID. Only a
  revision open in a checkout can mark other systems. For a reused branch
  name, "Previous map" offers to bring in the saved edits or set them
  aside. Both actions address the earlier map.
- A merge that brought a branch's map in says so once at the foot of the
  Floor, with a way to Review Changes. Everything else a merge leaves lives in
  the map's button in the lower left, which appears even when only one map is
  in play. A dot and a few words say what waits, red for a paused merge or a
  problem and gold for a choice ("Merge paused", "4 files to place",
  "Changes left behind"), for as long as it is true. It cannot be dismissed
  and covers nothing. Pressing it opens the details above it; pressing outside
  or Escape closes them. The button's chevron points up, at them, while they are open.
  Clashes are a table: one row per system or file, one column per branch,
  each cell the place that branch puts it; pressing a cell settles that row
  and a column's head settles all of them, with Undo. Give to an agent puts
  them on a conversation's message instead, and the button says who is placing
  them; Map clash can also be attached from the message box. Placing the file
  by any means settles its clash, and so do two sides that come to agree. On
  the phone they are a row above the sessions, given to an agent or chosen
  there. A branch Git no longer has whose map changes never came in (squash
  merged, rebased or deleted) offers to bring them in or set them aside.
- A failed automatic map merge shows "Merge paused" on the map's button, and
  opens to both branches and the reason. For a deleted branch the reason appears in its existing
  notice. A failed choice stays available. If either side changed, the
  Floor refreshes the choice for review. A second merge touching the same
  system or file waits until the first choice is settled.
- "Map merge paused" also names a file the branch never committed as its
  map edits saw it. Unrelated edits arrive first. Ambio checks again by
  itself, and "Bring them in now" brings the rest in at once (not in a
  folder of several repositories, where a missing file cannot be placed).
- A project holding several repositories has one Floor. Empty automatic
  top-level repository frames are hidden. Keep authored frames, frames
  with children or files, and deliberately nested frames visible. Retain
  their layouts and branch labels. A system can contain files from several
  repositories. A branch switch in one repository replaces that repository's
  systems and assignments, keeping the other systems and shared names in
  place. Opening a repository in Source Control only selects a Git target.
- Nested branch map notices identify both repository and branch. Only
  show choices for the current checkouts. Each choice refers to the exact
  revision displayed. Keep a failed choice available for review.
- Source Control can locate an existing repository frame on the Floor.
  Opening a repository row shows Source Control for that checkout while the
  shared Floor continues to show the project.
- No two members of one frame overlap on the Floor, at any level (Max,
  2026-12-26: "I should never see systems overlapping"). A place already given
  to a node that is not saved yet counts as taken, and one that outgrew its
  place finds another. Whatever overlaps all the same, such as a map saved that
  way, is separated when it is next drawn, and saved: members that overlap
  nothing never move; of those that do, what you placed stays first (the latest
  of two), then the larger, then a card lying under its frame's title, then
  automatic repository frames, and the others go to the nearest free place.
  It runs innermost first, so a frame is fitted around where its members ended
  up. Notes may lie on what they are about. (`separateOverlappingSteps`.)
- Drop preview translation affects the visual shell, not the logical React
  Flow frame or interaction chrome.
- Systems support custom colors (`systems.color`, editable in Properties, the
  system right-click menu, and `edit_systems`). A system with an explicit
  color tints its folder fill by `15%` over its depth `--panel-*` base; an
  uncolored descendant inherits the nearest colored ancestor's hue stepped
  deeper (`+7%` per level, capped at `26%`), while systems with no custom color
  in their lineage keep neutral `--panel-*` fills and depth-palette accents.
  Color changes on the Floor are presentation-only and undoable via Edit → Undo.
- A new system gets a color of its own when nothing above it has one: the least
  used curated swatch, whoever adds it and however (a person, an agent, a built
  sheet, a move out of the system it took its shade from). Undoing that move
  takes the color back. Slate is never given, since it reads as no color, but a
  person can pick it. A system a sheet shows without its parent keeps the shade
  it has on the Floor. Repository frames stay neutral, and what is directly in
  one counts as top level. Clearing a color leaves it cleared. (Max, 2026-12-29.)
- Mapping colors the map: every top-level system in a mapping proposal carries
  a color, the agent's own choice or else the curated swatch least used by the map and
  the proposal's other roots. Mapping Review draws those colors (sub-systems in
  their root's inherited shades), and approving a system keeps its color.

### Infrastructure

- Category determines silhouette; provider/service determines identity and
  accent treatment.
- Proposed infrastructure is dashed and renders at opacity `0.65`.
- Missing registry entries retain an editable fallback node rather than
  disappearing.
- Only hosting infrastructure (platforms, containers) is on the Floor, as
  frames that hold the systems they run. Everything code talks to lives in
  the Infrastructure list in the left drawer.
- The list opens and closes from its button in the left drawer. Adding
  infrastructure starts from the `+` in the drawer's title bar; the toolbar
  has no infra button.
- Detected infrastructure is proposed and waits at the top of the sidebar
  until it is confirmed or dismissed. Dismissal is sticky.
- Confirm All introduces its hosting frames in one Floor layout pass.
  Hosting and ordinary systems share sibling placement, packing, resizing,
  Tidy Layout, and drag containment. The pass sizes new containers from their
  contents before placing them beside existing systems and notes.
- Finishing a mapping review shows the map that was reviewed: each host frame
  where it was drawn, holding exactly the systems reviewed inside it, in
  whatever order they were approved. A system left off every host stays out,
  and a new host collects nothing while the review has systems to decide.
- An unplaced confirmed host can collect systems from deployment evidence once.
  A host is unplaced until the Floor has saved its layout row, so the record
  lives in the project: a frame emptied on purpose stays empty on every
  machine. Saved containment stays authored. A later outer deployment can
  take a standalone container with its contents intact.
- The Floor draws a confirmed host only while it holds a system or file,
  directly or through a host it runs. A host holding nothing is listed in the
  sidebar as "not on the map"; Show on map there draws it for the session so
  systems can be dropped into it. Its saved row is kept either way, so an
  emptied host does not collect systems again and returns to its old place.
- A gateway (API Gateway, subtype `gateway`) is never a frame, on the Floor
  or in review. The sidebar lists it under Services as a Gateway with its
  route count, and a mapping cannot place a system on it.
- Selecting a sidebar row highlights what touches it: each visible box that
  touches it is outlined (dashed when only an import is known), the frames
  holding those boxes stay lit, and every other box and edge dims. No lines
  and no labels are drawn on boxes; hovering an outlined box names the
  resource and what the box does with it. Touching boxes out of view are
  counted once per edge of the view, and clicking a count fits them into view.
  Choosing a hosting row frames its host the same way. Both frame in the part
  of the canvas the sidebar leaves showing, after Properties has made room.
  Selecting a system or file while the sidebar is open lights the rows it
  touches; hovering a lit row says what the selection does with it. All of it
  lasts only while the selection holds, and panning or zooming does no extra
  work for it.
- Systems carry no infrastructure chips.
- A contract gap (a topic published with no consumer, or the reverse) marks
  the sidebar row and heads the inspector.
- Infrastructure Properties uses the inspector's own parts: section bars,
  property tables, fields and links. It shows the resource's profile in
  order: a section for each kind of item its type holds, then Settings,
  Provider and About, then More. A section bar carries the item count and an
  Add control. A row shows up to three values from its first recorded
  attribute and any known reader or writer counts; open it for every
  attribute, who wrote each, its source and code links, and Edit. Recorded
  settings show their value, environment, state and author. Settings nobody
  has recorded are tags under "Not recorded", folded when there are more
  than six. Code relationships, setup, detection evidence, resource settings
  and the history of settings start collapsed under More. Indexed evidence
  opens the source at its recorded line. Detected items show before the
  profile has loaded.
- Adding a resource through the Infrastructure catalog selects it and opens
  Properties, including when it is a host with nothing running on it yet.
- Fit, zoom and Tidy Layout are View-menu and keyboard commands. The canvas
  combines Fit and Depth in the view control beside the minimap (Project chrome).

### Planned UML elements

- Planned and partial elements remain visually distinct from realized/live
  elements.
- User-authored planned elements are approved intent. Agent-authored planned
  elements enter as pending proposals and must expose Confirm/Reject directly
  on the canvas.
- Pending and rejected agent proposals never enter planned reconciliation,
  build specs, or dispatched Sheet context. Rejection is final; agents poll
  the proposal status and must not implement before approval.
- The same holds for everything else an agent proposes on a sheet: moving an
  existing file or system, renaming a system, a new relationship. Each is
  listed under To review in the sheet rail with Confirm/Reject, and its name
  there takes you to it. Until decided, a moved or renamed node carries a
  dashed amber outline. What a sheet changes about a node is a small badge in
  its card (`SheetChangeBadge`: Added, Moved, Renamed, Moved + renamed) that
  keeps its screen size at any zoom; a renamed system shows the new name with
  the current one struck through under it, and an unfocused relationship is
  drawn dashed charcoal with a narrow ivory outline, contrasting with amber
  proposal borders. Rejecting a move puts the node
  back where the Floor has it; a rejected relationship is not drawn.
- A sheet's relationships route between the facing sides of the two nodes,
  with orthogonal gutters and small rounded corners, and carry no text label
  over node titles. Incident connections use distinct ports; reserved gutters
  discourage overlapping routes. The last segment approaches the target face
  normally, with enough straight ink for its bounded screen-size arrowhead.
  Rounded corners stay within the route's obstacle clearance.
- Selecting a connection in the sheet sidebar reveals both endpoints and
  their complete route, including below the normal semantic zoom threshold.
  Revealed ancestors keep titles in their header tabs. The camera fits the
  endpoint cards and route detours clear of the stencil palette and open sheet
  inspector. Individual navigation and the all-connections view share the same
  dashed charcoal ink, width, ivory outline, arrowheads and source dots; other
  proposed routes dim while focus is active. Camera and selection changes
  alone do not reroute the connection. The camera frames a connection once
  when it is focused; zooming afterwards is not undone when semantic zoom
  redraws the route or folds an endpoint into its system.
- The stencil palette sits at the top left of the canvas, below
  the left drawer's buttons while the drawer is closed. The PROPOSAL band is the only mode badge.
- Opening a sheet, by any route, clears its "an agent proposed…" notification;
  none is raised for a sheet that is already open.
- Planned/partial outlines are dashed; realized/flattened outlines are solid.
- Realized members display independently from pending members.
- Status colors remain: planned/neutral, partial/warning, realized/success.
- Dispatch snapshots the active Sheet's approved build spec together with its
  live Floor context and the user's text. Later Sheet edits cannot mutate an
  already queued work order.
- Work-session presence is projected onto every declared live file/system
  boundary. Multiple agents can remain active on the same boundary and are
  shown together; finishing one session removes only that agent's presence.
- Morning Delta compares agent-produced claims with immutable dispatch
  snapshots. A matching plan or planned edge dispatched before the change is
  EXPECTED; unmatched agent work is DRIFT. Human work is not judged against an
  agent work order.

## Selection and resize

- A selected resizable node has one authoritative selection outline. Node
  components must not add a duplicate selected-frame border.
- The outline is one composed screen pixel at every viewport zoom.
- Eight resize anchors are located at the exact `0%`, `50%`, and `100%` SVG
  frame coordinates.
- Each visible resize anchor is `8 x 8` composed screen pixels.
- Each resize hit target is `18 x 18` composed screen pixels.
- Outline, visible anchors, and hit targets share one SVG coordinate system.
  CSS inverse-transform placement must not be reintroduced.
- Resize starts from controlled fractional width/height. Integer DOM
  `offsetWidth`/`offsetHeight` measurements are fallback data only.
- Pointer-to-flow conversion remains floating point. At `100x`, a one-screen-
  pixel movement changes geometry by `0.01` flow units.
- All eight directions resize independently, preserve the opposite edge when
  clamped, and support arbitrary aspect ratios.
- Pointer capture loss, pointer cancellation, window blur, rerender, and
  unmount terminate the resize session cleanly.
- Selection chrome follows the node's own DOM transform and must not update
  through an independently sampled portal frame.
- The shell drop shadow is suppressed only during active resizing to prevent
  Chromium from retaining a stale filtered surface.

## Selection, editing, and connections

- Read-only mode disables node changes, edge changes, dragging, connecting,
  box selection, and element selection.
- Box selection uses partial intersection while selection mode is active.
- Editable text, symbol rows, buttons, and scroll regions do not begin node
  drags or pane pans.
- Right-clicking an editable text field on the canvas opens the text editing
  menu. Opening it keeps focus in the field so an inline rename only commits
  when the user actually leaves the field or submits it.
- Double-clicking a live file (any shape, including class cards) selects it
  and opens the whole file in the code editor at the top, with no lines
  highlighted. Its Properties open from the right-click menu (Properties;
  Open Code in Ambio is the menu's first item). Systems, infrastructure and
  planned files, which have no code to open, keep opening Properties on
  double-click. Double-clicking editable text edits it, as before. (Max,
  2026-11-03.)
- Code fills the workspace below the application chrome (Max, 2026-11-17).
  Its left drawer has the same buttons for Systems, Files and Sessions. Open tabs form a single row
  above the code, aligned with the explorer header. Project/Git and Terminal /
  Message agent remain accessible. Both views share the right sidebars and their
  animated inset, widths and sessions. The sidebars cast a shadow on Map and
  meets Code at a flat edge. Map stays mounted and measured, but
  hidden and inert while Code is in front; its keyboard handlers cannot pan
  or delete a selected node. Map / Code is an explicit view switch. Escape
  dismisses the focused editor widget, menu, search or sidebar, never Code.
  Ask agent retains Code beside the conversation. Map and Show on map only
  hide Code: its tabs, unsaved edits included, stay open, and the next file opened
  from anywhere joins them as another tab. Tabs close only from the tab
  strip: a tab's ×, a middle-click, or its right-click menu (Close, Close
  Others, Close All); a tab with unsaved changes asks first, each in turn.
  Opening an open file (from chat, search, a symbol row or Back) goes to its
  tab at the new lines, keeping its edits; following a definition opens the
  other file in its own tab. Ctrl+Tab / Ctrl+Shift+Tab and Ctrl+PageDown /
  Ctrl+PageUp switch tabs while the editor or its tab strip has focus, without
  taking terminal/chat input. Arrow keys and Home/End navigate the tab strip;
  overflowing tabs scroll and reveal a compact open-files chevron. The active
  tab stays visible when space changes. Closing the final tab leaves an empty
  Code workspace. Each project's open tabs are kept across restarts.
  Past 12 tabs, the least recently used tab without unsaved changes closes.
  (Max, 2026-11-04.)
- Editable source uses Dark Modern syntax colors for every indexed source
  language. Matching parentheses, square brackets and braces use color by
  nesting depth, ignoring brackets in comments, strings and regex literals.
  Colors refresh after edits. CodeMirror's own highlighting covers files
  beyond the live highlighter's size budget.
- The editor's left sidebar opens on Systems and also has a Files tab.
  Drag its right edge or use arrow keys on the divider to resize it.
  The preferred width survives collapse, view switches and restarts. Narrow
  layouts limit the applied width and restore the preference when space returns.
  Files browses project directories and includes text outside the index,
  listing folders before files. Each sidebar tab keeps its own expansion
  and scroll position. The same file opens the same editor tab from either.
- Systems browses the live system hierarchy, with loose
  source files under Unsorted and indexed documents under Documents. It
  initially reveals the first open item's ancestors. Branch guides show
  nesting. Switching tabs preserves sidebar expansion and scroll and marks
  the active item when its row is visible. Clicking a file, document or note
  opens or activates its editor tab.
  Floor notes and notes from open sheets appear under their containing
  system, or under Notes when loose. A sheet's planned systems can contain
  its notes. Note editability follows the canvas surface.
- Right-click a sidebar row, or press Shift+F10 while it is focused, for
  actions for that item. Show in Files and Show in Systems switch the
  sidebar view and expand and focus the file's path without opening a tab.
  Files can open in the editor, copy paths, reveal on disk and go to the
  map when placed. Systems and folders can expand or collapse a branch,
  systems can open their Properties, and notes can open, show on the map
  or copy their Markdown. Escape closes the menu and returns focus to its row.
- Right-clicking in the code editor opens its own menu:
  Go to Definition, Ask Agent About This, Save, Cut, Copy, Paste, Select All, Find,
  Copy Reference, Revert This Change (on a changed line) and Show on Map. A
  right-click outside the selection moves the cursor there first. Escape
  closes the menu and leaves the editor open. (Max, 2026-11-04.)
- Floor nodes are not manually connectable.
- Nodes become connectable on an active editable sheet overlay.
- Planned edges may connect planned and live sheet members according to the
  current sheet authoring rules.
- Default rendered edges use the orthogonal edge implementation.

## Floor, sheets, and persistence

- The Floor remains the live base model.
- Sheets project a scoped view of the live Floor plus sheet-specific proposals
  and notes. Leaving a sheet restores the complete Floor and its camera.

### Placement on the Floor is meaning (decided 2026-10-01)

See [PRODUCT.md §2](PRODUCT.md). On the live Floor:

- Dropping a file inside a system makes it belong to that system; dropping a
  system inside another nests it; dropping either on open canvas takes it out
  of every system. Infrastructure hosting (a frame around what it runs) is
  visual and changes no ownership.
- Ownership is recorded before the layout is saved, through the one recorded
  path for meaning edits, so where a node sits and what it belongs to never
  disagree. A refused edit rolls the layout back with an explanation.
- A live reparent uses the system's new owner when its saved layout points
  at the old parent. A drag layout already in the new parent and visual
  infrastructure hosting stay in place on the live Floor.
- Rearranging within the same parent is presentation and records nothing.
- Indexing leaves source unassigned. Unplaced source appears in Unsorted
  from the first indexed file, including before anyone creates a system.
  Repository frames with explicit file placements remain visible.
- A live system's title is renamable in place.
- Every meaning edit confirms itself with a notice that offers Undo, and
  appears in Review Changes attributed to you.
- Sheets, proposal reviews and the unsorted bin only ever write their own
  layout layer; none of this applies there.

### What a sheet is (revised 2026-07-30)

- The canvas shows the visible sheets' live members, the descendants of their
  member systems, and their planned nodes and notes. Proposed placements and
  connections bring in the live nodes they reference. Live dependencies require
  both endpoints in scope. A blank sheet opens with an empty canvas and the
  stencil palette.
- The sheet rail's + asks what a new sheet starts with (Max, 2026-11-11):
  Blank sheet, or Copy of the Floor, whose members are everything at the
  Floor's top level. Members bring their contents and follow the Floor, so the
  copy opens as the Floor does and stays live.
- Naming a new sheet happens in the rail row: Enter or its return button
  creates it; Escape or its cancel button closes the row and creates nothing.
- A sheet's overview is a clean proposed arrangement. Relationships are hidden
  by default; selecting a node shows its connections. Selecting a relationship
  review row frames and accents both endpoints and explains the interaction.
  Show All Sheet Relationships exposes the broader view and resets when the
  active sheet changes. Hidden lines never remove items from proposal review.
  Visible proposed relationships retain a readable screen-space line weight
  when zoomed out, with an arrow showing which system uses the other.
- Proposed relationships choose endpoint faces and orthogonal gutters together,
  avoiding unrelated cards and folder tabs. Ancestor frames are traversable
  context. Routes attach to actual perimeters, retain selection, and cache by
  scene geometry rather than camera position. Stroke, dashes, hit targets and
  arrowheads have bounded screen sizes at wide and close zoom.
- Moves and additions have small screen-size markers, without a second dashed
  perimeter. Selecting a move explains its original and proposed parent.
- Unplaced new systems and automatically moved systems fit their contents using
  the shared packer. Explicit sheet positions/sizes stay authoritative; neither
  compacting nor reviewing a proposal rewrites Floor geometry.
- Automatic sheet compaction accounts for nesting, world scale and interior
  scale when reserving header clearance. A system's dimensions and its layout
  row agree, so projection cannot reuse an oversized Floor frame.
- To review stays compact in the sidebar. A nested addition and its connections
  form one change card; independent additions and connections between them
  remain separate. Inspect changes opens a nonmodal panel with additions,
  connections, moves and renames grouped for individual decisions; the compact
  card shows actual system/file/connection counts and descriptive intent.
  Group approval/rejection applies exactly the displayed pending parts in one
  revision-checked transaction. A stale plan refreshes for review without
  retrying approval; approved children/connections cannot have unapproved parents
  or endpoints. Request changes records the reason against each selected part.
  Opening a sheet reveals To review upward from the bottom over roughly 260ms,
  without replaying the entrance on ordinary updates to an existing card.
  Leaving the sheet or deciding its final proposal collapses/fades the review
  downward over roughly 220ms. The exiting snapshot is immediately inert and
  hidden from assistive technology, its actions disabled and inspector closed.
  Reopening reverses the exit; another sheet cannot be cleared by the old exit.
  Reduced-motion mode removes the review immediately.
- Approval removes pending decisions, not navigation. Each sheet row has a
  chevron that expands its additions, meaningful live edits and connections before
  and after approval. Expanding a sheet does not activate or display its layer;
  selecting a content entry opens that sheet and reveals nested/off-screen
  content. There is no separate bottom Contents section.
- Sheet, system and Connections disclosures expand/collapse their actual height
  over roughly 240ms with a short fade. Reversing a toggle mid-transition starts
  from its current position. Contents mount on first opening and retain local
  state afterward; closed content is inert and hidden from assistive technology
  immediately. Reduced-motion preferences disable these transitions and the
  To review entrance.
- The sheet tree omits unchanged live context, connection-only endpoints and
  layout-only repositioning. Explicit reparenting, reviewed renames and authored
  file design remain discoverable; Connections retains all of its endpoints.
  The underlying sheet membership and build context are unchanged by this filter.
- Expanded sheet contents fill the rail width. Systems use warm tinted headers,
  folder icons and trailing disclosure controls; files use flat rows below.
  Nested systems use a quieter header tint rather than cumulative indentation.
  A continuous accent frame joins the owning sheet header to its expanded
  sections, with a shared backing and closing bottom edge. Collapsing the sheet
  removes that frame; opening an inactive sheet's contents does not activate it.
- Connections use a compact tinted toolbar with a connection icon, count and
  right-side disclosure, distinct from the system tree without a separator
  rule. The map-visibility button belongs to this toolbar and includes an eye
  icon; it is available on the active sheet whether the connections are
  expanded or collapsed.
- Stencils use equal top and left canvas insets. On short windows the palette
  scrolls within the available space.
- A normal sheet-title click makes it the only visible overlay and primary
  editing target. Ctrl/Cmd-click toggles additional layers without changing the
  primary target; hiding that primary promotes the last remaining visible layer,
  or returns to the Floor if none remain. The Floor stays the base. Active rows
  are teal; other visible layers use a quieter tint. Titles allow two lines.
- Sheet rows omit checkboxes, type abbreviations and author badges. A hover/
  keyboard-focus menu and the same right-click/Shift-F10 menu provide Rename,
  Discuss or implement, and Delete. Connections visibility lives inside the
  expanded active sheet. Approval confirms a plan; implementation is separate.
- Delete sheet opens a modal that names the sheet. Cancel has initial focus,
  and Escape or Cancel closes the dialog and returns focus to the sheet
  actions. Only choosing Delete sheet submits the deletion.
- Planned file headers use their declared filename and the normal language
  icon. Cards and Properties share a single filename, language and description
  model, including path-derived languages and legacy descriptions stored in
  notes. Recognized file extensions override stale language metadata. There is
  no separate semantic filename in the file UI, and no repeated full path in
  the body; paths remain in the proposal data and hover context. Filename edits
  preserve directories. Description and function/variable/class controls remain
  available together, with the same members editable in Properties. Explicitly
  clearing descriptions/members cannot resurrect legacy notes/member lists.
- Language menus use the browser top layer at screen size, outside node
  stacking/clipping. They stay within the window, follow their anchor, support
  keyboard selection and outside-click dismissal; Escape restores focus to the
  language button. Closed menus do not mount their option lists.
- Proposed systems show their responsibility below the collapsed title.
  Full description editing uses the normal Properties inspector (double-click
  the frame); there is no separate information badge on the header ledge.
  Cards and Properties share the same metadata/legacy-notes fallback, including
  explicit description clearing.
- A sheet never shows two systems, or anything else beside each other, on top
  of one another (Max, 2026-12-26), and neither does the Floor when something
  arrives: a system that cannot shrink its contents enough to stay clear of
  its neighbours grows and moves to the nearest free place.
- A sheet showing fewer than half of the Floor's top-level systems brings them
  together (`sheetArrangement.ts`): each keeps the direction the Floor has it
  in and closes in until it meets the others. A sheet with half of them or
  more, such as a copy of the Floor, keeps the Floor's arrangement; what was
  removed from it still counts.
- A system shown without the one it sits in on the Floor is shown at full
  size, as top-level systems are. A live system that takes in something new on
  a sheet grows to show its contents at full size, and the systems around it
  that hold it grow too. New systems drawn without a size match a system of a
  few files, and a note written without a place goes beside the rest.
- What a person or an agent placed on the sheet stays put, and moving one item
  leaves the others where they are.
- If an incoming proposal compresses an existing live context frame, sheet
  preparation refits its content subtree against each frame's canonical body
  insets, using the final inherited scale. Its children cannot shrink upward
  into the title. Outer frame geometry, neighboring frames and saved Floor
  layouts remain unchanged; unchanged authored interiors are not repacked.


- A sheet is a scoped proposal about the live architecture, made of three
  kinds of opinion: moves, additions and removals. Its live members provide
  the context for that proposal.
- All three are design intent. Removal must be expressible, because "this
  system should be dissolved" is as much a proposal as drawing a new box; a
  sheet you cannot delete from can only describe growth.
- **A proposal never touches reality.** Removing a live node on a sheet takes
  it out of that sheet's picture only. Leave the sheet and it is there again.
- **A removal is always recoverable, and not through undo.** Undo is a
  keystroke you must think of in time and it decays the moment you do something
  else. Every removal stays listed on the sheet that made it, restorable long
  afterwards, because changing your mind about a proposal is normal.
- A removal whose node has since genuinely left the Floor is kept and marked,
  never silently dropped - otherwise the Removed list cannot be trusted.
- Removal wins over a move, so a node is never both gone and animated into
  place.
- The same delete gesture means different things in different places, so the UI
  states which: sheet-only content is really deleted, live code on a sheet is
  proposed for removal. On the Floor, Delete never touches code: a selected
  system is ungrouped (its contents move up a level, undoable), and a selected
  file stays, with a notice that deleting code goes through a work order.
  Changes that need code start from the right-click menu instead: New
  System Here… draws a planned system on a new sheet, ready to send, and
  Delete This File… / Delete <system>'s Code… draw the removal on a new
  "Remove …" sheet and open the send dialog with it attached. Split System…
  draws a "Split <system>" sheet with the system as context and two new
  systems to name and fill before sending. Drawing a
  connection between two live nodes on the Floor draws "A uses B" on a new
  sheet the same way. A connection's source is always the node it was drawn
  from, whichever overlapping handle the pointer grabbed.
- New Sheet from Selection… (right-click a system, file or infrastructure
  node, or New Sheet in the selection bar) starts a sheet with what is
  selected, of every kind; right-clicking a node outside the selection
  starts it with that node alone. The selection keeps its Floor spacing,
  alignment, world dimensions and in-scope nesting. The initial layout is
  presentation only. Opening a populated sheet frames its scope with 0.2
  padding.
- On a sheet, the removed node leaves that sheet's picture together with
  what sits inside it, a notice offers Restore, and the sheet rail lists it
  under "Removed on this sheet". Once its code is really gone it is marked
  GONE there, and a work order that carried it counts it as done.
- Edit → Undo / Redo step back and forward through the meaning edits made on
  the Floor, and through moving and resizing nodes there (a move that changes
  which system a node is in is a meaning edit and undoes as one); in a text
  field they undo typing. Undoing one from its notice takes it off the stack.
  Sheet removals are not on it, nor is placing a node for the first time.
- When the code disagrees with a meaning edit (the file lives outside its new
  system's folder, or its imports still mostly connect to another system),
  the edit still happens; its notice says where the code disagrees and offers
  Make the Code Match…, a work order with the fix written. It is never done
  for you. The offer stays on the change in Review Changes while the code
  disagrees, and the sent order shows what Ambio found when it re-checked the
  code ("Checked by Ambio"), separate from the agent's own report.
- Live nodes outside the visible sheets' scope are excluded from the scene.
- A member saved without geometry keeps its Floor world position and size.
  It stands on its own if its parent is outside the scope. Proposed into
  another parent, it is placed in free space inside that parent. A planned
  node with no position is placed in free space.
- A node the sheet moves detaches from Floor containment, because a proposed
  arrangement is not bound by the current one.

### Sheet mode is signalled by the surface

- A sheet never communicates its mode by degrading the architecture. Live nodes
  render at full opacity and stay selectable, inspectable and connectable,
  because a sheet is precisely where you work ON the architecture - fading the
  thing you are reasoning about to 45% and making it inert is what made a sheet
  feel like drawing on glass over the map.
- The signal lives entirely in the environment: a cooler paper tint beneath the
  nodes, a framed viewport edge, and a standing mark stating that the live map
  is untouched.
- Structural context nodes are equally undimmed. They are context, not scenery.
- Repositioning remains the one gesture reserved to a sheet's own members,
  because a sheet-local move must persist as an override rather than moving the
  Floor. Selection, inspection and connection are never reserved.
- A node the sheet has an opinion about is marked, so what a proposal *changes*
  is distinguishable from what it merely *contains*.

### Node material is declared in exactly two blocks

- Floor stock is declared on `.react-flow`; sheet stock on planned elements
  within a sheet. Same token names, two values. Node material lives nowhere
  else, so reconciling or unifying the two is a matter of comparing two lists
  rather than searching the codebase.
- **Material marks what is PROPOSED, not which surface you are looking at.**
  Live code renders identically on the Floor and on a sheet. Only planned
  elements - new files, classes, systems - take sheet stock. If the same file
  changed appearance between views, the map would stop being one thing you
  trust and become two drawings of it.
- The BOARD still changes with the mode, because the board is the mode. The
  nodes are not.
- Sheet stock MUST be scoped to `.react-flow` itself, never to the
  `.ambio-sheet-mode` container that wraps it. `.react-flow` declares these
  tokens on itself, and a custom property declared on a closer ancestor always
  beats one inherited from further up - so setting them on the container is
  silently a no-op. This produced a real bug with no error and no warning:
  sheet headers stayed Floor-grey while every other part of sheet mode worked.
- Tokens the canvas does not redeclare (`--sheet-presence`, `--sheet-ink`)
  belong on the container, with the chrome that reads them.
- The exit target uses the same Floor stock as the live canvas.
- The Floor follows the desktop theme. Light is the parchment board with cream
  cards; dark is a charcoal board where frames sit a step above the board and
  cards a step above the frames, so nesting reads by brightness. Each Floor
  stock token carries both values through `light-dark()` in its one block, and
  sheet stock does the same in its block, so a theme change repaints without
  re-rendering and keeps scene geometry, selection and camera.
- A system's colour is stored once, as authored. The canvas paints it through
  `canvasInk.ts`: lifted toward white for strokes, glyphs and the minimap on
  the dark Floor, and mixed as authored into the frame fill, scaled by
  `--system-tint-gain`, so a frame never outshines its cards and deeper frames
  do not glow. Language marks are lifted the same way.
- On a dark sheet the blueprint board is darkened under the nodes, the planned
  pad header is the same yellow deepened to carry light ink, and the scanned
  paper grain shows at reduced strength (`--paper-grain-gain`).
- The left drawer and its buttons, Depth ruler, Fit button
  and minimap follow the theme, each on an opaque surface so they read over the
  Floor and over sheets.

### Sheet mode enters and leaves symmetrically

- Sheet mode is a PHASE, not a boolean. It stays applied through `leaving` long
  enough for the exit to play, and only then unmounts.
- A CSS keyframe on a pseudo-element that exists only while the mode class is
  applied can animate IN and never OUT: the moment the class is removed the
  element is gone. Every value in the sheet chrome is therefore a transition on
  a presence variable, which makes both directions the same move run in
  opposite directions, and makes an interrupted switch resolve to a real value
  rather than jumping.
- `leaving` keeps the sheet id, so the chrome it belongs to is still on screen
  to animate. Dropping the id with the phase is what makes an exit snap.
- Switching directly between two sheets re-enters rather than leaving, because
  the board never goes away and a fade-out/fade-in would read as a flicker.
- Anything that changes value with the mode - including the header shelf colour
  - transitions back on exit. A single snapping value is as conspicuous as an
  entirely missing animation.

### Sheet transitions

- Switching between the Floor and a sheet animates, because a cut between two
  static layouts hides what moved, what was added, what was taken out, and
  whether it is even the same map.
- One rule decides everything: **a node fades when it exists in one world and
  not the other, and glides when it exists in both.**
  - Moves live in both worlds: they glide and never fade. Fading one would say
    "created" or "destroyed" about a file that exists either way.
  - Additions live only on the sheet: they appear on entry, depart on exit.
  - Removals live only on the Floor: they depart on entry, appear on exit -
    the same vocabulary inverted, because a removal is an addition seen from
    the other side.
- Live nodes outside the sheet's scope leave the canvas on entry and return
  on exit.
- Arrivals wait for the rearrangement to be underway so the eye follows
  movement first; departures leave immediately so they are clear before the map
  settles.
- Transition state is a projection, never canvas state, so a layout, zoom or
  selection pass cannot strand a node mid-flight.
- Opacity is driven by explicit progress rather than a CSS keyframe, so an
  interrupted transition resolves to a real value instead of snapping.
- Switching sheets mid-flight takes out whatever the previous sheet was
  bringing in; content is never stranded half-visible. A node the new plan
  accounts for is never additionally faded.
- A half-faded node never swallows clicks meant for the map.

## Changed connections

- A connection between files that appears or goes draws nothing by itself: no
  pulse, no line, no surfaced signal (Max, December 26, 2026). The map's
  connections update in place, and what changed is read in Review Changes.
- Live reindexing diffs file imports and the resolved call graph, and reports
  only what was added or removed; it never deletes inbound relationships owned
  by another source file.
- Connections stay focus and selection driven, never permanent all-graph
  wiring, so the Floor cannot collapse into a spaghetti graph.

### Systems change in view (Max, November 24, 2026)

- A live change to an existing system is never silent. A rename turns over
  like a departures board: each letter of the old name flips through others
  and lands on the new one, left to right, the tiles melt back into the
  title, and the folder glows as it lands. A system nested elsewhere, or a file moved to another system, glides
  there with the same easing as a drop, and the system it joins pulses once.
  A removed system dissolves where it stood once its contents have moved out,
  and an undo that restores it while it dissolves keeps it.
- Reduced motion skips all of these: names change, nodes move and removed
  systems leave at once.

## Review Changes

### A history, not a queue (Max, November 17, 2026)

- Review Changes is a record to look back on. It lists what changed in the
  Floor's checkout, newest first, grouped by day: one entry per agent turn
  Ambio ran (Ambio chat and every CLI it starts), the commits that recorded
  other work, and what is not committed yet. A turn that changed nothing on
  the map or in the code has no entry.
- Nothing in it is waiting on you. Opening it marks nothing, closing it (the
  command again, Escape, or ×) acknowledges nothing, and nothing counts changes
  as left to review: there is no Mark reviewed, no Later, no seen marks, and
  the launcher shows no review count.
- Each entry has two halves. Map lists changes for that entry's window of
  time as verb-first sentences, with a short second line when there is more
  to say. Opening an entry frames and lights everything it changed at once,
  dimming the rest; selecting one change then frames only that change. Code lists the files it changed
  with +/- line counts; selecting one opens a read-only diff tab in the Code
  workspace.
- A turn's code is the checkout's difference between the turn's start and
  end, so a script or shell edit counts as much as an edit tool's. In a shared
  checkout, a file someone else saved during the turn is included; a turn in
  its own worktree says so.
- A commit an agent made during one of its turns belongs to that turn and is
  not listed again. Map changes in a turn's time belong to the turn, never
  also to a commit or to the uncommitted work around it.
- The same panel floats over the Map and takes the Code workspace's sidebar
  (the explorer returns when it closes). In Code, selecting a map change shows
  the Map with that change framed. The newest entry opens with the panel.
- On the Map, J and K move between entries.

### What a delta contains

- The delta is a NET architectural diff, never an event log. A file created
  and then deleted, or an edge wired and then unwired, does not appear at all.
  Repeated saves of one file are one entry.
- An unassigned file has no system boundary to cross.
- The first index establishes a baseline for Review Changes.
- Reopening reconciles the tree through the same reindex path as the watcher,
  so work done while Ambio was closed appears in Review Changes. System
  membership survives edits and recognized file moves.
- Returning focus to an open Ambio window or opening Review Changes refreshes
  the change history, so new work surfaces without reopening the project.

### Claims are the unit of review

- The reviewable unit is a CLAIM - the smallest statement that changes your
  understanding of the architecture - not a raw change. Call sites, imports,
  and individual files are EVIDENCE nested under the claim they support.
- One new dependency between two systems is one claim, however many call sites
  it has. The report needs topology at both boundaries to call a dependency
  new or gone. Otherwise it describes the observed link changes.
- An IMPORTS that merely accompanies a resolved CALLS between the same files is
  not separate evidence: one code change reads as one claim.
- Claims are titled by content, never by category: "Api now depends on
  Storage", not "New cross-boundary calls".
- Claims are ranked by consequence, not recency. A coupling that closes a
  dependency cycle outranks everything. Evidence count weights sub-linearly.
- Hub transitions and orphaned systems are asserted only from exact persisted
  before/after system-graph snapshots. A hub crosses from fewer than three
  neighbors to at least three; an orphaned system still exists but has lost
  its final incoming or outgoing architectural connection.
- Churn wholly inside one system is collapsed to one muted claim per system
  and hidden until the user asks for it.

### Narration (bidirectional)

- Structural facts alone are thin: topology says what moved, never why. Every
  agent turn Ambio runs is a work session Ambio opens and closes itself, with
  the person's request as its goal and the agent's final answer as its summary
  (`electron/turnSessions.ts`, DECISIONS 2026-11-18); agents never declare
  work. With one active session the row inherits it; with parallel sessions,
  file/system scope must select exactly one owner or the row remains
  unexplained.
- A claim shows the agent's own words as its rationale, preferring the closing
  summary and falling back to the request while work is in flight.
- Narration is always optional. An un-narrated agent change still appears and
  is marked UNEXPLAINED - silence about a real change is information, not a
  reason to hide it.
- A session Ambio left open when it quit is closed the next time it runs, so a
  crashed turn cannot block narration or evict another agent's live presence.
- Burst collapse never merges saves carrying different work-session IDs, and a
  net change spanning multiple sessions never quotes either as its sole cause.

### Project chrome (approved October 20, 2026)

- Routine index activity, daemon health and passive graph counts take no
  permanent screen space. The canvas and chat extend to the bottom edge.
- The toolbar reads left to right as the screen is laid out (Max, November
  10): where you are (project, branch, open sheet name), as wide as the sheet
  rail under it; the canvas tool switch Select | Lasso | Note; Review Changes,
  Investigations; then Search the project, Browser, Terminal and Message Agent
  grouped at the right edge. Browser, Terminal and Message Agent each toggle
  their own sidebar.
  A one-choice row is drawn as one joined control. Fit sits at the base of the Depth fader.
- Note arms placement on empty canvas. Click for the default size or drag
  from one corner to the other to draw the note at its initial size. The
  preview follows the pointer at the current zoom, including for notes
  smaller than the default. Placement returns to Select. Escape, Select or
  Lasso cancels it.
  Map ▸ Add Note places a default-size note in the middle of the view.
  Investigations opens the saved
  investigations popover under its button (also Tools ▸ Saved
  Investigations…). Recording lives in Tools; an active recording retains a
  visible Stop control.
- Map / Code switches the workspace from the toolbar, View menu or command
  palette. Code restores the project's open tabs or shows the system explorer
  with an empty editor. Each switch button has an icon. Search the project
  keeps the same size and position beside Terminal across both views.
  Both views search the full project. Symbols open their source,
  conversations open in the sidebar, and files, systems, sheets, notes and
  investigations bring their destination on the map into view. Switching views
  preserves editor drafts, undo, map position and sidebar state.
- The Floor and sheet names appear in the left rail only; the toolbar shows
  neither (Max, 2026-11-11).
- One drawer on the left holds what a person picks from: Drawings, Sessions
  and Infrastructure on Map; Systems, Files and Sessions in Code (Max,
  2026-12-22). Its dark title bar starts with one icon button for each, then
  the name of the open one, a `+` for Sessions and Infrastructure, and a
  chevron that collapses the drawer (Max, 2026-12-24). A button opens its
  list, and the lit button closes the drawer too. The buttons never move: with the
  drawer closed they are a small plate over the top left of the map, the start
  of the open files' row in Code, or the start of the leading panel's header
  while that panel covers the map. On a map too narrow for both, the minimap
  and depth controls sit below them. The drawer slides while the canvas widens
  with it, keeping the same map point centered. Its closed contents are inert
  and reduced motion skips the slide. Map and Code each remember which list is
  open; the View menu shares that state.
- The left side picks and starts, the right side is only the open
  conversation (Max, 2026-12-22). A conversation is started from the `+` over
  the Sessions list or with New Conversation (Ctrl+Shift+N) and opens empty in
  the agent panel, with a selected row at the top of the list until it is
  sent. The panel's header has the agent's logo, the title and Close; Rename,
  Pin and Delete are on the row's right-click and ⋯ menu.
- The saved project title is a switcher button immediately left of the branch
  control on Map and Code. It lists the other registered projects. Long titles
  truncate with the full name on hover. The button updates when the project or
  its name changes.
- Reads lasting over 1.5 seconds show progress and Stop in the interruption
  lane; quick reads stay quiet. Interrupted live updates show a useful recovery
  notice after 3 seconds. Completion and reconnection clear their notices.
- A notice is one line: a sign for its kind, what happened, why in quieter
  words, then its buttons on the same row (Max, December 26, 2026). Only on a
  narrow map do the buttons go under the words. One shows at a time, with a
  count of the rest, in this order: needs you, failed, for you, working, done.
  A failure without a button leaves after 12 seconds in front of the person;
  one that still holds stays until it no longer does. It never shows an
  internal name or a raw error. "Nothing to undo" is a plain note, not a
  success. A project's first map is one of these notices too.
- Notices belong to the window, not the map (Max, 2026-12-29: "having
  notifications fully based on the map is a horrible idea"). They centre on the
  map, or the code, clear of the panels beside it. With under 460px there
  (`NOTICE_ROOM`), or none, they centre on everything beside the drawer, on top
  of the panels and under their headers, at full width. Over a whole-window
  screen (setup, mapping, review) what failed or needs an answer still shows.
  The same width decides whether a pointer asks its agent's question or a
  notice does, and a conversation shows only its own agent's questions.
  A merged map and a map that is slow to arrive are notices too; nothing the
  person has to know is drawn only on the map.
- Workbench architecture drafts use that same lane, become unfinished after
  five minutes without an update, and remain recoverable from Agent →
  Architecture Draft after dismissal. Progress yields to decisions and failures.
- Code changes never raise Review Changes invitations. Review Changes is
  reachable from the toolbar, View and command palette, in Map and in Code.
- Review Changes is selected/expanded only while its panel is open. Repeating
  the command closes it, just like Escape or ×; new changes alone do not
  select the toolbar button.

### Investigation reader and feedback (Max, November 3, 2026)

- Investigations read as an animated step carousel. Recorded questions,
  experiments, observations, assessments and guidance remain separate cards;
  the finding and suggested fix each have a prominent card. An in-progress
  command becomes its completed experiment in the same live timeline position;
  saved playback retains recorded start/result moments as distinct cards.
  There is no repeated hypothesis board or separate composer.
- New live steps queue in order behind a 3.5–7.5 second reading interval,
  rather than silently replacing a paragraph or skipping a burst of results.
  Only explicit Pause or step browsing disables following. Hover, focus,
  selection, opening evidence and ordinary content clicks never disable it or
  restart its timer. Resume advances to the next queued step immediately and
  follows subsequent arrivals with the reading interval; Latest skips directly
  to the newest. The step index temporarily holds the view while open without
  changing the live following setting. Previous/Next, pagination dots with an
  elongated active indicator, the complete index and Left/Right/Home/End
  navigate the sequence. Opening a case midway starts at
  its latest step rather than replaying its entire backlog.
- The card fills the available canvas height above the floating bins,
  measured rather than using a fixed height cap. A compact header
  combines title, status, elapsed time, step index and a newer-step shortcut.
  One bottom bar combines previous/next, an explicit following toggle and the
  chat/replay action. Header and controls stay reachable; the current card or
  index is the only scrolling body. Full descriptions render as readable
  paragraphs without a preview cutoff. Incoming events preserve an explicitly
  selected earlier card and its scroll position. Step headings have strong
  visual weight, and each code destination has one filename with optional
  distinct symbol context; redundant module-name/filename pairs are suppressed.
- Run details preserve all findings, samples and available output. No watched
  functions and no fix-verification run are stated separately from successful
  command execution and the agent's conclusion.
- Reply in chat explicitly targets the live case in the existing composer,
  including while a turn is working. Feedback has queued/delivered state and
  uses the shared investigation queue for both managed and client agents.
  Stop remains available for the managed turn. Failed sends retain the draft;
  closed/replaced cases disable sending until the user chooses another context.
  Case-bound server requests and feedback events cannot target a replacement.
- Below 340px of available canvas width, a chip replaces the default card.
  Explicit expansion borrows bounded viewport space; replying minimizes it
  again to keep chat usable. Ordinary card width is at most 420px.
- Saved replay builds its complete reader deck before playback. Opening selects
  the first meaningful recorded step; all later cards remain available through
  arrows, dots and the full index. Raw event count and card count can differ:
  runtime/delivery bookkeeping does not add story cards, while a finding/fix can
  produce two cards at one event. Runtime-only captures remain browsable as
  recorded activity with expandable details. Empty captures stay empty.
- Saved replay has no separate timeline or transport bar (Max, 2026-12-03):
  the case card is the whole player. Carousel navigation rebuilds the
  map/runtime prefix for the chosen card; the store owns event position, reader
  position and play/pause. The footer holds the chevron arrows and pagination
  dots plus one Play/Pause button where live cases have Following/Resume; Play
  at the last card starts again from the first. The header shows Replay, the
  recorded branch@commit and an Exit replay ×. Each finding and fix gets its
  own reading time even at one timestamp.
  Manual navigation pauses playback. Historical cards carry event-time case
  snapshots, so earlier hypotheses cannot display later assessments. Different
  live/saved case IDs remain compatible; live case markers cannot replace a
  replay. Feedback stays read-only and running commands are labeled recorded.
- Reduced-motion mode disables arrival, pulse, chevron and swipe animations;
  outgoing animation layers cannot intercept pointer or keyboard access to
  the step index.

### First-run payoff

- Opening a new codebase from inside Ambio (home, Open Folder, Open Recent)
  goes through scope, agent mapping and review. Launched from outside Ambio (a
  file manager or the command line) it goes directly to Code with Files
  selected, and the local index starts in the background. On the unmapped Floor, source without an
  authored system or hand-placed layout waits in Unsorted, including files
  under inferred repository frames. Map Project starts the existing source
  scope, agent mapping and review flow for that workspace. Returning from
  setup or review preserves open editor tabs, unsaved text and the Floor.
- The initial review shows the real repository materializing as the baseline;
  it never substitutes sample data or calls the baseline a change.
- Mapping Review shows how many indexed source files the proposal covers.
  Source omitted from the proposal is visible in Review's Unsorted bin.
- The Getting Started tour runs in the tutorial project, Harbor, never in the
  person's own project. The very first launch (the tour never offered, and no
  project resumed) goes from the startup splash straight into Harbor: the
  splash stays up while Harbor is set up and says so, covers the workbench
  until Harbor's map has drawn, then fades to Harbor with a welcome modal:
  Take the tour, or Skip, which goes to the launcher. The launcher never
  shows in between. It is never a lane notice, which was too easy to miss. Help →
  Getting Started opens Harbor and the tour from anywhere, where it was left
  or from the start once finished; Start Tutorial Over reinstalls Harbor.
  Harbor stays out of recent project lists and the project switcher.
  Finishing or closing the tour leaves Harbor for the launcher, and opening
  another project ends it. (Max, 2026-11-16.)
- The tour has four chapters: The map, Plans and agents, Checking the work,
  Your workspace. The card names the chapter, shows progress as one bar per
  stop grouped by chapter, and its contents list is grouped the same way. The
  last stop recaps the exercises the person did, and its button opens their
  own code.
- Each stop spotlights the part of Ambio it teaches. Overlapping spotlights
  share a single lit area. Pointer and keyboard input follow the lesson’s
  actions, so a lit canvas can support pointer and keyboard panning and zooming while its bins,
  infrastructure and sessions buttons stay held. Native menu shortcuts
  follow the same lesson allowlist.
- From map to source opens Harbor’s pricing.ts in Code. Finding things keeps
  the instructions beside centered project search, enables the placeOrder symbol
  in orderService.ts as soon as it appears, and tells the person what they are viewing once Code
  opens. Both lessons keep the tour card visible and spotlight Map for the
  return to the Floor. Other lessons may step aside for a surface they ask
  the person to open, such as investigation replay. A failed Terminal load
  leaves Code and Exit tour available. The Code and terminal lesson keeps
  the guide available while the terminal is open, then closes the terminal
  and settles the layout before the next lesson appears. The practice shell
  ends when its sidebar closes.
- The file move, practice message and Refunds approval hold Next until the
  exercise completes. The native file drag and drop can reassign receipts.ts
  to Notifications. An invalid drop restores its original placement and asks
  the person to try again. The practice message uses the Agent Inbox and
  shows the native cursor thinking, reading, and simulating an edit before
  the scripted reply. The practice agent also pins a question to Orders and
  keeps working: the person can answer on the map or leave it, the reply says
  which, and Next never waits for an answer. Back and Exit
  tour remain available, including during transitions and opened surfaces.
  Skip leaves for the launcher during Harbor setup or the welcome. An agent’s
  first-use guide waits until the tour closes.
- A stop opens what it is about from Harbor's own content and puts the app
  back when the person moves on. These changes run strictly in turn: one
  stop's panels and sheets are put away before the next stop opens anything,
  however fast the person pages. A stop about a drawer's list (Drawings,
  Sessions, Infrastructure) opens that list whatever the person last left
  open, and gives their choice back unless they picked another meanwhile. A
  stop that frames the map waits until the side panels are still and an opened
  sheet is drawn, then fits it in the room the card and any lit panel leave.
  The practice conversation runs locally.
  The saved build opens on the live Floor beside its Turn details, which shows
  the sent sheet and comparison. It opens without attaching a draft. When Harbor no
  longer has what a stop shows, the card points to Start Tutorial Over.
- Moving between the Floor and the source lesson keeps the camera and canvas
  spotlight in place. The source lesson adds a ring when pricing.ts is visible.
  For a new surface, the existing spotlight and card stay in place while the
  app readies the example and holds input. Then the card and spotlight update
  together. Branches and Investigations keep the same card position when
  the popover fits beside it. Back closes the popover without moving the map.
  Exit remains available throughout.
- The card sits beside its target; for the map, in the first corner at the
  window's left edge that covers nothing else the stop lights (the proposal
  stop lights the sheet and To review together). It is dark graphite with a
  teal outline. The Source Control example uses Harbor’s local Git repository
  when Git is installed. With no target, the whole app dims. The native
  window controls dim with it.
- The launcher Command Deck derives recent-project signals from each durable
  project database: unreviewed claims, unexplained work, drift, active agents,
  open plans, and pending proposals.

### Review surface

- Review is triage, not playback: the whole ranked list is visible at once and
  any claim can be jumped to directly. There is no "item N of M" transport.
- The panel uses the workbench's chrome and a compact list of observed claims.
  Internal claims are visible when they are the only changes. Agent reports
  expand beside related claims, with other activity available separately.
- Review marks and ghosting are a projection over the living nodes, exactly
  like live FX. Reviewing never mutates canvas state, and a live edit still
  animates on top of a mark.
- Mark colors are the living choreography's vocabulary: green created, teal
  edited, red deleted. Review marks color the file perimeter.
- Selecting a claim ghosts everything unrelated using the existing dim
  treatment. The subject, everything inside it, and every container around it
  stay lit - never a lit node inside a ghosted parent.
- A boundary claim frames both SYSTEMS, because the boundary is the claim.
  A file claim frames the file within its parent. A claim with nothing on
  canvas leaves the camera where it is.
- Framing is bounded at both ends: a zoom floor so a small subject never lands
  illegibly, and a ceiling so a two-system claim never fills the viewport with
  one box.
- Refreshing an open history keeps the selected entry and its framed change;
  an entry's claims follow its refreshed map changes.

## Agent visibility

### Two streams, one animation

- Two live streams reach the canvas: the SEMANTIC stream (`graph:patch`,
  `call:trace`, `data:flow`, `runtime:*`, `planned:*`) describing consequence,
  and the ACTION stream (`agent:action`) describing agent activity including
  reads. They overlap almost entirely.
- **One consequence, one animation.** The semantic stream owns animation: it
  fires whether the change came from an agent, from you, or from git, and it
  carries the geometry. The action stream owns attribution and the log.
- The action stream's only original visual is the read/attention signal,
  because a read produces no consequence and therefore no semantic broadcast.
  Nothing else can show it.
- Adding an action kind requires answering one question: does a broadcast
  already exist for its consequence? If yes it must not animate from the
  action stream. `agentActionVisual.ts` encodes this per kind and names the
  owning stream, so the rule is executable rather than remembered.
- Ambio chat and agents Ambio runs share native file attention. Who and what
  ride the agent's cursor (below); the node shows where, in the agent's own
  colour: a scan sweeps down a file being read (and keeps sweeping while the
  read runs), a dashed edge marks a file being changed, and the edge lingers
  and fades once the agent moves on. A container standing in for something
  hidden inside it keeps only the edge. Failure clears the running mark. New
  reads refresh one mark per visible target. Expiry never clears a newer signal.
- Reasoning and tool details show their inputs, outputs and changes without
  Show on map buttons. Untargeted command status belongs in the conversation.
  Reopening a conversation does not replay its effects.
- Observed edits and additions use the indexer's animation and label,
  including changes made by tools outside Ambio. A change label opens the
  agent step when Ambio has a match. External native reads are outside this
  channel.

### Agents on the map (Max, November 24, 2026; one pointer, December 28, 2026)

- Every conversation at work has one pointer on the Floor, like a collaborator
  in a shared document: an arrow in the agent's colour and a label with the
  agent's logo and what it is doing ("Editing queue.ts", "Reading 3 files in 2
  systems", "Running tests", "Thinking"). One conversation, one pointer, for
  its file steps, its commands and its map calls alike.
- It is there from the moment the turn starts until it ends, however long the
  agent is quiet. The end says "Done", "Stopped" or what went wrong where the
  pointer stands, and it leaves within a few seconds. One whose conversation
  has no turn running leaves too, whatever put it there. An agent outside
  Ambio, whose end cannot be seen, leaves after 45 s of quiet.
- It is always at one place: the file it works on, or, for several, the
  system that holds them all. Never lines or dots to each. Work that is not a
  place (tests, Git, thinking) leaves it where it was and changes only its
  words. A command's files are read from the command itself, scripts and
  patterns included, so an agent that works through the shell is shown where
  it works.
- Before it has been anywhere it waits at the edge of the map, level with its
  conversation's row. A later turn starts where the last one left off.
- Inside a closed system it points at where the file really is, clear of the
  system's name, and the label says the file. Nothing folds out over the map.
  When the card's own name can be read under the pointer, the label does not
  repeat it.
- A file being made takes it to the system holding that folder, and onto the
  file once it is indexed. A changed file says its lines ("+24 −6") once Git
  has counted them. A change appears on the map when its pointer gets there.
- It flies straight, quick off the mark and soft to land, and rests at each
  stop long enough to read. Nothing trails or pulses.
- Pointing at a label shows its conversation's title, the files and what it did
  just before, with Open conversation and Stop. Clicking it opens the step in
  the conversation. After ten seconds at one thing the label says how long.
  Thinking is timed as its conversation times it, from the last thing the
  agent finished or said, and both show the same number.
- An agent that needs an answer asks from its pointer (Max, December 26, 2026):
  "Needs you" with the question, the command if there is one, and the buttons.
  A question of several parts opens the conversation. The same question is a
  notice only while that pointer is not in front of the person: another map,
  Code, or a project surface. Never both, and neither while its conversation
  is open.
- A label takes the side of its pointer that is inside the map and clear of
  other labels, the app's own controls and closed systems' names, and keeps
  it while no other is better. Two pointers in one place stand side by side.
- Off screen, it is a label at the edge toward its place, with an arrow; a click
  goes there. Nothing an agent does moves the camera, and there is no follow
  mode.
- Pointers and labels are one size at every zoom and never move a node. They
  are drawn on whole screen pixels (`pixelSnap.ts`), so their words stay sharp.
- A question an agent pins (Max, December 23, 2026) is an amber tag on its
  system's top edge, one size at every zoom. It rises from behind the edge
  once the pointer arrives. Without room it hangs from the bottom edge, else it
  is a "?" on the corner; it shrinks at once and grows back only when the map
  is still. It never moves the map. It opens into a card, one at a time, and
  an answered one folds to a slip with the answer, checked once received, then
  leaves. Labels keep clear of it. A sheet's question hangs under the sheet's
  banner. It shows only on the branch its agent works on.
- A pointer is drawn on its own branch's map only (Max, November 24, 2026): an
  agent working in another checkout shows on this map as that branch's tab on
  the systems it touches.
- Setup mapping is not a conversation: its turn, run or Ambio chat
  conversation never appears in the agent panel's conversations or the Sessions
  list, and its steps and Ambio calls draw no pointer on the Floor.
- The Sessions list, in the left drawer on Map and in Code, has a row for every
  conversation in the project; setup mapping never. A row is the client's
  official logo, the title and at most one mark: a dot of the agent's colour
  breathes while it works, a green tick means a reply not read yet, and a red
  count means requests waiting for the person. An unread or asking title is
  bold. Its tooltip says what it is doing or waits for, and its branch when
  that is not the Floor's. A quiet one shows nothing more.
- Pinned rows come first, in the order pinned, then the latest to say
  something. A conversation started by another nests under it, to any depth,
  each level in that same order, and its parent folds. A team's list shows ten
  tasks and adds ten at a time, always with those that need the person and the
  open one (`delegationPage`, the phone too); a folded parent shows the most
  urgent state among the rows it hides. Neither the rows nor their order depend
  on which messages have been read: opening a conversation or loading its
  earlier messages changes nothing in the list.
- A click opens the conversation and, for another branch, shows that branch's
  map. Hovering a row makes its agent's pointer stand out on the map. A
  conversation that is working or asking cannot be deleted.
- While the Sessions list is not showing, its button carries one small dot:
  gold when a session is waiting for you or has a question, green when one has
  a new reply. The button's tooltip says how many. It is the only unread mark.
- Agents work on in the projects that are not open. When a session there
  needs the person or its turn ends, the open project shows a notice naming the
  conversation and its project; Open goes there. A request's notice stays until
  it is answered or set aside with Later, and survives switching projects. The
  project button carries a dot meanwhile, gold for a request and green for a
  finished turn, and the switcher counts both for each project; opening a
  project clears its finished ones. With Ambio in the background a system
  notification says the same, for the open project's requests too. A session
  another agent started, and a team's task, tell only when they need the person.
- Reduced motion: the pointer jumps, and the working dots do not animate.

### The log

- Every MCP tool call is recorded from one wrapper around the dispatch, so a
  tool added later is captured without being instrumented individually.
- Reads are first-class in the log and absent from the structural journal.
  Watching an agent trace a path is the point of a living canvas even though
  tracing changes nothing.
- Actions are attributed to the declared work session when one is open, so the
  log groups into tasks rather than reading as a flat firehose.
- Recording is best-effort. Failing to log never fails the agent's work.

## Semantic system invariant

- Indexing records files, symbols and dependencies. It creates no semantic
  systems and assigns no files to systems.
- An agent or person sets system membership through recorded map edits.
  Repository frames record Git boundaries without assigning files. Empty automatic top-level frames stay hidden.

## Required regression matrix

The automated harness must cover these cases before structural extraction:

| Area | Required cases |
|---|---|
| Camera | wheel zoom on pane, compact file, revealed file, symbol row; pointer anchor remains fixed |
| Zoom range | `0.02`, `0.5`, `1`, detail threshold, `10`, `66+`, `100` |
| Selection | click, partial box selection, multi-selection, deselection, read-only |
| Resize | all eight handles; root and nested nodes; ordinary and `100x`; min clamp; cancellation |
| Drag | root, nested file, container, sheet member, drop preview, drop commit |
| Files | compact, detailed, selected, dimmed, runtime, perturbed, long symbol list |
| Systems | collapsed identity, revealed grid, selected, dimmed, drop target |
| Infra | confirmed, proposed, missing registry entry, selected/resized |
| Planned | planned, partial, realized, editable metadata, planned edge |
| Persistence | Floor drag/resize save, sheet drag/resize save, failed save rollback behavior |
| Chrome | 1px outline, 8px handles, 18px hit targets, no ghost shell, no duplicate borders |

## Initial extraction boundaries

The first architecture pass may extract these responsibilities without
changing their behavior:

1. Pure Floor scene projection.
2. Pure sheet-overlay scene projection.
3. Viewport and semantic-zoom controller.
4. Selection controller.
5. Drag/drop controller.
6. Resize persistence controller.
7. Layout persistence and optimistic update boundary.

`AmbioCanvas` remains the integration shell until each extracted module has
characterization coverage. Node components, `frameGeometry`, `packing`, and
the resize SVG remain protected until the harness covers their contracts.


## Sticky notes

- Floor notes belong to the project; sheet notes belong to their sheet. Opening
  a sheet keeps Floor note text read-only. Review/bin canvases do not author notes.
- Notes are native leaf nodes. Dragging into/out of a system uses the existing
  target detection, collision, packing, compression and canonical layout writes.
  The Note stencil uses the same creation/drop path. Parent movement, scaling
  and resizing carry notes exactly like other children; selection/grouping is
  the normal canvas selection model. Notes never become semantic code entities
  or pending code proposals.
- Note geometry lives in the existing Floor/sheet layout tables. Parent-relative
  coordinates and inherited world/content scales use the same preparation,
  projection, worker and resize logic as other nodes. A sheet transforms its own
  geometry, including Floor context children, without changing the Floor.
- Sticky notes render Markdown, including fenced code blocks and inline or
  display LaTeX math, on the canvas and in the editor preview.
  Double-clicking a note (or pressing Enter while it is focused) opens its tab
  in the same Code workspace as source files. The workspace keeps
  its size and position when switching between tabs. Opening the same note
  returns to its existing tab. Note and source tabs retain their state when
  switching tabs or hiding the editor.
- Edit Markdown shows the source alongside a live preview. Typing persists
  serialized updates and blur flushes pending text. Preview or Ctrl/Cmd+Enter
  returns to the reading view. Map explicitly leaves Code. Empty text is valid.
  Delete/Backspace removes a selected note on the canvas and edits text normally
  inside the Markdown field. A deleted note disappears while the next layout
  is still being prepared, except when a local draft is kept for recovery.
- Overflowing text consumes scrolling. A note's paper and text fit its frame
  as it shrinks and follow the canvas zoom. The standard eight resize handles
  retain normal canvas behavior and screen size.
- Human/agent text updates and deletion require a note revision. Conflicts keep
  local text until an explicit choice; failed writes remain visible and preserve
  drafts. Remote deletion retains draft recovery. Surface changes retain active
  text sessions and flush pending updates; project changes flush and clear them.
- Expanded sheets list notes independently of code review. Agent reads expose
  the Markdown source and current canonical geometry in `layout`. Agent owner
  changes use `parentNodeId`.
