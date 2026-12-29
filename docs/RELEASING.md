# Releasing Ambio

The release workflow (`.github/workflows/release.yml`) builds every platform
from a `v*` tag into one **draft** GitHub Release. Nothing reaches users until
you publish that draft by hand; installed copies are offered the update once
it is published.

## Version numbers

A version is three separate counters, `0.MILESTONE.RELEASE`, not a decimal:
0.2.10 comes after 0.2.9, and 0.2.57 is no nearer to 1.0 than 0.2.1 is.
Nothing rolls over, so 0.9 is followed by 0.10.

| Part | Goes up when | Who decides |
|---|---|---|
| Last (0.2.**10**) | Every ordinary release: fixes, polish and new features alike. There is no limit. | Whoever makes the release |
| Middle (0.**3**.0) | A milestone Max named in advance is finished: one big thing that changes what Ambio is for people. Never for a pile of small changes, or because the last number is high. | Max |
| First (**1**.0.0) | Max declares it, against a checklist written beforehand. It never follows from 0.9. | Max |

When unsure, raise the last number. An agent never raises the middle or first
number on its own.

Releases are batched: about one a week, holding whatever is ready. One goes
out sooner only when the installed app loses work, will not open, or cannot
run an agent, or when Max asks. Everything else waits in `[Unreleased]`.

The phone app has its own version, which follows the same rules. Its
TestFlight build number goes up with every upload and means nothing more.

## Before the tag

1. **main is green.** The `ci` workflow passes on Linux, macOS and Windows,
   and the `e2e` job passes (Playwright and the MCP end-to-end suite).
2. **CHANGELOG.** Rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` and
   start a new empty `## [Unreleased]` above it. That section is shown in the
   app as What's New after updating (`releaseNotes` in `electron/main.ts`),
   so read it as a user would: what changed for them, not how. Group it under
   `### ` headings, each entry a short bold title and one line, as the top of
   CHANGELOG.md says; anything else falls back to plain Markdown.
3. **Version.** Pick it by *Version numbers* above. Set `"version"` in `package.json` to `X.Y.Z` (and run
   `npm install` so `package-lock.json` agrees). The workflow refuses a tag
   that does not match: the updater compares this version, so a mismatch
   would publish an update nobody is offered.
4. **Schema.** If `db.SchemaVersion` changed since the last release, check
   that `archd-go/internal/db/testdata/schemagen` has a fixture for every
   version left behind, and that the upgrade test passes. Users open their
   maps with the new version; there is no downgrade.
5. **Notices.** `node scripts/third-party-notices.mjs --check` passes (CI runs
   it on Linux). A new dependency must have a license the check accepts, or be approved by
   name in `APPROVED` with the reason.
6. **Commit** the version and CHANGELOG as `Release X.Y.Z`.

## Tag and build

```bash
git tag vX.Y.Z
git push origin vX.Y.Z
```

The workflow packages linux-x64, macos-arm64, macos-x64 and windows-x64, then
merges the two macOS update manifests into one `latest-mac.yml`. A manual run
(`workflow_dispatch`) builds the same artifacts without publishing, for a dry
run.

`npm run package -- --dir --publish never` produces an unpacked bundle for
local inspection. Check that `app.asar` contains the compiled app and its
runtime dependencies. Check the external `adapters/` and `agent/` resources
and look for stray checkout files or duplicate OpenCode binaries in the archive.
For local content inspection on Windows without symlink privileges, add
`--config.win.signAndEditExecutable=false`.

## Review the draft

- Every platform's installer is attached, plus `latest.yml`,
  `latest-linux.yml` and a single merged `latest-mac.yml`.
- The release notes are the CHANGELOG section for this version.
- Until signing exists (`mac-signing`, `windows-signing` in WORK.md), the
  notes say how to open an unsigned build on macOS and Windows.

## Smoke test per OS (before publishing)

Install the draft's artifact on each OS you can reach, then:

1. The launcher opens; What's New shows this version's notes.
2. Open a real project: indexing finishes, the Floor draws, a file opens in
   the editor.
3. Connect an agent (Agent → Connect an Agent…), then from the agent call
   `get_architecture` and see it in Message agent, as a step of that agent's
   work outside Ambio.
4. Draw a planned system on a sheet, send it, and see the work order in the
   Agent inbox.
5. Quit and reopen: the project and its layout come back.
6. On a machine with the previous version installed, check that it offers
   this update after the draft is published.

## Publish

Publish the draft. Then:

- Watch Help → Report a Bug issues for a day.
- If something is badly wrong, unpublish (mark as draft again) to stop the
  update being offered; installed copies keep what they have. Fix forward
  with `X.Y.Z+1`; never retag a version that was published.
