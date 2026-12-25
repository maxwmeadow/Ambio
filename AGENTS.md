# Instructions for coding agents

You are working on Ambio: the bidirectional architecture
layer between a developer and their coding agents. Read
[docs/PRODUCT.md](docs/PRODUCT.md) once to understand what it is for.

## Developing Ambio itself

Do not use Ambio tools/MCP while developing this repository. Max keeps that
connection installed for manual testing with the agent. Use ordinary repository
tools and the user's implementation instructions; the Ambio rule below does not
apply to development of Ambio itself. (Max, 2026-11-02.)

## Where the work is

**[WORK.md](WORK.md) is the work list for every session.** Several agent
sessions run in parallel on this repo, each on its own branch.

- If you were given a task, check whether it is in WORK.md and follow that
  item's context and "Done when".
- If you were asked to "pick something up", follow *How to use this file* at
  the top of WORK.md: take the highest open item in *Now* that is not claimed,
  not ❓ (needs a decision) and not 👤 (needs Max), and claim it in your first
  commit.
- Anything you notice but are not doing now - a bug, a missing test, a stale
  doc, an idea - add to the *Inbox* at the bottom of WORK.md in one or two
  lines. Do not stop to fix unrelated things.
- When you finish, remove the item, add a line to the *Done log*, add a
  CHANGELOG line if users would notice, and update docs/ARCHITECTURE.md if you
  changed how something works.
- Never reverse a decision recorded in [docs/DECISIONS.md](docs/DECISIONS.md)
  on your own; raise it in WORK.md as a ❓ item instead.

## Repository map

- `archd-go/` - the Go daemon: indexing, journal, Review Changes,
  sheets, work orders, infra detection, runtime. Per-project SQLite.
- `electron/` - the Electron main process and preload.
- `src/renderer/` - React + React Flow UI; the canvas is `src/renderer/canvas/`.
- `src/shared/` - code shared by main and renderer (command model, settings).
- `mcp/` - the MCP server agents talk to.
- `mobile/` - the Expo app for remote sessions (its own npm project; see
  `mobile/AGENTS.md`).
- `adapters/` - run recorders for investigations (Node, Python, Ruby, PHP, the
  JVM agent and the C# rewriter; Go and Rust live in `archd-go/internal/runtime`).
- `docs/` - product, decisions, architecture, contracts; `docs/history/` is
  superseded plans.

## Checks before you commit

Run what covers your change, and read the results before committing:

```bash
npm run typecheck                # types (incremental)
npm run test:renderer            # renderer, shared, Electron, MCP unit tests
cd archd-go && go vet ./... && go test -count=1 ./...   # daemon
npm run test:mcp                 # MCP end to end (builds archd)
npm run test:chat                # Ambio chat's bundled harness, when chat changes
npm run build                    # the app bundles
```

Other agent sessions and the person at the computer share its CPU and memory:

- While iterating, run the tests for what you touched: one Go package
  (`go test -count=1 ./internal/indexer`), one unit test file (`node --test <file>`),
  one app spec (`npx playwright test sheet-work`). Run each full suite that
  covers the change once, at the end.
- Keep `-count=1` on `go test`. Without it Go looks up every path the tests
  touched to cache the result, minutes of one core for `internal/api` on
  Windows after the tests have finished.
- Run one full suite at a time. Several at once slow each other down and fail
  tests that wait on a clock, which then have to be run again.

App tests (`npx playwright test`) open real windows. On Windows they run on a
hidden desktop of their own (`scripts/hiddenDesktop.ts`), so they cannot take
the screen from whoever is using the computer. Never work around that, and do
not set `AMBIO_E2E_VISIBLE=1` unless Max asks to watch. Elsewhere, ask first
when someone is at the computer.

## Rules that bite

- Canvas behaviour is specified in
  [docs/CANVAS_BEHAVIOR_CONTRACT.md](docs/CANVAS_BEHAVIOR_CONTRACT.md). Read it
  before changing the canvas; update it when behaviour changes on purpose.
- Every artifact must stay writable by both the human and the agent
  (docs/PRODUCT.md §1). Don't add a one-way feature without a WORK item for the
  other direction.
- Bump `db.SchemaVersion` (`archd-go/internal/db/db.go`) whenever a migration
  changes the schema, and add an upgrade fixture for the version you leave
  behind (`archd-go/internal/db/testdata/schemagen`).
- New archd calls from the renderer go through `archdApi()` / `archdWs()`
  (`src/renderer/archdEndpoint.ts`); never hard-code ports.
- All commands, menus and shortcuts come from `src/shared/appMenu.ts`.
- The MCP tool surface has a size budget ([docs/MCP_SURFACE.md](docs/MCP_SURFACE.md));
  prefer a new `op` or `scope` over a new tool.
- Tests use host paths (`path.resolve`, `path.delimiter`); CI runs on Linux,
  macOS and Windows.
- Never use the middle dot (U+00B7) as a separator in Ambio-authored UI text,
  tooltips, accessibility labels or reports. Use spacing, separate fields or
  natural punctuation. Keep compatibility with stored data and preserve
  user-authored text.
- Use the shared `Chevron` for expand and collapse controls and
  `DisclosureSummary` for native disclosures.
- Match the surrounding code's naming, comments and idiom.
- Never leave uncommitted work on main. Either work directly in main and
  commit your work, or create a branch or worktree.

<!-- ambio:draw-first:v1 sha256=c873a8b759235ebf034d17ef178cd22e8defd419dcc6741fd2b0a8eb97f6c0ea -->
This project uses Ambio. When Ambio's MCP tools are available, follow the Ambio server's instructions.
<!-- /ambio:draw-first -->
