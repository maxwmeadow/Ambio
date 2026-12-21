# Phase 4 | Multiple repositories in one Ambio project

Windows desktop audit, 2026-12-20. Product code at `11998d9e`. Cloud sync
remains on hold. These are observations and a proposed design.

## What actually happened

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
[the nested Git scenario](../../archd-go/internal/api/git_readiness_test.go),
switching `web` removes `cart.go` from the index but leaves Cart on the
Floor. Git HEADs are tracked per repository while the branch map is keyed
to the enclosing root. A plain parent folder has no Git branch of its own.

| Surface | Observed | Proposed change |
|---|---|---|
| Setup | Distinct histories counted both files. Two independently initialized repos with identical initial commits counted one. [Setup](../../electron/scopeDefaults.ts) treats a shared first commit as a clone and can tuck the skipped folder under a collapsed parent. | Show discovered repositories, included state and exclusion reasons before indexing. Distinguish a linked worktree from a possible clone. |
| Project switcher | Lists other projects by name and path. With just Storefront open it offers no other projects. | Keep this behavior. Opening the parent folder gives one project and one map. |
| Floor | Two repository frames show branch labels. Both files are in Unsorted on the unmapped project, by design. The toolbar shows a single dirty dot. | Map the product across all included repositories. Apply the same level of detail to each. A system may span repositories. See the open decision below. |
| Code | The Files tree shows modified dots on ordinary folders. Opening API's change opened the correct content and disambiguated the tabs. Systems shows repository frames and Unsorted. | Preserve the folder tree and disambiguated filenames. Skip permanent Git badges in Files and Setup. |
| Source Control | The compact list shows both paths, statuses and branches. Opening a repo replaces that list. The selection survives opening a file. Separate drafts, staging, committing and switching worked. | Explore one list grouped by repository, with the selected group's commit controls inline. Name the destination on the commit action. If the reviewed files change, pause and keep the draft. |

### Proposed map behavior

Map a feature by tracing its UI, API and implementation across the project.
Group by responsibility at comparable depth. Check for an entire frontend or
backend buried under one broad heading while its peer gets detailed systems.
Preserve explicit human grouping and verify real connections before drawing
edges. Hiding automatic frames alone cannot change an authored hierarchy.

Open decision under [the 2026-12-01 rule](../DECISIONS.md): whether to hide
empty automatic frames on the default Floor. An optional Git view could
highlight the files and systems affected by a branch switch without moving
anything. A shared system would show both owners. Preserve existing layouts,
references and intentionally nested content.

The [daemon tests](../../archd-go/internal/api/checkout_journal_test.go)
also passed for discovery, the journal, a local bare remote, rejecting a
dirty switch, discard, branch review, restart and linked worktree listing.
They do not establish hosted authentication, live multi-repo agent runs,
submodule write safety or linked checkout focus. The real desktop test opens
setup, then reopens a registered file through the editor. It does not finish
the agent onboarding flow. The fixture has no authored architecture.

## Proposed delivery order

1. **Protect the reviewed change.** Send a revision with the exact project,
   repo, checkout, ref, tip, index and working changes the action depends on.
   Validate under the checkout write lock. Commit only the reviewed contents.
   If stale, leave the index, files and HEAD alone, preserve the draft,
   refresh and ask for review. Test equal counts, same-path content changes,
   external staging and external branch changes. Cover discard separately.
2. **Separate branch maps.** Use repository identity plus branch lifetime
   within the project. Qualify paths at the Git boundary. Preserve a project
   layer for shared systems and layout. Keep repository-local placements on
   that repository's branch. Switching web must leave API, shared work and
   the user's camera intact. Round-trip through restart, undo, agent edits
   and externally switched worktrees. Preserve ambiguous old edits for review.
3. **Keep Git actions local.** Selecting a group in Source Control scopes
   Git actions. It leaves the active project, Floor and branches unchanged.
   Test deep paths, repeated folder names, collapsed views and narrow windows.
4. **Exercise mixed setups.** Verify linked worktrees, submodule pins, plain
   files beside repos, same-history forks and multiple local remotes.
   Test Windows, macOS and Linux before treating this as ready for sync.

Open design question: when one system contains files from two repositories,
should renaming it change the shared project? The proposed default keeps
shared names and layout project-wide, with branch-local file assignments.
A change in ownership must be explicit and visible to both humans and agents.

## Reproduce

From a checkout with dependencies installed, build the daemon and desktop
and run the ordinary smoke tests. Set `AMBIO_E2E_SHOTS` to a directory for
captures. For the known commit failure, set `AMBIO_GIT_READINESS=1` and run
the multi-repo spec again. The opt-in test expects a refusal and unchanged HEAD.

```sh
npm run build:archd
npx electron-vite build
npx playwright test tests/e2e/multi-repo.spec.ts tests/e2e/branches.spec.ts --grep "real project keeps|Commit all refuses|folder of repositories|nested Source Control" --workers=1
npm run test:archd -- -count=1 -run "^Test(NestedRepositorySourceControlTargetsOneCheckout|AFolderOfRepositoriesListsEachOne|ABranchSwitchInsideOneOfSeveralRepositoriesIsNotCode|RepositoryFramesDoNotAssignFiles)$"
npm run test:archd -- -count=1 -tags=gitreadiness -run "^TestGitReadinessNestedBranch$"
```
