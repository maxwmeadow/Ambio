# Git and map readiness for automatic sync

2026-12-19, Windows, Git 2.48.1, Go 1.27.0. Product code at `395f27a5`.
Tests used temporary repositories, linked worktrees, local bare remotes and
isolated project databases. No production map, cloud account or hosted Git
provider was used.

**Automatic map sync is on hold.** The original audit below records the
baseline at `395f27a5`.

The [Phase 4 desktop audit](MULTI_REPO.md) covers setup, the project
switcher, Files, the Floor and Source Control. It also reproduces a
wrong-file commit outside the original 13 map scenarios.

## Phase 10 pairing different checkouts

On 2026-12-23, all 13 two-device scenarios passed on Windows across the
suite and targeted reruns, including the four new cases. Tagged Go vet
passed. To repeat from `archd-go` with the project toolchain, run
`go test -count=1 -tags=gitreadiness -timeout=15m -run '^TestGitDevices' ./internal/api`.

The [identity scenarios](../../archd-go/internal/api/git_device_identity_test.go)
exercise two local Ambio instances with independent SQLite databases and
real Git clones. Phase 7 assumed matching repository folder names inside
both projects. Swapping those names initially made the receiver hold a valid
backend assignment even though it had the correct checkout.

The test operator now confirms a random link for each repository pair.
The [fixture](../../archd-go/internal/api/git_device_fixture_test.go) looks
up each checkout's current folder in that device's database. It translates
an assignment to a link and a path inside the repository, then translates
it back to a local project path before calling the existing preview and
import handlers. The temporary representation stays inside the test.

| Rehearsal | Expected result |
| --- | --- |
| Different layouts | Desktop's backend is in `api` and laptop's is in `web`. The frontend uses the opposite folders. With only the backend paired, its system arrives while the shared system waits. With both paired, the shared system appears once. |
| Move and replay | With Ambio closed, move the laptop backend into `Apps/Server Ω`. Keep its file ID and undo a pre-move rename. Replaying the original delivery adds no journal events. The desktop layout stays unchanged. |
| Independent branches | Both devices map identical `focus.go` files on branches called `topic` in opposite repositories. Wait for the correct branch in each repository. Compare all system IDs, metadata and assignments after translating the paths. Returning just the backend to main leaves the dashboard and shared system visible. |
| Different starting commits | Accept a confirmed pair with related tips and matching HTTPS and SSH hints. Wait for missing history. A separate local fetch allows the unchanged file through while new code still waits. Reject a fork and a rewind of the newer checkout to the older tip. |
| Uncertain identity | A shallow clone at the same tip needs history restored before pairing. Missing or multiple origin addresses, multiple roots and divergent tips provide insufficient evidence. |
| Replacement | Reconnect a fresh clone locally at the original folder, branch, origin and commit. Refuse the prior pairing. After fresh confirmation, reject the old delivery and accept the new one. |

**Limits.** These checks use one Windows host. The HTTPS and SSH addresses
are example configuration strings. No hosted provider is contacted. The
test retains confirmations and deliveries in memory across daemon restarts.
It does not implement durable pairing, a manual recovery flow for ambiguous
history, an operation log or automatic sync. The free v1 document still
uses project-relative paths and requires review on the destination.

## Phase 9 regression checks

### Readiness assessment

**Proceed with local pairing and offline operation tests. Keep automatic
delivery off.** A local map can span independent repositories. The tests
below establish what must survive a branch switch, restart or interrupted
write. The [cloud plan](../CLOUD_MAP_SYNC.md#git-requirements-before-automatic-sync)
adds requirements for a second device. The current portable document
cannot establish branch ownership or prove that a delivery was applied.

| Area | Evidence and remaining checks |
| --- | --- |
| Local Git and the map | Windows development build. Phases 1–8 cover branch identity, merge and undo, pending files, multi-repository projects, checkout replacement, reviewed writes, independent clones and failure recovery. |
| Regression runs | Phase 9 adds three-platform CI and the seeded test below. Record results on the exact candidate commit before release. macOS and Linux results are pending. |
| Installed builds and hosted remotes | Still open. Verify the installed app can locate Git and report recovery. Exercise sign-in, server rules and dropped responses against disposable hosted repositories. Local HTTP tests cannot establish provider behavior. |
| Limits of local evidence | Missing branch creation history, a reused filesystem ID or ambiguous moves require review. A matching file name, blob or Git tip alone cannot identify a project or authorize a transfer. No automatic repair of earlier ambiguous assignments. |
| Automatic delivery | Run the two-database convergence, replay, recovery and ownership checks in the cloud plan. Verify encryption, device removal and rollback handling before a hosted pilot. |

### What runs where

- **Pull requests.** The existing daemon matrix includes all 13 core
  `TestGitReadiness` scenarios, move detection, write safety and checkout
  identity tests. The existing CI scope rules still apply. Linux runs
  Electron journeys on app changes.
- **Main and manual CI.** The same matrix adds all 13 two-device
  scenarios, process interruption, transport failures, shallow history
  and rapid switching. macOS and Windows also run the branch and
  multi-repository desktop specs. Linux runs them in its normal shards.
- **Weekly and manual stress.** [Git map stress](../../.github/workflows/git-stress.yml)
  runs on Mondays at 06:23 UTC and on manual dispatch. All three hosts
  get the same seed and 200 steps by default. The interruption suite
  runs separately even if the randomized sequence fails.

The [filesystem tests](../../archd-go/internal/gitworktree/platform_test.go)
probe the actual volume for case sensitivity, exercise literal Unicode
paths and CRLF restoration, and check POSIX symlink and executable-bit
handling on Linux and macOS. Existing tests cover linked worktrees,
stale locks, branch lifetimes and moved checkout folders.

### Windows evidence, 2026-12-23

- All 13 core scenarios passed. The indexer and Git worktree packages,
  five checkout identity cases, repository move transactions, Three
  Pillars and the Phase 8 interruption tests passed. The Windows volume
  was case-insensitive. POSIX mode and symlink checks await other hosts.
- After the move fix, seed `20261223` completed 200 operations and the
  final four branch combinations in 483 seconds. A 10-step replay of
  seed `913` through the npm wrapper timed out once waiting for the
  index and branch map on reopen. The identical command passed on retry.
  The cause of that timeout is open.
- Tagged Go vet and actionlint passed. These are local results. Neither
  workflow has been dispatched for this change.

### Reproduce a failure

The [stress test](../../archd-go/internal/api/git_stress_test.go) keeps
an independent expected map of two disposable repositories. Each block
of ten steps shuffles branch switches, switches while closed, commits,
restarts, renames and undo. It compares branch tips, the working tree and
the entire portable map after each operation. It then reopens all four
combinations of main and feature from disk. The seed determines the
operations. Timing and filesystem behavior can vary between hosts.

Use the same commit, seed and step count from the failed job. In the
**Git map stress** manual run, supply a positive seed and 1–500 steps.
An empty seed uses the workflow run ID. To replay locally from the
project root in PowerShell, use the repository's Go toolchain.

```powershell
$env:AMBIO_GIT_SEED = '20261223'
$env:AMBIO_GIT_STEPS = '200'
npm run test:archd -- -tags=gitreadiness -count=1 -timeout=65m -run '^TestGitStress$' -v
```

**Regression found on Windows, 2026-12-23.** Seed `20261223` failed
twice at step 31. Both repositories had an identical `focus.go`. The
indexer claimed a recent deletion from the other repository as a move,
which made a private system shared. It stayed on main with no files.
Move matching now checks the Git boundary before adopting a file ID or
system. The [short regression](../../archd-go/internal/indexer/moves_test.go)
exercises both event orders, a batch and a same-name file with different
contents. A deliberate move across repositories needs a new assignment.

**Moving a checkout is different.** The stricter rule exposed an older
Windows bug. A verified folder rename updated paths with backslashes but
missed files indexed with forward slashes. The old matching heuristic
could hide the problem by adopting those files again. Repository moves
now update both path forms in the binding transaction. The
[database tests](../../archd-go/internal/db/repository_bindings_test.go)
check a nested Unicode folder, file identity, rollback and inactive layers.

## Phase 8 interruptions and recovery

Windows, 2026-12-22 to 2026-12-23. [Cloud sync release checks](../CLOUD_MAP_SYNC.md#recovery-and-delivery-requirements)
carry these findings into the client plan. All repositories, credentials
challenges and databases in this run were disposable and local.

| Test | Fault and required outcome |
| --- | --- |
| `TestGitRecoveryAfterProcessExit` | Stop a child running the actual handlers and SQLite database at a discard filter or post-commit hook. Reopen the same data. Expose retained originals or the new commit, block transfer and refuse stale approval. Keep Git locks and backups, then recover the map without repeating a commit. |
| `TestGitFailurePushScope` | Two remotes, changed upstream or address, conflicting push destination, multiple push URLs, custom refspec and automatic tags. Refuse ambiguous destinations. Send only the reviewed commit to the tracked branch. |
| `TestGitFailureRemote` | Use Git smart HTTP on loopback. Reject credentials, lose the response after receive-pack succeeds, interrupt an incoming pack and switch branches while fetching. Check remote uncertainty, unchanged local branches and explicit retries. |
| `TestGitFailureShallow` | A depth-one clone lacks the ancestor. After unshallowing, the merge base resolves and the local system survives. |
| `TestGitFailureSwitchBurst` | Index 1,001 source files, create a branch-only system, then make 15 external switches with no settling delay between them. Verify the final main map and the branch-only system on return. The larger fixture allows two minutes for initial indexing. |
| `TestRecoveryIsPrivateToLinkedWorktree`, `TestRecoveryDamagedRecordStaysVisible` | Resolve a linked checkout from a subfolder, isolate the warning from the primary checkout, refuse approval after HEAD moves and preserve unreadable records. |
| `branches.spec.ts` | With simulated responses, show the backup path and lock, recheck and resume only after explicit review. Hold a pre-review poll and release it last. Hide an unconfirmed push action until a remote check succeeds. |

The real replacement-clone test exposed a stale warning alongside
“Repository reconnected.” Source Control now requests a fresh snapshot
after an action and ignores any response that it superseded.

These tests exercise process termination. Power loss, installed builds,
hosted providers, credential managers, network filesystems and races in
the final Git invocation still need separate checks. The remote error
flag is in memory. Never use its absence after restart to certify delivery.
Run the same suite on macOS and Linux before closing the platform work.

## Phase 7 two local devices

The 2026-12-22 Windows runs passed all nine two-device scenarios and
the original 13 readiness cases. The portable map, repository identity,
nested branch and branch identity regression tests also passed.

The [scenarios](../../archd-go/internal/api/git_devices_test.go) run
[two daemon instances](../../archd-go/internal/api/git_device_fixture_test.go)
in one Go test process on Windows. Each has its own project folder, clone,
workspace ID, data directory, SQLite database, index and journal. The tests
exercise the normal map edit, export, preview and import handlers. A test
can shut down the sender before delivery and reopen a receiver with its
previous data. No installed desktop, user project or hosted service is involved.

**What shipped locally.** Manual export, preview and import used to accept
a replacement clone and a nested checkout whose old branch was still on
the Floor. The [regression checks](../../archd-go/internal/api/portable_map_test.go)
require HTTP 409 and no imported system in those cases. The endpoint also
waits for an active index refresh, checks each nested repository against
its completed index and detects a changed branch creation record when
Git retains one. A previous indexing timestamp alone proved insufficient
when a device reopened after a rename.

**What the tests simulate.** The original fixture explicitly paired two clones at
equal tips. [Phase 10](#phase-10-pairing-different-checkouts) also covers
related tips. Each clone supplies its own creation record for each branch.
The fixture assigns a random link ID per repository pair and uses origin
URLs and Git subdirectories as additional checks. The receiver checks its own
Git history, compares the committed file versions and verifies the working
files. A test fetches Git objects separately when needed. Map delivery
never initiates a fetch, checkout or merge.

| Situation | Expected result |
| --- | --- |
| Same code in different folders | Independent additions reach both maps. Retrying after a restart adds no journal rows. Competing names stay local for review. |
| Laptop five commits behind | Without history evidence everything waits. After fetch, the unchanged system transfers. A new file, changed file, staged edit and uncommitted source wait. After setting aside local changes and updating code, only the uncommitted source waits. |
| Exact rename, duplicate content or reused path | A unique unchanged blob moves to its new path. Multiple candidates or a replacement at the old path wait. |
| Divergence and rebase | An old delivery cannot overwrite the laptop's map when the histories diverge or the source commit is rewritten. |
| Three Pillars | Different repository branches can make progress independently. See the walkthrough below. |
| Same branch recreated at the same commit | Changed local creation evidence stops the old delivery. |
| Forks and subfolders | A fork with the same history, a different package or a different link ID stays separate. |
| Forced rewind | A remote reset behind the original pairing commit waits even when the receiver still has the old Git objects. |
| Hidden local edits | Git's assume-unchanged flag can hide edits on either device. Checking actual file contents keeps those assignments local. |

### Three Pillars walkthrough

The fixture starts with one system spanning both repositories on main.
Desktop switches only AutoFInModel to `feature/calculations`. Laptop
switches only AutoFInModelFrontEnd to `feature/dashboard`. Each adds
a feature system and separately maps `api.go` in the other repository.
Those two files have the same name and contents.

1. With neither branch pair aligned, each keeps its own work.
2. Laptop opens calculations. Only the backend decision can arrive.
   Desktop opens dashboard and receives the frontend decision.
3. Both now show the two features. They still inherit different main
   decisions. The test replays each original main decision while its
   repository is on main, leaving the other repository alone.
4. Returning to both feature branches yields identical five-system maps.
   Switching only the backend back to main hides Calculations and leaves
   Dashboard, the shared system and both main decisions intact.

**Implication for sync.** A v1 document describes what is visible. It
cannot tell which branch authored an inherited decision. Copying the
visible result onto a feature branch can hide later changes from main.
Keep ownership, the branch lifetime and the last agreed revision with
each future operation. The test retains the original deliveries in memory.

**Limits.** The compatibility rules above are test code. The manual
format still matches local paths. The fixture defers whole systems when
any assignment lacks evidence, and leaves empty systems and hierarchies
for review. The current importer blocks its entire eligible batch on a
conflict. The test has no durable queue, cross-device undo or deletion
protocol. Exact content is only a rename heuristic. Missing creation
records, rewinds after the original pairing point, changes during delivery
and different remote URL spellings still need work before automatic sync.

## Phase 6 Source Control under concurrent edits

The 2026-12-21 Windows rerun passed all 13 readiness scenarios and
20 desktop branch and multi-repository cases. The full Go suite passed.
Focused reruns covered the additional HEAD lock and interrupted writes.
Windows did not grant symlink creation for the host-dependent tests.

On Windows, the [write tests](../../archd-go/internal/gitworktree/review_write_test.go)
use real temporary repositories. Hooks and a checkout filter put competing
writes inside the Git operation without relying on sleeps.

| Situation | Checked outcome |
| --- | --- |
| Another editor changes bytes without changing the file count | Stage, Commit all and Discard refuse the old review. |
| A pre-commit hook attempts an external stage and saves new bytes | The external stage fails. Git commits the reviewed bytes. The newer save stays on disk. |
| A terminal switches to another branch at the same commit during the hook | Neither branch receives the commit. Git can perform this switch despite an index lock. |
| An existing pre-commit or reference-transaction hook refuses | The original index and branch history remain intact. |
| A post-commit hook makes the private index unavailable | Exactly one commit exists. The response pauses retry and directs the user to check history. |
| Another save lands during a filtered restore | The save survives and the error points to the preserved original. |
| Unborn branch, rename, stash, reset and detached HEAD | First commit works, unstaging a rename restores both names, obsolete reviews fail and detached commits are refused. |
| Resolved but unfinished merge or rebase | Ambio refuses the write. After aborting a rebase, review works again. |
| Linked worktree subfolder or pinned submodule | Restore uses the linked index. Direct submodule writes and discarding its directory are refused. |
| Failed fetch with a cached upstream | A local bare remote goes offline, then returns. Only the successful retry restores verified status. |

The [API checks](../../archd-go/internal/api/checkout_safety_test.go)
also exercise stale branch requests. The [desktop tests](../../tests/e2e/branches.spec.ts)
cover stale lists and remote retry. The [multi-repository tests](../../tests/e2e/multi-repo.spec.ts)
exercise real writes across repositories with identical filenames.

**Limits.** Git locks coordinate ordinary Git commands. Editors can still
write to open files. Direct ref changes, forced process termination, unusual
hook setups, remote changes in flight and power loss need further testing.
A failed check is remembered in the running daemon. Reopening after a crash
may require [manual recovery](../GIT_WORKFLOW.md#interrupted-writes).

## Phase 5 local checkout identity

The [daemon tests](../../archd-go/internal/api/repository_identity_test.go)
use independent repositories, linked Git history and real folder changes.
The [setup tests](../../electron/scopeDefaults.test.mjs) count an independent
clone while skipping extra linked worktrees. The [desktop tests](../../tests/e2e/multi-repo.spec.ts)
exercise cancellation and explicit reconnect in an isolated Electron profile.

| Scenario | Required result |
|---|---|
| Rename a checkout while Ambio is closed | File IDs, both branch maps and undo follow the move. The sibling stays in place. |
| Move a checkout during agent work | The old working folder is rejected. The agent can resume in the new location. |
| Replace a root or nested checkout with a fresh clone | Pause writes. Show a review even with identical commits. Preserve the reviewed map after confirmation. |
| Change the checkout or switch branches after opening review | Reject the previous approval. |
| Recreate an observed deleted branch without a reflog | Keep the previous edits recoverable and refuse their undo on the new branch. |
| Interrupt a database move | Roll back all paths and branch state. [Retry](../../archd-go/internal/db/repository_bindings_test.go) updates inactive layers and pending assignments together. |

The first binding is a baseline. It cannot identify a replacement that
predates the upgrade. File IDs may change across volumes or after a restore.
On filesystems without birth times, a reused device and inode pair offers
weaker evidence. If Git retained no distinct creation record and Ambio
missed a branch deletion, its old and new lifetimes can be indistinguishable.
Keep automatic sync on hold.

## Phase 4 results on Windows

The 2026-12-21 run passed the original 13 scenarios and the additional
[nested history checks](../../archd-go/internal/api/nested_merge_test.go).
They exercise a merge with a stashed file, undo after renaming a branch,
an agent writing during a checkout, rollback and retry, choosing a file's
new parent systems, stale choices and deleted-branch recovery. All 22
focused desktop tests passed, including scrolling a 240-file selection.
The [scope notes](MULTI_REPO.md) list remaining gaps before cloud sync.

On 2026-12-20, **13 of 13 scenarios passed**. The
[nested branch regression](../../archd-go/internal/api/nested_branch_maps_test.go)
now runs by default. It checks a switch in Source Control, external switches
while closed, two repositories with identical branch names and two branches
sharing a commit. It also checks shared file placements and independent
system names. See [scope and open cases](MULTI_REPO.md) before enabling sync.

## Phase 3 results on Windows

On 2026-12-20, **12 of 13 scenarios passed**. `NestedBranch` still failed
when a project contains independently switching repositories.

The [uncommitted file tests](../../archd-go/internal/api/branch_dependencies_test.go)
now run by default. In a linked worktree, an agent creates a system for
an untracked file and renames an unrelated system. Only the rename reaches
the parent on the first merge. After a restart, committing different code
at the same path still leaves the new system on the agent's branch.
Committing and merging the original contents brings in the system and
assignment, with one rename in history. Other tests cover a staged member
that is later discarded, an unstaged edit on the open branch, local and
committed changes on the receiving branch and a tip moving during a merge.

**Limits.** Ambio records Git file IDs for local changes when it captures
the map edit. If the file changes again before commit, the automatic
merge can keep waiting. Older maps lack those IDs. Current file checks
cannot reconstruct work that was already discarded. Explicit recovery
and applying a run remain separate user choices.

## Phase 2 results on Windows

**11 of 13 scenarios passed**, up from eight after Phase 1 and three at
the baseline. `UncommittedFiles` and `NestedBranch` still failed at that point.

The [branch identity tests](../../archd-go/internal/api/branch_identity_test.go)
now run in the default suite. A branch made outside Ambio inherits its
parent's map when Git recorded the starting branch. This also works when
several refs share a commit. A reused name gets a fresh map when Ambio
observed the deletion or can distinguish the two creation records.
The old edits are available for manual recovery. Detached edits and undo
follow the checkout and exact commit, including on a return visit.

**Limits.** Git does not store a permanent branch ID. If Ambio missed
the deletion and the creation records are missing or indistinguishable,
it can still see two lifetimes as one. An upgrade cannot reconstruct a
creation record that was already lost. Without a recorded parent, Ambio
estimates from history and uses the project base for equally close
candidates. A detached map isolates edits made at that commit. It does
not reconstruct what the map looked like when the commit was authored.

## Phase 1 results on Windows

All five priority 1 cases below now pass in the
[default suite](../../archd-go/internal/api/branch_safety_test.go).
An explicit missing worktree is rejected. A failed merge rolls back the
whole batch and a failed choice remains open. A second proposal for the
same system or file waits on its own branch. A choice made against an
outdated version of either side is rejected and refreshed.

Tests inject SQLite failures during completion and conflict deletion,
reopen the project and retry. They also exercise a background target and
a rename whose system was deleted. Desktop tests use a simulated API to
check the notice and the revision sent with a decision.

Rerunning all 13 scenarios after Phase 1 gave eight passes and five failures.

## Original audit

## A concrete failure

An agent had committed changes and a new, untracked `local.go` in a worktree.
It created a system called Unfinished containing just that file. Main took the
committed changes by fast-forward. Git confirmed that `local.go` was absent
from main. Ambio still merged Unfinished into main and recorded
`local.go → unfinished` as a pending assignment.

The code did exactly what Git promised. Ambio could establish that a branch
tip reached main, but had no record of which map decisions depended on files
outside that commit. The test calls the normal merge detector directly to
avoid waiting for its polling interval.

## What works

The existing suite passed 342 top-level tests across the API (157), database
(158), Git worktree (24) and collision (3) packages. Those counts include
non-Git tests. Another 28 renderer model tests passed. Relevant checks include:

- Fetch leaves files alone. Fast-forward pull, publish and push work against
  a local remote. Divergence and an incoming overwrite of dirty work are refused.
- An agent on a known linked worktree can change its own branch map. Changing
  the focused checkout swaps maps. Undo can target the originating branch.
- An ordinary merge can bring a branch rename into main. A straightforward
  competing rename waits for a decision. Branch switches avoid fake code edits.
- A project folder can show multiple repositories and target one for
  branch changes, staging, committing, pushing and branch review. Ambio can
  index a package inside a monorepo without indexing all of its siblings.

I ran each of the 13 added scenarios twice. Both runs produced the same
three passes and ten failures.
A branch change while Ambio was closed preserved the distinct map names on
reopen and switch back. A teammate's exact file rename survived a fast-forward
pull with its assignment intact. After a squash merge and branch deletion,
Ambio kept the map available for manual review and applied the chosen rename.
This last case requires a person to bring the map in.

## Reproduced blockers

Each row names the suffix of a `TestGitReadiness` test. The cases exercise
future sync requirements as well as bugs in current behavior. Their failure
count does not estimate the percentage of everyday actions that fail.

| Priority | Case | Observed outcome | Required behavior |
| --- | --- | --- | --- |
| 1 | RemovedWorktree | An agent edit with the path of a removed worktree returned HTTP 200 and renamed a system on main. | Reject a stale explicit target before writing. Preserve intentional unscoped local edits. |
| 1 | FailedMerge | Two independently created Billing systems had different IDs. One creation failed, another edit landed, and the branch was marked merged with zero conflicts. | Preserve every failed edit for retry or roll back the batch. Report partial results accurately. |
| 1 | FailedResolution | The chosen name was taken. The API returned HTTP 200 with a failed edit and removed the conflict. | Keep the conflict until the decision succeeds or the user explicitly discards it. |
| 1 | StaleResolution | An old choice overwrote a newer rename on main. | Recheck the reviewed values and ask again if either side changed. |
| 1 | TwoConflicts | A second branch's rename replaced the first unresolved rename in storage. | Retain both proposals or defer the second merge. |
| 2 | UncommittedFiles | Main received a system whose only file was still untracked elsewhere. | Separate changes that depend on uncommitted files from those ready to apply. |
| 2 | ExternalChild | A terminal-created child of feature started with main's map and missed a feature-only system. | Use evidence of the actual parent and preserve uncertainty when history is ambiguous. |
| 2 | BranchNameReuse | Recreating a deleted spike branch from a different base resurrected the old map. | Distinguish branch lifetimes. Offer recovery without silently attaching old decisions. |
| 2 | DetachedCommits | A system created at a newer detached commit appeared at an older one. | Scope detached state to the checkout and revision, or explicitly limit editing there. |
| 3 | NestedBranch | In a folder containing web and api, switching web from feature to main removed cart.go but left its Cart system. Branch maps reported disabled. | Identify each repository's branch independently and define ownership for cross-repository systems. |

## Why the failures clustered at the baseline

- [Target selection](../../archd-go/internal/api/branch_maps.go) treats
  an unresolved working directory like a live-map request in `branchTargetFor`.
  [The meaning handler](../../archd-go/internal/api/meaning.go) then applies
  the batch to the live tables. The test exercises a late daemon request,
  without assuming any specific agent host sends one today.
- `mergeBranchMap` applies individual edits in `applyMapChanges` and
  can record completion with failures. `handleBranchMapResolve` uses the
  latest value as its base and clears chosen keys even after failures.
  [The renderer](../../src/renderer/store/branchMapStore.ts) ignores the
  returned failure list on resolution. These are map operations. No test
  showed Git losing source code.
- [Map storage](../../archd-go/internal/db/branch_maps.go) keys branches by
  workspace and branch name. Conflicts are unique by workspace, destination
  and field, so another source can overwrite a pending choice.
- `newBranchMap` skips a candidate with the same tip as the new branch.
  Ambio's own creation path can supply a parent via `registerBranchMap`.
  External Git commands need their own evidence. Git reports detached HEAD as
  `(detached)`, which `branchKey` accepts as a normal branch name.
- `detectBranchMerges` checks Git ancestry. It cannot distinguish local-only
  map edits made after the last commit. A branch layer also inherits changes
  from its parent by design. A fork commit and a current map cannot answer
  what a historical commit looked like.

## Before enabling automatic writes

1. Keep the five priority 1 cases and rollback tests in the default suite.
2. Test two devices on the same branch at different commits, including
   uncommitted changes, reused paths, branch deletion, rebases, cherry-picks,
   reversions and shallow histories. The destination must keep its local
   decisions and index until an edit is compatible or reviewed.
3. Exercise two independently switching repositories with identical branch
   names, linked worktrees, submodules and shared systems. Keep unsupported
   combinations out of automatic sync until their ownership rules are clear.
4. Repeat on macOS and Linux and verify the packaged desktop experience,
   including visible failure messages and recovery after interruption.
   These runs covered daemon behavior, renderer models and the development
   desktop. They did not test the installed app, real hosted credentials,
   continuous concurrent writes or production cloud transport.

## Reproduce

From the project root, with the repository's normal build prerequisites:

```sh
npm run test:archd -- -count=1 -tags=gitreadiness -run "^Test(GitRecoveryAfterProcessExit|GitFailure)" -v
npm run test:archd -- -count=1 -tags=gitreadiness -run "^Test(GitDevices|PortableMap|RepositoryIdentityRootReplacement)" -v
npm run test:archd -- -count=1 -run "^Test(WriteAfterReview|DiscardAndCommit|SubmoduleWrites|FailedFetch|SwitchRefuses|CommitAllRefusal|DiscardRefuses|StaleCheckout)" -v
npx playwright test tests/e2e/branches.spec.ts tests/e2e/multi-repo.spec.ts --workers=1
npm run test:archd -- -count=1 -run "^Test(GitReadiness|BranchIdentity|BranchOrigin|ArchiveBranch|BranchMerge|BranchResolution|BranchChoice|BranchEdit|BranchDependencies|SplitMapLayer|AcceptIndexedFiles|CaptureLayer|WorkingBlobs)" -v
npm run test:archd -- -count=1 -tags=gitreadiness -run "^TestGitReadiness" -v
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test src/renderer/canvas/branchMapApi.test.mjs src/renderer/components/branchMaps.test.mjs src/renderer/components/checkoutModel.test.mjs src/renderer/components/gitFileStatus.test.mjs
npx playwright test tests/e2e/branch-maps.spec.ts --grep "a clash a merge left|a background merge failure|a previous map|a branch Git no longer has" --workers=1
```

The [tagged acceptance suite](../../archd-go/internal/api/git_readiness_test.go)
adds three core cases to the ten in the default tests. CI enables the tag.
Run `go test -count=1 ./internal/gitworktree ./internal/collision ./internal/db ./internal/api`
from `archd-go` for the baseline, using the MSYS2 Go and GCC environment on Windows.
