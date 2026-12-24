# Infrastructure-aware project mapping

Proposed implementation, 2026-11-13. Slices 1 to 4 were built on 2026-11-13 in a
simpler form (see *As built*); slice 5 is `infra-hosting-both-ways` in
[WORK.md](../WORK.md).

## As built

- The attempt does not record a detection generation. Creating it waits for
  the workspace's root sync, which runs detection before the snapshot, and
  Finish Review re-checks each host.
- Placements are a `host` on top-level draft systems, by id or name, kept as
  `host_ref_id` on the proposed system. Nested systems run where their parent
  does.
- Review draws the chosen hosts and the platforms running them as frames.
  Dropping a system into or out of a frame changes its host. It has no
  separate confirm or dismiss for hosts: a host holding an approved system is
  confirmed with the platforms that run it, and the rest stay proposed in the
  infrastructure sidebar.
- Approving a system records the deployment and saves it inside its host's
  frame (2026-12-23; the Floor's hosting pass used to place it after Finish
  Review, and could fill the host by folder first). Folder-based claims apply on the Floor but not in review.

## Outcome

When someone maps a project, Ambio finishes infrastructure detection on the
indexed checkout before starting the mapping agent. The agent uses deployment
evidence to propose systems and where they run. Setup review shows both in
the same preview. The first Floor opens with the approved systems, hosts,
and geometry already in place.

Kohl's is the acceptance example. Its Compose file builds
`kohls-rewards-frontend` and `backend` separately. The agent can group the
promotion authoring UI and the backend workflow under their respective Docker
frames, with the relationship between them visible across the two. If the
user dismisses the frontend host, the approved frontend systems still appear
on the Floor.

## Current flow

| Stage | Current behavior | Required change |
| --- | --- | --- |
| Index and detection | `launchRootSync` indexes source, makes detection evidence available, runs `detectInfra`, then broadcasts the canvas snapshot. Detection logs failures and retains the previous findings. | Expose the first completed detection result for the exact indexed checkout and source scope selected for mapping. |
| Mapping launch | `MapWithAgent.tsx` builds a common brief. Managed CLI and Ambio chat enter through a durable mapping attempt and receive a scoped credential. | Record the detection generation the attempt starts from and serve the current deployment evidence through the common brief and scoped read API. |
| Mapping draft | The scoped `edit_systems` draft stores systems, membership, notes, and hierarchy. Submission seals the attempt and stops the agent. | Add reviewable hosting placements to that draft and carry them into the submitted revision. |
| Setup review | `ProjectReviewScreen` shows the pinned proposal. `ProposalReviewCanvas` adapts proposed systems, files, and geometry to `AmbioCanvas`. Individual system approval can materialize systems before Finish Review. | Preview detected hosts and proposed placement in the same canvas. Make infrastructure decisions and placement edits durable in review. |
| First Floor | Finalization approves remaining systems and installs the resulting snapshot. Separately, confirmed hosting frames on the Floor can collect systems using path and entry-point evidence. | Save the reviewed hosting decisions, links, and geometry during finalization, before installing the Floor snapshot. |

## Model and first-release scope

- **Ownership.** Each file retains one semantic home. The agent draws systems
  around responsibilities and uses independently deployed frontends, APIs,
  and workers as boundaries where the evidence supports a split. A deployable
  unit can contain several related systems.
- **Deployment.** Keep proposed hosting as a separate relationship from
  system ownership. A system can have several evidence-backed deployment
  relationships and one visual parent. A Docker image inside Kubernetes is
  a chain of hosting frames. A shared library used by several deployments can
  stay at repository scope with links to the deployments that include it.
- **Evidence.** Distinguish source included in a build, a runtime entry
  point, and a host-to-host relationship. Record which manifest, workflow,
  image reference, or analyzed source supports each. An environment indicator
  is included when supported by the evidence. A Compose build alone can
  establish a local Docker target.
- **Uncertainty.** Source scopes, unresolved evidence, and competing targets
  stay visible in review. Leave deployment placement unset when the evidence
  cannot support a primary home. A known external service or host can be
  confirmed independently of placement.
- **Entry point.** Start with new onboarding mapping attempts. Existing
  projects can use the workflow when they explicitly remap. Independent
  Local and Production views, general deployment discovery, and bulk
  repartitioning of existing maps are separate work.

## 1. Gate mapping on detection for the selected checkout

**Daemon.** Extend the root sync result with detection readiness keyed to
workspace, root, and the completed indexing generation. Include enough
checkout and source-scope identity to catch branch switches, changed
exclusions, and re-indexes during launch. Reuse the serialized detector run
that follows indexing. Publish readiness only after detection has persisted
its findings. Represent running, complete with findings, complete with zero
findings, and failed. A previously successful result can remain visible with
its generation attached.

**Setup.** While the selected checkout is preparing, show the index and
detection stages on the existing setup screen. On failure, offer Retry for
the relevant checkout. Check readiness when the daemon creates the mapping
attempt as well as in the UI, so a branch or scope change between the button
press and the request cannot launch with stale evidence. Resolve an explicit
root for secondary checkouts. For a workspace with several repositories, bind
each included repository's evidence to the corresponding indexed root and
preserve its repository frame.

**Evidence the attempt uses.** Detection is deterministic and finishes
within about a second of indexing, so the first release does not freeze a
copy of the evidence. The attempt records the detection generation it
started from; the brief and the scoped read serve the current host IDs,
instance keys, source paths and entry points (no credentials or environment
values). Placements reference hosts by ID. At Finish Review the daemon
re-checks each referenced host: a host that no longer exists, or one whose
source paths changed since the recorded generation, marks its placements as
needing review instead of being swapped for a newer host with the same name.
Detecting finer-grained drift (a file moving across a proposed scope during
review) is later work.

## 2. Add deployment context to the existing mapping contract

**Common brief.** Build a compact per-repository summary in the shared
managed mapping path. Show the detected hosts, source boundaries, and notable
entry points. Make the complete snapshot available via an attempt-scoped
`get_architecture` infrastructure read, with paging or filters for large
projects. Keep the same context for managed CLI, Ambio chat, and Continue
Mapping. Use the durable attempt and its existing credential to enforce
scope. Both the summary and the detailed read come from the same detection
generation, recorded on the attempt.

**Agent instructions.** Identify deployment units and shared code from
evidence, then group files by responsibility within each deployable unit.
Keep meaningful connections across hosts. Require the agent to account for
every indexed source file using the existing coverage contract. Ask it to
cite the input supporting each proposed hosting placement and flag uncertain
or multi-target cases in its notes.

**Draft and API.** Extend the existing `edit_systems` mapping operations
for incremental chunks and small direct proposals. A placement references a
draft system key, a detected host's ID, and supporting evidence.
Distinguish a primary visual parent from additional evidenced relationships.
Store host-to-host nesting separately so a Docker frame can be added once
and referenced by several systems. Keep the previous mapping payload valid
when these fields are absent.

**MCP surface budget.** The core tool schema sits at its budget
([MCP_SURFACE.md](MCP_SURFACE.md); one word over failed the budget test on
2026-11-13). Placements go in as optional fields of the existing chunk and
proposal payloads, described once, with no new tool or op. Budget a token
cost for them before writing the schema, and trim elsewhere if they do not fit.

Validate references, same-repository scope, system existence, host category,
duplicate entries, containment cycles, and one visual parent per frame.
Report cross-host membership conflicts for review with the relevant source
scopes. Allow shared code and uncertain evidence to be represented without
invalidating complete source coverage. Use the same validation for chunks,
direct proposals, and final submission. Submission remains the final
agent action and seals the complete draft as one revision.

## 3. Review systems and hosting on the same canvas

**Projection.** Extend the proposal preview adapter with pending hosting
frames, relationships, and saved review geometry. Use the shared Floor
layout, drag, resize, and Tidy Layout path for systems and hosting frames.
Keep existing system ownership while moving systems across hosting frames
in review. Treat a repository frame as the outer boundary for its deployment
frames where it exists.

**Review actions.** Selecting a host shows its evidence, the systems
proposed inside it, and any ambiguity that needs attention. The reviewer
can confirm or dismiss the infrastructure, edit a placement with the same
drag gesture used on the Floor, and approve or send back systems using
the existing controls. Show other detected services in the infrastructure
list of the same review. An undecided host can stay pending in the normal
infrastructure sidebar after setup. Finishing with undecided hosts should
show any resulting placement changes before the user commits the preview.

**Effects of decisions.**

| Review action | Result |
| --- | --- |
| Confirm a host | Keep its approved placements eligible for the Floor. System approval remains a separate decision. |
| Dismiss an outer host | Lift its surviving child hosts and systems to the nearest remaining visual parent. With no parent they go to repository scope or the Floor root. |
| Send back a system | Apply the existing system review behavior. Its hosting proposal is excluded with the system. Sibling systems and the host keep their decisions. |
| Move a system between hosts or out to the Floor | Save the revised review placement and its geometry. Maintain the system's file membership. |
| Reopen review | Restore the same submitted revision, decisions, placements, and geometry. |

Reparenting on dismissal uses the shared coordinate conversion and sibling
placement path. Preview the resulting geometry before finalization. Host
decisions and host placements use the review's durable state, including when
an individual system has already been approved and materialized.

## 4. Commit the reviewed Floor

Extend architecture proposal finalization to resolve the referenced host
IDs and proposed system keys to their live records, including systems
materialized by earlier individual decisions. In one daemon transaction,
apply the remaining system decisions, explicit infrastructure decisions,
approved placement, evidence-backed links, and the reviewed layout. Keep
visual placement in Floor layout rows and semantic hierarchy in systems
and memberships. Use the existing hosting-edge reconciliation semantics
without duplicating links. Apply the review baseline after the commit.

Recheck the proposal revision and affected host references under the write
lock. A conflict or validation failure leaves the reviewer on the same screen
with the relevant placement identified. Retrying a successful save must
return the same result without duplicate nodes or relationship records. Wait
for pending review layout writes before finalizing. Install the committed
snapshot before navigating. The Floor's automatic hosting inference already
treats a host with a saved layout row as placed (it collects systems only
until the Floor saves its row), so writing the reviewed layout rows for every
host in the same transaction is what stops the Floor from rearranging them,
including an intentional placement at repository scope or at the root.

## 5. Both directions after setup

Every artifact stays writable by the person and the agent (PRODUCT §1), and
setup is not the only time hosting changes: a new Dockerfile, a system that
moves to another service, a host confirmed later.

- **Agent to map.** Outside a mapping attempt, an agent can place a system in
  a confirmed host, move it to another host, or lift it out, through the
  existing `edit_infra` or `edit_systems` operations (an optional parent field
  on the system or layout write, not a new tool), journaled like any other
  agent edit and shown in Review Changes.
- **Person to agent.** Dragging a system into or out of a hosting frame on
  the Floor writes the same layout row and journal entry, so the next
  agent's `start_work` and `get_architecture` see where each system runs.
  `get_architecture` lists each host with the systems it holds.
- **Tracked as** WORK `infra-hosting-both-ways` until both directions have
  a test (MCP e2e for the agent, Playwright for the drag).

If new durable fields or tables are needed, bump the schema version and add
an upgrade fixture for the previous schema. Older proposals lacking
infrastructure evidence retain their existing review path. Keep the ordinary
Floor workflow for detecting and confirming later additions.

## Implementation slices

| Slice | Main entry points | Exit condition |
| --- | --- | --- |
| 1. Wait for evidence | `worktrees.go`, `infra.go`, `mapping_attempts.go`, `MapWithAgent.tsx` | An immediate Map click cannot outrun detection. Retry, zero findings, and changed source scope have distinct results. Both clients receive the same attempt-bound evidence. |
| 2. Save agent placements | Mapping attempt API and drafts, MCP `edit_systems`, shared mapping brief | Partial chunks can be resumed. A complete draft seals host placements and system ownership together. Invalid references are rejected by the daemon. |
| 3. Review hosted architecture | `ProjectReviewScreen.tsx`, `ProposalReviewCanvas.tsx`, proposal store and preview model | The preview opens with hosts and systems laid out. Confirm, dismiss, drag, reload, and individual system approval behave consistently. |
| 4. Open the reviewed Floor | Architecture proposal finalize API and transaction, Floor layout, hosting-edge reconciliation | First Floor and reload agree with the review on containment and geometry. Finalize retries and stale revisions have predictable results. |
| 5. Both directions | `edit_infra` / `edit_systems` parent field, Floor drag journal, `get_architecture` host listing | An agent can place and move systems between hosts after setup, and a person's drag reaches the next agent, each with a test. |

## Verification

- **Daemon and storage.** Cover delayed detection, failure with a previous
  good result, zero findings, branch or scope changes before launch, and
  multi-repository path isolation. Cover old proposal upgrades, unknown
  host references, cycles, conflicting targets, idempotent finalization,
  and rollback on a failed placement write.
- **Agent contract.** Extend the mapping completion harness for one managed
  client and Ambio chat. Both read the same evidence, build a draft in
  chunks, resume against the same evidence, and submit with the same
  terminal action. Check that no proposed host or placement leaks into the
  Floor before the relevant review decision is committed.
- **Electron journey.** Use a fixture with two Docker build contexts, a
  Kubernetes deployment of one image, source shared by both builds, and an
  uncertain host. Verify proposed frames before Finish Review, manual
  reparenting, dismissal of the outer host, and an unaffected note and
  sibling frame. Compare IDs, parentage, and bounds between the approved
  preview, first Floor, and reload. Check the committed deployment links
  and confirm the Floor needs no second arrangement.
- **Capstone check.** Run fresh setup on Kohl's, TechSmith, and DSLSV.
  Inspect the frontend/backend split, Azure's prebuilt frontend and Docker
  workloads, and the Helm-backed calculation service respectively. Record
  what the agent put on each host, what remained unresolved, and whether
  review corrected any placement. Use local deployment evidence for the
  check.

## Decisions to confirm before implementation

1. **Undecided infrastructure.** Proposed default is to keep it pending in
   the infrastructure sidebar after setup. Review should show the Floor it
   will open, including any systems lifted out of pending host frames.
2. **Multiple environments.** Proposed default is one primary visual home
   per system with links to other evidenced targets. The visual home follows
   the environment the map shows (WORK `infra-local-production`), not a fixed
   preference for production: INFRA.md's principles put local development
   first, and a Compose-only project has no production chain at all. Until
   that switch exists, a system with both local and production evidence uses
   the chain the reviewer picks, with the other offered as a link. Equally
   plausible targets stay open for the reviewer.
3. **Individual system approval.** Proposed default is to retain existing
   system approval behavior and delay applying reviewed host containment
   until Finish Review. All approved hosting changes then land together.
