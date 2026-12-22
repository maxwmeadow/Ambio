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
