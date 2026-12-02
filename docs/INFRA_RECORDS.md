# Infrastructure profiles

A profile is what is worth knowing about one piece of infrastructure while
developing: what a database holds, what a host runs and which variables it
needs, what a queue carries. A developer and an agent read and fill the same
profile, and detection adds what it finds in the code. A profile describes
what the project plans and understands. It does not claim to know what is
deployed.

A resource can have a profile before it exists at the provider. Add it from
Infrastructure, or have an agent create it with `edit_infra`, then fill in the
plan and use it to do the setup.

## Layers

A profile is composed, so that every service gets a useful one without being
written by hand.

| Layer | What it holds | Example | Where it is defined |
|---|---|---|---|
| Every resource | What it is for, owner, environments, where to manage it, setup steps, open questions | | `resourceSettings` in `internal/registry/infra_profile.go` |
| Type | What every resource of a category shares | Every host has services, functions, variables to set and domains | `typeProfiles` |
| Narrower type | What a subtype adds | Every SQL database has tables with columns, keys and indexes | `subtypeProfiles`, keyed `category/subtype` |
| Provider | What a provider asks of everything on it | Azure tenant, subscription and resource group; Cloudflare binding name | `providerSettings` |
| Service | What one service alone has | A DynamoDB table's partition key; Railway's restart policy | `recordFields`, `itemFields` and `itemNames` on the catalog entry (`internal/registry/services/*.json`) |

Add to the lowest layer that is true for everything in it. A field belongs in
a profile when it changes a setup, deployment or debugging decision.

A user or workspace service definition can carry the same three catalog keys.
`itemNames` renames a section for a service that calls the same thing
differently: DynamoDB is a document database whose collections are tables.

## Sections and settings

A profile has two kinds of content.

**Sections** list items of one kind: the tables of a database, the variables
of a host. Each item has a name and typed attributes. Items are rows of
`infra_contents`, the same rows detection writes, so a detected table and a
planned table are one thing. An item's `detail` holds its attributes, and
`detail._by` maps each attribute a person or agent wrote to who wrote it.
An attribute absent from `_by` came from the code.

Writes merge by attribute (`mergeDetail` in `internal/db/infra_contracts.go`):

- A person or agent changes only the attributes they send. Null clears one.
- Detection replaces what detection found and leaves authored attributes
  alone.
- An item a person or agent has written stays when detection stops finding it.

**Settings** are single values about the resource as a whole. They are rows of
`infra_record_entries`: scoped to all environments or one named environment,
marked planned or confirmed, attributed, and kept with their history. A write
supplies the revision it read; a stale write is refused so one author cannot
silently overwrite the other.

Values are text, a list, environment variable names, a positive whole number
or a boolean. Record the names of variables and secrets, never their values.

## In the app

Infrastructure Properties shows the profile in order: the type's sections,
then Settings (type), Provider (provider and service) and About (every
resource). Rows open to show attributes and who wrote each. Settings nobody
has recorded appear as tags under "Not recorded"; the list folds when it is
long. The panel is specified in
[the canvas contract](CANVAS_BEHAVIOR_CONTRACT.md).

## For agents

- `edit_infra {op:"record", id}` returns the profile: `sections`, `fields`
  (settings), `entries` (recorded settings) and `items` (what is recorded in
  each section, with `detail._by`). Add `history: true` for every revision.
- `edit_infra {op:"contents", id, items:[{kind, name, detail:{attribute: value}}]}`
  writes items.
- `edit_infra {op:"record", id, items:[{field, value, revision, state, environment?}]}`
  writes settings. Revision 0 is a new value; state `removed` clears one.
- `get_architecture` scope `infra` lists recorded settings and authored item
  attributes beside the code relationships.

The MCP instructions tell an agent to fill the profile when it adds
infrastructure or learns something about it, and to read what the person wrote
before changing it.

## Open

- **When an agent fills a profile.** It is instructed to, but nothing asks for
  it at first mapping or offers "fill this in" from the panel. Needs a
  decision (`infra-record-enrichment` in WORK.md).
- **Variables that point at resources.** A host variable's "Points to" is
  text. It should link to the infrastructure node it refers to.
- **Full schemas from detection.** SQL detection records column names without
  types.
- **Sheets and work orders.** Planned infrastructure on a sheet does not carry
  a profile yet.
- **Shared provider context.** Two resources in one AWS account each record
  the account.
