# Phase 4 | Multiple repositories in one Ambio project

## Implemented on Windows, 2026-12-21

Open the parent folder for one project. Map the product across repository
boundaries. In Source Control expand a repository, then use the branch
name to switch it. The header keeps review, reveal folder, editor and
remote refresh where available. Commit names the repository and branch.
Draft messages are independent per project, repository and branch.
Click the expanded row to collapse it or choose a sibling directly. The
message and commit button sit above the scrolling file list. Staged and
unstaged section headings stay visible as their files scroll.

| Action | Expected result |
|---|---|
| Switch web from feature to main | Cart, mapped only to web feature, leaves the Floor. API Pricing stays where it was. |
| Switch back after closing Ambio | Cart and its assignments return. External changes to API's branch are applied independently. |
| Create a web branch from feature at the same commit | Inherit Cart. Renaming it here leaves the original name on feature. |
| Rename a system spanning web and API | Both branches see the new name. The shared placement of a surviving file remains unless the incoming map has another assignment. |
| Replace a file after reviewing the list | The write returns 409, the list refreshes and the commit draft remains. Review the new list before committing. |
| Open a subfolder with staged files outside it | Refuse a repository-wide commit before staging any more files. |
| Scroll through 80 staged and 160 unstaged files | The draft, commit action, branch selector and sibling row stay in place. |
| Stage and unstage 350 long paths in a new repository | Git receives one literal selection. An unseen sibling stays out of the index. |
| Undo a batch containing a rename from a different web branch | Refuse the entire batch even if the same system has the same name. A shared rename can be undone independently. |
| Rename the active branch in Git | Preserve the map and undo when the reflog confirms the rename. |
| Send an agent edit between an external checkout and the next index pass | Return 409. A retry after indexing stays on the new branch. |
| Merge feature into web main with one file still stashed | Apply independent edits once. Wait for the matching committed file before bringing in its system and placement. API stays unchanged. |
| Resolve a map conflict after another edit | Reject the old revision. A refreshed choice applies to the reviewed repository. |
| Choose a file placement inside a new child system | Create the required parent and child with the file assignment. |
| Delete a branch with unmerged map edits | Offer recovery on its checked-out parent and reject outdated choices. |
| Interrupt a merge while saving branch layers | Roll back the new journal entry and live edit. A successful retry writes the edit once. |

Only empty automatic top-level frames disappear. Existing authored layouts
and groupings are retained. Mapping guidance asks agents to follow product
responsibilities across UI, APIs and implementation at comparable depth.
An existing lopsided map still needs a deliberate remap or manual edit.

The first map belongs to the current checkouts. A known parent supplies
new branch defaults. Ambio cannot infer the history of an older map.
The [nested branch test](../../archd-go/internal/api/nested_branch_maps_test.go)
covers independent repositories under a plain parent folder. The
[nested merge tests](../../archd-go/internal/api/nested_merge_test.go)
exercise Git history, rollback, undo, recovery and stale conflict choices.
An inactive branch must be checked out to undo its own edits. For edits
from before repository attribution, review and edit the map directly.
Phase 5 covers folder moves and shared-history setup in the
[identity checks](GIT_MAP_READINESS.md#phase-5-local-checkout-identity).
[Phase 6](GIT_MAP_READINESS.md#phase-6-source-control-under-concurrent-edits)
covers competing writes, linked subfolder changes and refusal of direct
submodule writes. Linked worktree focus, hosted remotes and other operating
systems need separate coverage. Automatic sync remains on hold.

## Original audit at 11998d9e

The [desktop test](../../tests/e2e/multi-repo.spec.ts) uses a temporary
profile, real Electron, archd and two independent Git repositories. Both
start on `main` with a modified `shared.ts` and a branch named `feature`.
No project database or remote belonging to the developer is used.

**A commit can include an unseen file.** With Source Control showing one
change to `shared.ts`, a second process restored it and created
`replacement.ts`. Seven seconds later the panel still listed only
`shared.ts`. Pressing **Commit all 1** committed only `replacement.ts`.
The opt-in test repeated the race immediately before the click in the
other repository. Git wrote to the chosen repository in both runs.

[The change list](../../src/renderer/components/SourceControlChanges.tsx)
reloads on branch, count or target changes. A replacement can leave all
three unchanged. [The daemon](../../archd-go/internal/api/checkout_commit.go)
rereads status but receives no description of what was reviewed.
[Commit all](../../archd-go/internal/gitworktree/commit.go) stages the live
directory. Refreshing the list alone leaves a race before the write.

**Branch maps can retain the previous branch's systems.** In
[the nested Git scenario](../../archd-go/internal/api/nested_branch_maps_test.go),
switching `web` removes `cart.go` from the index but leaves Cart on the
Floor. Git HEADs are tracked per repository while the branch map is keyed
to the enclosing root. A plain parent folder has no Git branch of its own.

| Surface | Observed | Proposed change |
|---|---|---|
| Setup | Distinct histories counted both files. Two independently initialized repos with identical initial commits counted one. [Setup](../../electron/scopeDefaults.ts) treats a shared first commit as a clone and can tuck the skipped folder under a collapsed parent. | Show discovered repositories, included state and exclusion reasons before indexing. Distinguish a linked worktree from a possible clone. |
| Project switcher | Lists other projects by name and path. With just Storefront open it offers no other projects. | Keep this behavior. Opening the parent folder gives one project and one map. |
| Floor | Two repository frames show branch labels. Both files are in Unsorted on the unmapped project, by design. The toolbar shows a single dirty dot. | Map the product across all included repositories. Apply the same level of detail to each. A system may span repositories. See the visibility decision above. |
| Code | The Files tree shows modified dots on ordinary folders. Opening API's change opened the correct content and disambiguated the tabs. Systems shows repository frames and Unsorted. | Preserve the folder tree and disambiguated filenames. Skip permanent Git badges in Files and Setup. |
| Source Control | The compact list shows both paths, statuses and branches. Opening a repo replaces that list. The selection survives opening a file. Separate drafts, staging, committing and switching worked. | Explore one list grouped by repository, with the selected group's commit controls inline. Name the destination on the commit action. If the reviewed files change, pause and keep the draft. |

## Reproduce

From a checkout with dependencies installed, build the daemon and desktop
and run the ordinary smoke tests. Set `AMBIO_E2E_SHOTS` to a directory for
captures. Both desktop regressions run by default.

```sh
npm run build:archd
npx electron-vite build
npx playwright test tests/e2e/multi-repo.spec.ts tests/e2e/branches.spec.ts tests/e2e/branch-maps.spec.ts --grep "real project keeps|Commit all refuses|folder of repositories|nested Source Control|long staged|nested recovery" --workers=1
npm run test:archd -- -count=1 -run "^Test(NestedRepositorySourceControlTargetsOneCheckout|AFolderOfRepositoriesListsEachOne|ABranchSwitchInsideOneOfSeveralRepositoriesIsNotCode|RepositoryFramesDoNotAssignFiles)$"
npm run test:archd -- -count=1 -run "^Test(GitReadinessNestedBranch|NestedMerge|NestedBranchRename|NestedAgentEdits|LongPathSelection|StaleCheckoutWrites|CommitScopeRefusesStagedFilesOutsideTheProject)"
```
