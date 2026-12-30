# Ambio MCP tool surface

Status: consolidated 2026-07-30. 59 advertised tools → 15 core (+1 debug).

## Why this is a budget, not a detail

A tool costs an agent twice: context for its description and schema, and one
more choice for the model. Ambio's 59 tools once cost roughly **9,600 tokens**,
sent with every request, and asked a model to choose between `get_neighbors`,
`get_family`, `get_node` and `get_systems_with_files`: four spellings of one
question. Everything Ambio offers now is about **4,200 tokens**, or 4,600 for a
team's lead.

## What each client pays

Some clients now defer tools: a session starts with their names, and a tool's
schema is loaded when the agent opens it. Measured on 2026-12-23 with one real
message each, as Ambio runs them, before `screen` was added:

| Client | Tools | Ambio adds at the start |
|---|---|---|
| Claude Code 2.1.322 | Deferred | about 750 tokens, 631 of them the guide |
| Codex 0.171.0 | Deferred | about 55 |
| Antigravity 1.6.2 | Deferred | not isolated; a 7,000 token server added about 100 |
| Copilot | All loaded | about 2,450 |
| Ambio chat | All loaded | every schema |

Grok Build, Muse Code, Cursor and Devin have not been measured. In a client that
defers, opening a tool costs its own schema, 350 to 800 tokens.

So there are two budgets (DECISIONS 2026-12-23), both checked by
`mcp/toolSurface.test.mjs`:

- **At the start, where tools are deferred: under 1,000 tokens.** The guide and
  the tools' names. Now about 920.
- **Everything loaded: under 6,000 tokens.** Every tool a session can be
  offered, with `team`, `sessions` and `screen`. Now about 4,600.

At the start Codex shows only the guide's first sentence, cut near 247
characters, and the rest once the agent opens Ambio's tools. So what an agent
must know unprompted goes in that sentence (`AGENT_SUMMARY`, or
`AGENT_IN_APP_SUMMARY` for one Ambio runs). A new tool needs a live check with a
plain request that does not name it: `screen` went unused until the guide
mentioned it.

`node mcp/e2e/toolCost.manual.mjs` measures the installed clients again. Run it
after adding a tool; it sends each one three short messages.

## Tools only some sessions see

`team` (docs/AGENT_TEAMS_PLAN.md) is listed only by a team lead's server, so no
other session pays for it, and never during mapping.

`sessions` (list, search, read, start, send, stop) is listed for every
conversation Ambio runs, except mapping, and not for an agent the person runs
elsewhere. It is one tool because every op is about the person's sessions.

`screen` (look, open, ask, terminal) is listed with it: what the person has open,
showing them something, and pinning a question there that does not stop the agent.

## The merge rule

> **Merge when the question is identical and only the selector varies.
> Split when the question genuinely differs.**

Twelve graph reads became one `get_architecture` with a `scope`, because every
one of them asks "describe this part of the graph". `search_symbols` and
`trace_calls` stayed separate, because they are different questions with
different mental models and each schema stays small.

This is deliberate. A single polymorphic `query_anything` tool trades a token
saving for a worse one: a giant discriminated union costs more schema than the
tools it replaced, and models select from it badly.

## Legacy routing

`mcp/toolRouting.ts` rewrites a consolidated call into the handler that
implements it. Older calls like `create_system` still reach their handlers
directly. The tool listing advertises the consolidated surface.

That includes every architecture-curation tool. The indexer gets you most of
the way and cannot know the architecture in the human's head; an agent fixing
boundaries after a build, or during first-run review, is the bidirectional
thesis, not a risk to be gated. `edit_systems` carries the longest description
in the surface for exactly that reason.

## Core profile - 6 tools

| Tool | Absorbs |
|---|---|
| `get_architecture` | outline, find, system, cross_dependencies, infra, infra_catalog, changes, branches |
| `edit_systems` | create, update, delete, assign, merge, bulk, settle |
| `edit_infra` | create, update, delete, connect, contents, require, decide, record |
| `edit_sheet` | list, get, create, draw, approve, add, move, rename, remove, connect, note, compare, bind, apply_nesting, resolve |
| `investigation` | run, conclude, note - see INVESTIGATIONS.md |
| `browser` | open, read, click, type, select, hover, scroll, key, wait, upload, dialog, evaluate, emulate, screenshot, console, network, tabs |

Agents read and search code with their own tools, so Ambio offers no code
reading tools: `search_symbols`, `get_symbols`, `trace_calls` and
`get_data_flow` were removed on 2026-11-19 (DECISIONS). Their handlers remain
for older clients. Everything about a plan is `edit_sheet`: `draw` replaced
`plan_element`, `get` returns the approved build plan that `get_build_plan`
gave, and one `note` op replaced annotate, notes, edit_note and delete_note.
`approve` records a yes the person gave in the conversation, with their words
(`said`), for everything that waits or for the named `members`.
`resolve` finishes a sheet once everything on it is built, and otherwise says
what is left; `bind` and `apply_nesting` answer with what is left too. None of
the three needs the revision or token, though they still accept them.
`remove` also takes back something the agent drew that is not approved, and
drawing it again changes it instead of adding a second copy. Restoring
removals, reopening and Markdown export and import are left to the person in
Ambio.

Also on 2026-11-19, each remaining tool advertises only what an agent at work
uses, and reads came back small. The map is read by path ("Platform API >
Billing", `mcp/mapOutline.ts`): `outline` (the default) shows as many levels as
fit about 1,500 tokens and says what is folded, `path` opens a system or host;
`find` looks systems and files up by a word, or says which system owns each of
`files`; `system` gives one system's description, files, what it uses and what
uses it. On Ambio's own repository (328 clustered systems, 1,109 files) the old
overview was about 21,500 tokens and the outline is about 1,430
(`mcp/e2e/measure.manual.mjs`). `cross_dependencies` gives totals between
top-level systems, or with `path` one system's uses and users with its heaviest
file links (about 2,800 tokens for 100 file rows before, 550 for every crossing
now). `infra` is one line per node by role, with how much is recorded; `path`
opens one node's full profile, and `edit_infra` takes a node's name as `id`.
`unclassified` lists the source files in the live Floor's Unsorted bin.
The outline reports the same count, including before the first system exists.
Indexing gathers source evidence and leaves new files unassigned. Re-read this
scope after assigning files to verify what still waits in the bin.
overview, systems, system_files, node, neighbors, files, family,
dependency_graph, and infra_for_files still route. `edit_sheet` `get` returns
only what the sheet changes, each with its approval, and names what it shows
for context (`mcp/sheetView.ts`). A Floor copy with 50 systems and one drawn
change went from about 15,900 tokens to 190. `compare` returns the revision, token and each
difference with the `nodeId` that `bind` and `apply_nesting` take, parents
named (about 3,600 tokens to 155); `bind` takes the live file or system by path.
A sheet sent with a request reaches the prompt as its frozen build plan, notes
and context names (`sentSheetText` in `electron/directTurn.ts`; about 11,500
tokens to 140). `edit_systems` and the sheet ops take system paths and planned
item names, and results are sent once, as compact JSON or text. `edit_systems`
shows only map edits; a mapping session gets its own `edit_systems` with the
drafting ops, and those ops still route for the ambio-map skill.
`investigation` shows run, conclude and note: run opens the case and states a
hypothesis, conclude records the verdict and root cause and saves the case.
`debug_runtime` and its debug profile were deleted.

`browser` (2026-12-15) is a new question, not a selector: it drives the
workbench's Browser panel, which the person watches, through a loopback
endpoint the app advertises in `~/.ambio/browser-endpoint.json`
(`mcp/browserTool.ts`, `electron/browserAgent.ts`). It needs no project and
records nothing on the map. Each agent gets its own tab, in a profile of its
own unless the person chose otherwise; `tab` reaches one of the person's after
they allow it. Every action returns the page again as text with numbered
controls, about 6,000 characters at a time, so an agent rarely needs a second
call; console errors, failed requests and dialogs the page showed are noted in
that text, so an agent learns of them without asking. `open` also takes an
`.html` file by full path, shown from its own folder (`electron/browserPages.ts`). `evaluate`, `network` and
`emulate` go through the DevTools protocol (`electron/browserDevtools.ts`). `screenshot` saves a PNG under `~/.ambio/browser-screenshots` and returns
its path with the picture, so an agent shows it with `![caption](path)` like
any image. Mapping sessions do not see it.

Agents do not declare their work. `start_work` and `update_work` were removed
on 2026-11-18 (DECISIONS): Ambio opens a work session for every turn it runs,
with the request as its goal and the agent's final answer as its summary
(`electron/turnSessions.ts`). A mapping session saves its notes
with `edit_systems` op `note`.

`get_architecture` reads the map of the branch the agent works on. `branch`
reads another open branch's map instead, for `outline`, `find`, `system`,
`cross_dependencies` and `unclassified`, so an agent can compare the maps of the
agents it started. It is read-only (`edit_systems` has no such option), says
whose map answered, and fails rather than answer from a different map. Links are
read from the code on the Floor, which the answer says.

With `get_architecture(scope: "branches")`, use `repository` for a nested
repository's branch review. The optional `id` selects a branch currently
checked out there or in one of its linked worktrees.

Large architecture maps use `edit_systems` with `begin_session`, repeated
`add_chunk` calls, and `commit_session`. The session and its chunk IDs are
stored in SQLite, so `session_status` can resume after an MCP restart. The
draft stays separate from the live map and becomes a normal reviewable
proposal only at commit. `abort_session` discards an unfinished draft; the
single-call `propose` operation remains available for small maps.

During managed onboarding mapping, `session_status` reports coverage from
saved chunks. Its `sourceCoverage` includes indexed, placed and missing source
counts and up to 50 missing paths. Pass `missingOffset: 0` for a compact
coverage check, then pass `nextOffset` as `missingOffset` to read more before
adding follow-up chunks. Start from the first page to recheck.
Submitting an incomplete map records partial coverage and closes the attempt.

## Not tools

There is no inbox tool (DECISIONS 2026-11-16): an agent Ambio runs is given its
request in its prompt and Ambio records its answer, and an agent in another app
is asked in that app. How a turn is held and answered, workspace binding and
local authentication are documented in [INBOX_PROTOCOL.md](INBOX_PROTOCOL.md).
Structural sheet implementation and archival are documented in [SHEET_WORKFLOW.md](SHEET_WORKFLOW.md).

Ambio tools (`mcp/ambio-tools.ts`) is a separate server entry that passes
through the MCP servers a person added in Settings. Its tools are theirs, not
Ambio's, so they don't count against this budget. Above 100 tools it collapses
to `list_tools` and `call_tool` (ARCHITECTURE.md, Ambio tools).

## Adding a tool

Ask first whether it is a new *question* or a new *selector* on an existing
one. A selector is a scope or an op on a tool that already exists. Only a
genuinely new question earns a new name.

The guard tests enforce: core surface ≤ 15, both budgets above (raise one only
for a new capability, never for wording), no merged-away name re-advertised,
routing for supported operations, and no tool description over 460 characters.

## Migration

Legacy names remain callable but unlisted for one release. Before removing
them, instrument which adapters are actually being hit - `agent_actions` in
archd already records every call by tool name, so the data is there.

Use Markdown in the `body` for `annotate` and `edit_note`. Use backticks for inline
code and fenced blocks with a language label for snippets. `notes` returns the
Markdown source and each note's
canonical `layout` (parent, position, dimensions and scale); `edit_note` accepts
`parentNodeId` for a system owner, or an empty string for the root. Text and
spatial updates validate/commit together, with scope and revision checks.
