# Cloud map sync

## Available now on this branch

The first step is a free, manual transfer of the map on the Floor. It works
without an account. It does not upload anything or read a map on project open.
The existing `.ambiomap` backup is unchanged.

Use Node 24 or later and run Ambio with the daemon built from this branch.
From the root of the checkout open in Ambio, run the script from your Ambio
source tree. In these examples `/path/to/Ambio` is that source tree. Create
the destination directory first if needed.

```sh
node /path/to/Ambio/scripts/portable-map.mjs export .ambio/map.json
```

**Review the file before sharing.** It is plaintext. It includes assigned
relative paths, system IDs, names, nesting, descriptions, colors and agent
notes. Authored text can contain sensitive information, including pasted code
and absolute paths. The exporter does not collect source, file hashes, symbols,
edges, unassigned paths, local workspace IDs, credentials or journal rows.
Export creates a new file and refuses to overwrite an existing one. For an
update, export to another file and compare before replacing the old one.
If you use Git, track only the reviewed file. Some projects ignore `.ambio/`.

Open the destination checkout in Ambio, let indexing finish, then run these
commands from its root with a copy of the file. Review the file and the preview
before running the second command.

```sh
node /path/to/Ambio/scripts/portable-map.mjs preview .ambio/map.json
node /path/to/Ambio/scripts/portable-map.mjs import .ambio/map.json
```

An agent should append `--agent <name>` to attribute the import. The default
actor is human. The command checks the current directory against the checkout
on the Floor. You choose the source document and destination branch. There is
no automatic repository matching yet.

- If a checkout changed, wait for indexing or review its replacement in
  Source Control and preview again. Ambio checks each repository in a
  multi-repository project. A v1 file contains no source commit, so verify
  that paths still refer to the intended code on the receiving machine.
- Preview reports new system names, an assignment count, conflicts and missing
  files. Paths must match the local index exactly, including case. Import checks
  again in its transaction. Any conflict or missing file blocks the whole batch.
- Matching systems can gain unassigned files. A different name, parent,
  description, color or agent note on an existing ID, a sibling name collision,
  or a file already owned by another system needs a local decision first.
  Omission never deletes, moves or unassigns anything. Importing the same
  document twice produces no extra journal entries.
- Review Changes can undo the attributed system creations and file assignments.
  Local edits keep working when you remove the text file.

### Version 1

```json
{
  "version": 1,
  "systems": [
    {
      "id": "orders",
      "name": "Orders",
      "files": ["src/orders.ts"]
    },
    {
      "id": "refunds",
      "name": "Refunds",
      "parentId": "orders",
      "description": "Handles returns",
      "color": "#3c7d76",
      "agentNotes": "Check cancellation rules here.",
      "files": []
    }
  ]
}
```

Systems export in ID order and each file list in slash-separated path order.
Each system requires a unique ID, a name and a files array. Keep IDs stable.
IDs use ASCII letters, digits, underscores, hyphens and non-leading dots, up to
128 characters. Paths are relative to the open project root. A path may occur
once. Absolute paths, backslashes, colons, empty components and dot segments are
invalid. A parent must be in the document. Derived repository frames are
excluded. Export fails if an assignment or parent depends on such a frame.
Requests are limited to 16 MiB.

## Git requirements before automatic sync

For Three Pillars, a device on a backend feature and frontend main still
opens one map. It can receive a compatible frontend edit while a backend
assignment waits for its file. A shared system appears once. Ambio should
say which repository needs attention and why, leaving Git commands to the
person using that checkout.

### Local guarantees to preserve

Run these regressions against the receiving client as well as the local
map editor. An incoming operation must pass the same checks as a local
edit, including after the app restarts.

| Evidence | Required behavior when receiving map changes |
| --- | --- |
| [Phase 1](testing/GIT_MAP_READINESS.md#phase-1-results-on-windows) | Apply dependent changes atomically. On failure, keep both proposals and the previous checkpoint. Recheck both sides before accepting a conflict resolution. |
| [Phase 2](testing/GIT_MAP_READINESS.md#phase-2-results-on-windows) | Separate branch lifetimes even when names or commits match. Keep detached edits local to their checkout and exact commit until explicitly assigned. Undo must never follow a reused name. |
| [Phase 3](testing/GIT_MAP_READINESS.md#phase-3-results-on-windows) | Bind a file-dependent edit to the content it was made against. Keep an uncommitted assignment waiting even if different code later takes its path. Let unrelated edits through. |
| [Phase 4](testing/GIT_MAP_READINESS.md#phase-4-results-on-windows) | Preserve one project, one map and independent branch choices. Use repository identity with relative paths, including when both repositories have the same branch and file names. |
| [Phase 5](testing/GIT_MAP_READINESS.md#phase-5-local-checkout-identity) | Follow verified moves locally. Require fresh confirmation after replacement, including a clone at the same tip. A missing checkout must never redirect a delivery to the active one. |
| [Phase 6](testing/GIT_MAP_READINESS.md#phase-6-source-control-under-concurrent-edits) | Revalidate the checkout, operation state and relevant file versions at application time. If an editor, agent or Git changes the target after preview, pause and preserve local work. |
| [Phase 9](testing/GIT_MAP_READINESS.md#phase-9-regression-checks) | Restrict move matching to one paired repository before comparing names or content. Two identical files can appear and disappear independently when repositories switch branches. Never promote a branch system to project-wide ownership based on such a match. |
| [Phase 10](testing/GIT_MAP_READINESS.md#phase-10-pairing-different-checkouts) | Resolve each file through the confirmed repository link and its path within that repository. Folder names and their sort order can differ on every device. Reconnecting a local replacement must not revive a previous pairing. |

### Two-device acceptance checks

Automatic sync remains on hold. Treat these as acceptance criteria for
the local sync client before enabling hosted writes. Run the
[Phase 7 scenarios](testing/GIT_MAP_READINESS.md#phase-7-two-local-devices)
and [Phase 10 identity checks](testing/GIT_MAP_READINESS.md#phase-10-pairing-different-checkouts)
against the eventual client. The current rehearsal uses test-only pairing
and keeps link confirmations and pending deliveries in memory.

| Work item | Required behavior | Acceptance check |
| --- | --- | --- |
| `map-sync-link` | Confirm one project and a stable ID for each repository inside it. Keep clone IDs, paths, creation records and file IDs local. Scope each repository to its project subdirectory. | Pair clones in differently named folders. Refuse a fork, another package and a delivery from another pairing even when commits match. |
| `map-sync-link` | Persist each confirmation locally against the verified checkout. Resolve the current folder from the local registry on every reopen. Keep the project together when one link is unavailable. | Swap the backend and frontend folder names between machines. Move one checkout while closed. Replay an earlier delivery without a second journal event. With one repository missing, hold the shared assignment as a unit and apply independent work. |
| `map-sync-link` | Allow different starting tips when history proves a direct line of descent. Preserve each clone's own confirmed tip. Check code compatibility separately before each edit. | Pair an HTTPS clone with an SSH clone one commit behind. Require a separate Git update for missing code. Block an origin change to a fork and a rewind of the newer checkout to the older tip. |
| `map-sync-branch-provenance` | Record the originating repository, branch lifetime, parent and last agreed commit for each branch decision. Preserve project-wide decisions and dependencies on multiple repositories. Never infer authorship from a visible snapshot. | Replay Three Pillars on opposite branch combinations. Let each compatible repository progress independently. Both views must converge after the parent decisions arrive. Switching only the backend must preserve the frontend and shared systems. |
| `map-sync-operations` | Classify each incoming decision locally as ready, waiting for code, or requiring review. Check ancestry and committed versions against the actual working files on both devices. Map delivery must never stage code, fetch, switch, pull or push. | Start five commits behind. Hold missing history, keep staged and uncommitted files local, and retry after the person updates Git. Include a clean status hiding modified bytes. |
| `map-sync-operations` | Keep dependent creations and assignments together. Require evidence for a rename. Preserve both proposals on ambiguity. | Follow a unique unchanged move. Hold copies, reused paths, competing edits, partial hierarchies and systems with unresolved ownership. |
| `map-sync-branch-provenance` | Recheck each local branch against its saved creation evidence and last verified checkpoint. Treat missing evidence, divergence and rewrites as uncertainty. | Delete and recreate a branch at the same tip, rebase, rewind before the last checkpoint and expire the reflog. Retain local edits and require review before rebinding. |

The v1 manual file remains a useful seed. It lacks the history needed to
meet these criteria by itself. An inherited name copied as a child override
would hide a later rename on main. Test that subsequent parent edit too.

### Recovery and delivery requirements

The [Phase 8 fault tests](testing/GIT_MAP_READINESS.md#phase-8-interruptions-and-recovery)
show why a failed request cannot tell us whether a write happened. A real
Git server accepted a push, then the test dropped the response. In a
separate test Git created a commit before the Ambio process stopped.
Neither event authorizes another write.

Before connecting hosted storage, implement `map-sync-recovery` locally
alongside `map-sync-operations`. Run these cases on two independent
databases, then repeat with encrypted storage.

| Failure | Client behavior | Release check |
| --- | --- | --- |
| Ambio stops during a Git write | Keep the last verified map. Pause affected reads for export and application of incoming edits until checkout review and reindexing finish. Keep local pending edits durable. Never transfer recovery paths, private indexes, locks or saved files. | Kill the process during discard and after commit. Restart both clients. Preserve originals and staging, show the interrupted action and apply each eligible edit once after review. Never replay Git commands. |
| Delivery succeeds but the reply is lost | Persist an operation ID and outgoing record with the originating edit. Retry the same ID. Store incoming IDs, edits and the contiguous delivery checkpoint in one transaction. Distinguish received from applied when waiting for code. | Drop the reply after storage accepts a batch. Crash before and after the receiving transaction. Retry out of order. Verify one attributed edit and one undo step, no echo and no skipped sequence. |
| Remote, branch or checkout changes during a request | Recheck the paired repository, branch lifetime, indexed commit and relevant working files before applying. A remote address can change behind the same name. Cached ahead/behind counts and a push response prove neither pairing nor code compatibility. | Change the address of `origin`, reject authentication, switch just the backend during a fetch and drop the response to a push. Never retarget a pending edit. Preserve the frontend and shared decisions. |
| Shallow or missing history | Keep unresolved edits waiting. Tell the person what history is missing. Retry compatibility after they update Git. | Use a depth-one clone, then restore history without changing its tip. Recheck ancestry and ownership before applying. Preserve intervening local edits. |
| Rapid switches during indexing | Discard a stale calculation and recompute against the latest verified checkout. Never advance a checkpoint for work prepared against a different branch. | Repeat the 1,001-file, 15-switch test with a delivery in flight. Verify the final map and the original branch after switching back. |
| A delayed read arrives after review | Read the state again after a reconnect, approval or delivery. Reject replies from before the change, even for the same project. | Hold an old checkout response, approve recovery and release the response after the fresh map appears. The resolved warning must stay closed and the checkpoint must stay current. |

The current recovery record protects local Source Control operations.
It is private to a checkout. The portable v1 format and the Phase 7
in-memory rehearsal do not implement this delivery protocol.

### Regression checks before enabling delivery

Extend the [seeded test](../archd-go/internal/api/git_stress_test.go)
to two linked databases when implementing `map-sync-operations`. Start
with seed `20261223`. Put identical `focus.go` files on independent
backend and frontend features. Remove one by switching branches, then
bring up the other within the move detection window. Repeat in reverse
order, with delayed and duplicated delivery and one device offline.
After every step compare both maps with the expected branch ownership.
The files must retain separate assignments. A genuine shared system
must remain visible once. If a person really moved a file across
repositories, require an explicit decision about its new assignment.

Include a verified checkout folder rename in the same test. Repeat with
Windows and slash-separated index keys. The local file IDs and undo
history must survive, and the other device must keep its own folder
names. A changed local path must never emit a delete and create for a
file whose paired repository and repository-relative path stayed the same.

Keep hosted writes off until the cross-platform suites and the
two-database checks above have recorded passing results. Track the
exact commit and failing seeds in the readiness report. A configured
workflow alone supplies no evidence that another operating system passed.

## Proposed next steps for Pro

The [two-device rehearsal](testing/GIT_MAP_READINESS.md#phase-7-two-local-devices)
exercises a possible compatibility check on local clones. A visible map
includes decisions inherited from parent branches. Future sync needs to
carry the branch where a decision was made, even if several branches
currently show it. The rehearsal runs only in tests.

The same document can seed a new device after decryption. Automatic sync also
needs a way to recognize a project, carry changes since the last shared state
and recover after disconnection. The following steps are planned.

1. **Link two checkouts.** Give a synced project a random ID. Inside an
   encrypted project catalog keep a matching hint made locally from the Git
   roots, normalized origin and project subdirectory. Ignore credentials and
   transport differences. A hint can suggest a match, never authorize one.
   Confirm ambiguous matches and support manual linking for shallow clones,
   renamed remotes, multiple roots and folders without Git. Keep the local
   workspace ID and checkout paths on each device.
   A Three Pillars assignment should identify the backend by its confirmed
   link and a path such as `focus.go`. Each machine supplies the local
   folder. Never copy the sender's folder into a receiver's file key.
   Do not infer permission to replay previously held edits when replacing a
   checkout. Require a fresh pairing and a decision about those edits.
2. **Test offline edits on two local databases.** Record portable operations
   atomically with edits. Each needs an origin device, sequence, branch,
   actor, stable target, base value and intended change. Use relative paths
   instead of file IDs. Retain explicit unassignments and deletions. Reuse the
   branch merge rules for disjoint edits and surface competing renames, moves
   and delete/edit conflicts for a person to resolve. Track applied operations
   transactionally so retries survive restarts without echoes. Undo emits a
   new edit. Test dropped, duplicated and reordered deliveries.
3. **Complete intent coverage.** Raw structural events contain local IDs and
   derived code facts. They also miss changes such as description updates,
   proposal approvals and layout. Cover those writers explicitly, plus file
   labels, annotations, sheets, authored infra decisions and branch layers.
   Keep layout project-wide and keep camera, UI state, detected evidence and
   the index local. Test an export and restore for every supported artifact.
4. **Seal and store.** Use device-generated project keys and authenticated
   device enrollment. Bind each encrypted record to its project, format and
   revision. Test tampering, rollback, removal of a device and key rotation.
   Settle recovery and deletion behavior before a hosted pilot. Keep project
   names, branch names, remote URLs and paths inside ciphertext. Gate storage
   with a separate Pro entitlement. Store opaque objects with conditional
   revision updates and bounded history. Document visible metadata such as
   object sizes and access times. Never stage a plaintext Git export for sync.
5. **Pilot with two computers.** Verify a clean clone opens with its map and
   rebuilds its own index. Test concurrent edits, an offline restart, a lost
   device, account deletion and a lapsed plan. Local work and free export must
   remain available. A phone reading a sealed outline while the desktop is
   off is a later option under `mobile-architecture-scope`.
