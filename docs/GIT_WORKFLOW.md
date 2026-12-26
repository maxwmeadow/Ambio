# Git, natively (design)

Status: **direction decided 2026-10-28** (DECISIONS §1, "Ambio handles Git
natively"). Stage 1 is being built; the questions under *Open questions* need
Max's answers before the stage that depends on them. Builds on
[GIT_AND_PROJECT_SHAPES.md](GIT_AND_PROJECT_SHAPES.md), which stays the source
for what a project, a checkout and an overlay are.

## Why

Ambio already knows more about a branch than any Git tool: what it changes in
the architecture, which systems two branches both touch, which agent is
working where. But the moment you want to *do* something with a branch -
bring in what a teammate pushed, commit what an agent built, merge two
branches - you leave for a terminal or an editor. That breaks the loop Ambio
exists to keep: you, your agents and the map, all looking at the same thing.

The goal is that the everyday Git a developer does happens in Ambio, feels
calm, and shows its meaning on the map: not "14 files changed" but "this
pull makes Api depend on Storage".

## Principles

1. **Say where you stand in words.** "3 to pull from origin/main · 1 to push",
   "Up to date · checked 2 min ago", "No upstream yet". Counts without a
   direction or a remote are not an answer.
2. **One obvious next action.** The branch popover leads with the action the
   state calls for (Pull, Push, Publish, Check for updates) and keeps the rest
   secondary.
3. **Git only when asked.** Nothing runs in the background except reading
   status and, when the popover opens, a fetch (which changes only
   remote-tracking refs, never your files or branches). Fetches prune, so a
   branch deleted on the remote leaves the branch list and its local branch
   shows as gone from the remote.
4. **Never destructive by surprise.** Fast-forward pulls only until merge
   lands. No force push, no reset, no rebase, no branch deletion without a
   confirmation of its own that names what is lost.
5. **Git's refusal is the answer, in plain words.** When Git says no
   (diverged branches, local changes in the way, a rejected push, a sign-in
   failure) Ambio says why and what to do, and never works around it.
6. **Meaning shows on the map.** Every Git change that moves code is
   reviewable as architecture: pulls already journal as one "Pulled N
   commits" entry; merges and commits get the same treatment.
7. **Bidirectional.** What a person can do here, an agent can ask for through
   MCP and a person can hand to an agent (PRODUCT.md §1).

## The branch popover

Git's usual symbols carry the meaning (`GitIcon.tsx`, drawn like the rest of
Ambio's icons): ↓ pull, ↑ push, a cloud for the remote, a fork for a branch.

For a parent folder of repositories, expand the repository you want to work
in. Select a sibling row directly or collapse the expanded row. Its branch
button opens the branch picker. Review, reveal folder and editor actions
remain in the title bar, along with refresh when a remote is available.
The message and commit button sit above the file list, and the destination
includes the repository and branch. Staged and unstaged files scroll together
with their section headings pinned. Scrolling files leaves the draft, branch
selector and remote controls in place. Drafts stay with their own branch.

It is drawn as a source control panel in the sheet rail's manner (Max,
2026-11-10: the rail is the reference look): a dark *Source control* title
bar, small-caps section labels with a rule and a count, and rail rows.

1. **Title bar:** the branch (a nested repository, a review and a folder
   without Git say Source control instead), with ↻ Check for updates (spins while
   fetching), Reveal folder and Open in editor as icon buttons on the right.
   Open in editor brings Ambio's Code workspace forward with its open tabs
   and project explorer.
2. **The branch is the switcher.** The branch name in the title bar has
   a ▾ and opens the branch list in place under it (see *Switching branches*);
   the same button closes it. The title bar also shows **Up to date** when the
   branch matches its upstream and the last check succeeded.
3. **Commit**, when there are changes: a message box grows with typed and
   wrapped text from two lines to six, then scrolls. Ctrl+Enter (⌘Enter on
   Mac) commits. **✓ Commit N** commits what's staged, and
   **Commit all N** appears when nothing is staged.
4. **The one sync action**, a button with its symbol, beside Commit while
   there are changes (secondary) and full width on its own (primary):
   **↓ Pull N commits**, **↑ Push N commits** or **Publish to origin**. When
   there is an action, the button is the status; an icon and headline appear
   only when it needs explaining: ⚠ Diverged (needs a merge, so no button),
   Not published yet, No remote.
5. **Staged changes** and **Changes:** a row per file with its name, folder,
   and Git's letter (M, A, D, R, U, ! for a conflict). A file's tooltip
   includes its system on the map when available. Clicking an indexed file
   opens it in Ambio's editor. Stage (+), Unstage (-), and Discard show on
   hover or keyboard focus. Discard asks first and says when a file was never
   committed and cannot be brought back. Each section has Stage all or
   Unstage all.
6. **Remote:** the upstream (`origin/main`) and when it was last checked. The
   action above already says how many commits there are to pull or push.
7. **Agents working in this checkout.**
8. **Worktrees**, only when there are any: name, its agent, one quiet note (the
   code files its branch changes, else what is uncommitted; the tooltip has the rest) and a row of
   icon buttons that brightens while the row is hovered or focused (show on the Floor, review, apply,
   discard, folder, external editor), each named in its tooltip. Discard asks inline
   before anything is removed.

Every icon button names itself in a label shown on hover and on keyboard
focus, with a short hint where the name alone is not enough.

Labels that mean nothing with one checkout (a count badge, "on the Floor",
"primary", a subtitle) are not shown. "Review this branch" is not offered for
the Floor's own branch, where it would compare the branch with itself.

## Switching branches

The list opens under the header, where the branch name was clicked, and
replaces the panel until it is closed by the same button, Escape, or a choice.

- **Find or create.** The field beside the branch name narrows the list as
  you type. A new name offers *Create branch `name` from `current`* (spaces
  become dashes); it is started where the Floor is and the Floor switches to
  it. Enter picks the only match, or creates when nothing matches.
- **One row per local branch**, the Floor's first and the rest most recently
  committed first: the name, where it is (on the Floor, in a worktree), how it
  stands against its upstream (↓/↑ counts, not published, gone from the
  remote), and when it was last committed with the commit's subject.
- **Then one row per branch only on a remote**, such as a branch pushed from
  another computer or opened on GitHub: its name without the remote, *on
  origin*, and its last commit. A name on several remotes is listed once.
  A fetch that finishes while the list is open lists the branches again.
- **The row is the switch.** Clicking it switches the Floor to that branch, or
  for a branch open in another worktree shows that checkout instead (Git keeps
  a branch in one worktree at a time). A branch only on a remote is checked
  out first as a local branch tracking it (`git switch --track`). Switching and creating are refused with
  uncommitted changes (DECISIONS 2026-10-20). Errors appear below the search
  field and stay visible as the results scroll.
- **Each row's own actions**, quiet until the row is hovered or focused: Copy
  name; for a worktree's branch, Review this branch and Reveal folder; for any
  other local branch, Delete branch…, which asks inline and uses `git branch -d`, so
  Git refuses a branch whose commits are on no other branch and Ambio says so
  rather than forcing.

In a folder of repositories, expand a repository to work on its branch.
Changes, staging, commits, sync and branch actions apply to that repository.
The commit draft follows the selected repository and branch. Collapse
the row or open another repository to switch without changing the Floor.
Open a linked worktree's branch review from its row to compare it with
the repository's current checkout. Submodule rows show the checkout and
local changes with Git edits disabled.

If a repository moves within the project, Ambio follows the existing
checkout when the local Git directories still identify it. A missing or
replaced checkout shows **Review checkout** in Source Control. Restore
the original folder or review a destination and confirm **Reconnect map**
only if it belongs to the same repository. The saved map stays in place
while Ambio waits. Reconnecting changes Ambio's local records and leaves
Git files and commits alone.

## Stages

### Stage 1 - sync (building)

- `POST /api/checkouts/sync {workspaceId, action}` with `fetch`, `pull`,
  `push`, `publish`, on the Floor's checkout. One Git network operation per
  repository at a time.
- Git runs with no terminal to prompt on (`GIT_TERMINAL_PROMPT=0`) and a time
  limit, so a missing credential is a clear error rather than a hang. Saved
  credentials (keychain, credential manager, ssh-agent) work as they do in a
  terminal.
- Pull fetches the upstream, checks the destination and local HEAD again,
  then fast-forwards to the verified commit. It never auto-stashes.
- Push sends only the reviewed commit to the tracked branch. Ambio refuses
  separate push destinations and multiple push URLs. Use Git directly
  for these configurations. Publish sends the commit to the selected
  remote, then links the local branch after Git confirms the push.
- A failed remote command marks the remote status unverified. Check for
  updates retries it. While the status is unknown, Source Control hides
  cached upstream counts and actions. Each worktree has its own fetch time.
  An empty `FETCH_HEAD` gives no evidence of a successful check.
- Desktop includes the displayed branch and commit in `expected` on switch,
  create, pull, push and publish. A mismatch pauses the action before Git
  starts. Remote writes and pulls also check the upstream and remote
  addresses. A remote operation can still race a later external change.
  If a push is unconfirmed, check the branch on the remote before retrying.
  The remote may have accepted it even if the response never arrived.
- Branches: `GET /api/checkouts/branches` lists each local branch with its
  upstream, ahead/behind, last commit and the checkout it is open in;
  `POST /api/checkouts/switch {create}` creates one at the Floor's HEAD;
  `POST /api/checkouts/branches/delete` deletes one safely.

### Stage 2 - commit (building)

- `GET /api/checkouts/changes` returns the current branch, changed paths
  relative to the selected folder and a revision. Desktop supplies that
  revision with stage, unstage, discard and commit. After a terminal switch
  the new list must match the branch shown beside the draft.
- Stage and Commit all prepare only the selected changes in a private
  index. Commit with staged files leaves unstaged edits alone. Git runs
  the repository's hooks and signing with a two-minute command limit.
  A hook can still edit files or change what it stages.
- Discard restores a tracked file from the index or removes an untracked
  file after confirmation. It refuses a staged-only change. Resolve conflicts
  and finish or abort pending Git operations in Git before writing here.
- The popover lists each changed file and names its system in the tooltip.
- Still to do: staging a whole system at once and marking changed files by
  system on the map; the conversation's agent drafting the message from the
  diff and the architectural summary; the commit journalled as one entry,
  reviewable as claims like a pull; agents committing through MCP.

#### Interrupted writes

When Source Control shows **Review Git operation**, open it to see the
affected checkout. Review the action in Git and compare any saved files
before continuing. Choose **Check again** after resolving a stale lock.
Resuming clears Ambio's recovery record and restarts indexing. It leaves
your working files, staging, backups and Git history alone.

If the recovery record itself is unreadable, Ambio cannot verify the
operation. Review Git history, staging and any originals as described
below. Keep a copy of `ambio-pending-write.json` outside the Git directory
and move the damaged record aside only after verifying the checkout.

If Ambio pauses a commit, check the branch, staged files and latest edits.
The draft stays with its original branch. If Git may have committed before
an interruption, inspect `git log -1`, `git status` and `git diff --cached`
before retrying. A commit and publication of its final index are separate
steps. Retrying blindly can create another commit.

If a new save occupies a file during discard, Ambio leaves the save in
place and reports the location of any original it could not restore.
After a hard stop, `git rev-parse --absolute-git-dir` identifies the
checkout's own Git directory. Look there for `ambio-discard-*/original/`
and compare its project-relative files with the working copy. Keep both
until you have verified which edits to keep. Ambio leaves existing Git
locks alone. Check that no Git operation is running before investigating
a leftover lock.

### Stage 3 - merge, with the map

Meaning is project-wide (GIT_AND_PROJECT_SHAPES rule 1), so two branches never
carry two maps. What diverges is the **code** (which moves files between
systems and adds dependencies) and the **map edits made on a branch** (a
sheet, a moved file, a new or renamed system, a relationship an agent drew).
A merge in Ambio:

1. **Previews** the result as architecture before touching anything, from
   the branch review and the collision marks: "merging feature makes Api
   depend on Storage; both branches changed Billing".
2. **Merges** when Git can do it cleanly, and journals the merge as one
   reviewable entry.
3. **Shows each conflict on the systems it hits**, and offers three ways
   through it:
   - resolve here, side by side;
   - open it in the editor;
   - **hand it to an agent** as a work order whose result comes back to
     Review like any Build.
4. Treats **map edits that disagree** the same way: a file moved to different
   systems on each branch, a system renamed two ways, a relationship drawn on
   one branch and removed on the other. Pick one, keep both where that makes
   sense, or send it to an agent.
5. Can always be **abandoned** (`git merge --abort`) until it is committed.

### Stage 4 - pull requests

Open a pull request from a branch, its description written from the
architectural diff; see review state and checks on the branch's row.

### Stage 5 - agents

MCP gets the same operations (`op` values on an existing tool, per
MCP_SURFACE.md), each one the person can see and, for anything that writes,
approve. An agent can be handed a conflict, a failing pull or a commit to
write.

## Open questions

- **Q1. Fetch on open, or also on a timer?** Recommendation: on open and on
  demand only (principle 3). A timer means network traffic and possible
  credential prompts nobody asked for.
- **Q2. What may an agent resolve without asking, in a merge?**
  Recommendation: nothing in stage 3; every resolution an agent proposes is
  reviewed like a Build. Revisit once there is a record of how good the
  resolutions are.
- **Q3. Map edits on a branch: where do they live?** Answered 2026-11-24
  (DECISIONS): each branch has its own map, a layer of authored edits over
  the map of the branch it was cut from, and stage 3 merges the layers with
  the code. Work: the *Branch maps* items in WORK.md.
- **Q4. Pull when diverged:** offer merge (stage 3) or rebase too?
  Recommendation: merge only at first; rebase rewrites history and needs its
  own confirmation and explanation.
