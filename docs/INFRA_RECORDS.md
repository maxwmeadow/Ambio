# Infrastructure records

An infrastructure record keeps the setup and decisions that a developer and an
agent need to work on a dependency together. A record belongs to an existing
Ambio infrastructure node. A developer can add a resource from Infrastructure,
or an agent can create it with `edit_infra`, before setting up the provider.
People and agents can read the same properties, plan them for an environment,
confirm what they set up and see earlier revisions.

## Properties and provenance

The server selects fields from the registry by project, role, subtype,
provider and service. The renderer and agent receive the same field keys and
types. A property has a workspace-wide value or a value scoped to a named
environment. An environment-specific value can coexist with the general one.
Values are free text, lists, names of environment variables, positive whole
numbers or booleans. Environment variable properties accept names by themselves.

| Profile | Questions it answers |
|---|---|
| Project | What is this for, who owns it, how is it set up, and what remains open? |
| Database | Which database and which data contracts does the project rely on? SQL uses schemas and constraints. Document databases use collections and validators. Key-value stores use lookup keys and expiry. Vector stores use namespaces, embedding model and dimensions. Time-series stores use measurements and retention. |
| Cache | What are the key patterns, when do they expire, and what invalidates them? |
| Object, file and block storage | Which buckets, shares or volumes are used, where do objects or mounts go, and what is kept? |
| Messaging and real-time | Which queues, subscriptions or channels exist? What do messages contain and how do they get delivered or replayed? |
| Search | What is indexed, what is the document shape, and how is the index refreshed? |
| Model services | Which models or deployments run, where are prompts and tools defined, and what is the fallback? |
| Auth and external APIs | Which clients, scopes, callbacks, operations or webhooks make up the integration? |
| Hosting | What is deployed, where is its source, and how is it built, launched and checked? |
| Observability and email | Where do signals or messages go, and where do the project and provider handle incidents or delivery failures? |
| Jobs and feature flags | When does code run, which conditions or variants affect it, and where is the handler or evaluation? |
| Secrets | What names or paths are referenced, and who manages access and rotation? |

Provider fields extend those profiles. Embedded, user and workspace service
definitions use the same optional `recordFields` catalog entries. Each entry
specifies a key, label and type. Shared Azure fields include tenant,
subscription, resource group and region. Azure App Service adds app, plan and
slot. Railway adds its project, service and root directory. MongoDB adds a
cluster to the database profile. Extend a profile when the property changes a
setup, deployment or debugging decision and its provenance can be presented.

A planned or confirmed property is a statement by its author. Confirmation
records the author's account of what was set up or decided for that scope.
Existing detection continues collecting source
evidence independently, so a finding in code can coexist with the plan.
Detection exposes local SQL declarations and selected AWS contracts with
evidence. Use names or references for credentials and secrets.

## First setup journey

1. Add Railway and MongoDB from Infrastructure. Give the records the project
   roles they represent. Agents can create the same resources with
   `edit_infra`.
2. Record the deployment source, startup command and required variable names
   for Railway. Record the database, collections, models, indexes and setup
   steps for MongoDB. Put provider-side questions on the affected resources.
3. Prepare the repository. Attach a file or reference to the associated
   property. Existing source detection can also update the detected contracts.
4. Complete the provider setup and confirm the scoped properties. Later,
   open Record history or request the history through `edit_infra` to see
   previous intent and who changed it.

## Agent access

Read a resource with `edit_infra {op:"record", id}`. The reply gives the
applicable field definitions and latest revisions. Write an item with the
field key, environment, revision, value, state and optional evidence.
A new property starts at revision 0. To clear a value, send its current
revision and state `removed`. Set `history: true` on a read to retrieve every
revision. `get_architecture` scope `infra` includes the current values next
to source evidence and code relationships.

## Next design decisions

- **First mapping and enrichment.** Decide when to show the properties Ambio
  can prefill and when to ask for context. Initial proposals, ordinary
  detection after source changes and on-demand enrichment are distinct entry
  points. The current detector keeps its existing schedule.
- **Sheets and work orders.** Carry these records on planned infrastructure,
  freeze the relevant fields with a dispatched order, and carry the user's and
  agent's decisions forward when the plan is matched with an existing node.
- **Relationships between resources.** Let a requirement such as
  `MONGODB_URI` point from a deployment to the database it uses without
  storing the value. Share provider account or project context across nodes.
- **Provider coverage.** Inventory the current catalog by capability, refine
  field shapes for the real setups people use, and test project-specific
  defaults and conflicts. Expose actionable differences between a plan and
  what source declares in Review Changes.
