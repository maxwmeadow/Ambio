/**
 * MCP tool consolidation.
 *
 * Ambio exposed 59 tools, whose schemas cost roughly 9,600 tokens on EVERY
 * request an agent makes, before it has read a line of code. That is both a
 * context tax and a selection problem: a model choosing between
 * `get_neighbors`, `get_family`, `get_node` and `get_systems_with_files` is
 * choosing between four spellings of one question.
 *
 * The rule applied here:
 *
 *   MERGE when the question is identical and only the selector varies.
 *   SPLIT when the question genuinely differs.
 *
 * So the twelve graph reads become one `get_architecture` with a `scope`,
 * while `search_symbols` and `get_call_path` stay separate - different
 * questions, different mental models, and each schema stays small. A single
 * polymorphic mega-tool would trade a token saving for a worse one, since a
 * giant discriminated union costs more schema than the tools it replaced.
 *
 * The consolidated tools route to the legacy handlers for those operations.
 * Only the consolidated tools are advertised.
 */

export interface RoutedCall {
  tool: string
  args: Record<string, any>
}

/** Reads: one question ("describe this part of the graph"), many selectors. */
const ARCHITECTURE_SCOPES: Record<string, string> = {
  outline: 'map_outline',
  overview: 'map_outline',
  find: 'map_find',
  system: 'map_system',
  unclassified: 'get_unclassified_files',
  system_files: 'get_system_files',
  systems: 'get_systems_with_files',
  files: 'get_raw_files',
  node: 'get_node',
  neighbors: 'get_neighbors',
  family: 'get_family',
  cross_dependencies: 'map_cross',
  dependency_graph: 'get_call_graph',
  infra: 'list_infra',
  infra_for_files: 'get_infra_for_files',
  infra_catalog: 'list_infra_services',
  changes: 'get_architecture_changes',
  branches: 'get_branches',
}

/** The scopes that read a map, which `branch` can take from another branch. */
const BRANCH_SCOPES = new Set(['outline', 'overview', 'find', 'system', 'cross_dependencies', 'unclassified'])

/** Architecture curation. Agents keep the map true; that is the product. */
const SYSTEM_OPS: Record<string, string> = {
  propose: 'propose_architecture',
  begin_session: 'begin_architecture_proposal_draft',
  begin: 'begin_architecture_proposal_draft',
  add_chunk: 'add_architecture_proposal_draft_chunk',
  chunk: 'add_architecture_proposal_draft_chunk',
  label_host: 'label_architecture_draft_host',
  commit_session: 'commit_architecture_proposal_draft',
  commit: 'commit_architecture_proposal_draft',
  abort_session: 'abort_architecture_proposal_draft',
  abort: 'abort_architecture_proposal_draft',
  session_status: 'get_architecture_proposal_draft',
  status: 'get_architecture_proposal_draft',
  // A mapping note; only a mapping session keeps one.
  note: 'note_work',
  create: 'create_system',
  update: 'update_system',
  delete: 'delete_system',
  assign: 'assign_files_to_system',
  settle: 'settle_map_clashes',
  merge: 'merge_systems',
  bulk: 'update_systems_bulk',
}

const INFRA_OPS: Record<string, string> = {
  create: 'create_infra_node',
  update: 'update_infra_node',
  delete: 'delete_infra_node',
  connect: 'connect_infra',
  contents: 'record_infra_contents',
  record: 'edit_infra_record',
  require: 'record_infra_requirements',
  decide: 'decide_infra',
}

const SHEET_OPS: Record<string, string> = {
  list: 'list_sheets',
  get: 'get_sheet',
  create: 'create_sheet',
  add: 'add_to_sheet',
  move: 'move_on_sheet',
  rename: 'rename_on_sheet',
  remove: 'propose_sheet_removal',
  draw: 'plan_element',
  approve: 'approve_sheet',
  connect: 'connect_sheet',
  compare: 'compare_sheet',
  bind: 'bind_sheet',
  apply_nesting: 'apply_sheet_nesting',
  resolve: 'resolve_sheet',
}

/** One note op: a body adds a note, noteId with a body edits it, noteId alone deletes it. */
function noteTool(args: Record<string, any>): string {
  if (!args.noteId) return 'annotate_sheet'
  return args.body !== undefined ? 'edit_note' : 'delete_note'
}

const INVESTIGATION_OPS: Record<string, string> = {
  start: 'start_investigation',
  hypothesis: 'investigation_hypothesis',
  run: 'investigation_run',
  verdict: 'investigation_verdict',
  note: 'annotate_investigation',
  conclude: 'investigation_conclude',
  stop: 'stop_investigation',
  case: 'investigation_case',
  list: 'list_investigations',
  get: 'get_investigation',
}

function opError(tool: string, op: unknown, table: Record<string, string>): Error {
  return new Error(
    `${tool}: unknown op "${String(op)}". Expected one of: ${Object.keys(table).join(', ')}`,
  )
}

/** Drops undefined keys so a legacy handler sees the shape it expects. */
function compact(args: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {}
  for (const [key, value] of Object.entries(args)) {
    if (value !== undefined) out[key] = value
  }
  return out
}

/**
 * Rewrites a consolidated call into the legacy call that implements it.
 * Returns null when the name is not consolidated, so the caller falls through
 * to the existing handler unchanged.
 */
export function routeTool(name: string, args: Record<string, any>): RoutedCall | null {
  switch (name) {
    case 'get_architecture': {
      const scope = (args.scope as string) ?? 'outline'
      const tool = ARCHITECTURE_SCOPES[scope]
      if (!tool) throw opError('get_architecture', scope, ARCHITECTURE_SCOPES)
      // Refused, not ignored: an answer from the wrong branch's map would look right.
      if (args.branch !== undefined && (typeof args.branch !== 'string' || !args.branch.trim())) throw new Error('branch must be the name of a branch.')
      if (args.branch !== undefined && !BRANCH_SCOPES.has(scope)) {
        throw new Error(`get_architecture: branch works with ${[...BRANCH_SCOPES].filter(name => name !== 'overview').join(', ')}.${scope === 'branches' ? ' To review a branch\'s changes, pass it as id.' : ''}`)
      }
      // One `id`/`ids` pair on the surface, spread onto whatever each legacy
      // read happens to call it. The agent should not have to know.
      return {
        tool,
        args: compact({
          systemId: args.id,
          id: args.id,
          systemIds: args.ids,
          fileIds: args.ids,
          depth: args.depth,
          descendantDepth: args.depth,
          limit: args.limit,
          minWeight: args.minWeight,
          status: args.status,
          repository: scope === 'branches' ? args.repository : undefined,
          path: args.path,
          query: args.query,
          files: args.files,
          branch: args.branch?.trim(),
        }),
      }
    }

    case 'get_symbols': {
      // Asking for one symbol's body is a different legacy endpoint from
      // listing the symbols in a set of files, but it is the same question.
      if (args.file && args.symbol) {
        return { tool: 'get_function_body', args: compact({ file: args.file, symbol: args.symbol }) }
      }
      // A lone `file` lists that file's symbols; it was dropped, and an agent
      // that named a file by path was told it had none.
      const fileIds = [...((args.fileIds as string[] | undefined) ?? []), ...(args.file ? [args.file as string] : [])]
      return { tool: 'get_symbols_for_files', args: compact({ fileIds: fileIds.length ? fileIds : undefined }) }
    }

    case 'trace_calls': {
      if (Array.isArray(args.fileIds) && args.fileIds.length > 0) {
        return {
          tool: 'get_call_graph_for_files',
          args: compact({ fileIds: args.fileIds, direction: args.direction, depth: args.depth }),
        }
      }
      return { tool: 'get_call_path', args: compact({ from: args.from, to: args.to }) }
    }

    case 'edit_systems': {
      const tool = SYSTEM_OPS[args.op as string]
      if (!tool) throw opError('edit_systems', args.op, SYSTEM_OPS)
      const { op, ...rest } = args
      return { tool, args: compact(rest) }
    }

    case 'edit_infra': {
      const tool = INFRA_OPS[args.op as string]
      if (!tool) throw opError('edit_infra', args.op, INFRA_OPS)
      const { op, ...rest } = args
      return { tool, args: compact(rest) }
    }

    case 'edit_sheet': {
      if (args.op === 'note') {
        const { op, ...rest } = args
        return { tool: noteTool(args), args: compact(rest) }
      }
      const tool = SHEET_OPS[args.op as string]
      if (!tool) throw opError('edit_sheet', args.op, { ...SHEET_OPS, note: 'note' })
      const { op, classMembers, ...rest } = args
      // A class's methods and fields; members elsewhere are files and systems.
      if (args.op === 'draw') return { tool, args: compact({ ...rest, members: classMembers }) }
      return { tool, args: compact(rest) }
    }

    case 'get_build_plan': {
      if (args.id) return { tool: 'get_plan_status', args: { id: args.id } }
      return { tool: 'get_build_spec', args: compact({ sheet: args.sheet }) }
    }

    case 'investigation': {
      const tool = INVESTIGATION_OPS[args.op as string]
      if (!tool) throw opError('investigation', args.op, INVESTIGATION_OPS)
      const { op, ...rest } = args
      return { tool, args: compact(rest) }
    }

    default:
      return null
  }
}

/** Every legacy tool a consolidated tool can reach - used to assert coverage. */
export function coveredLegacyTools(): string[] {
  return [
    ...Object.values(ARCHITECTURE_SCOPES),
    ...Object.values(SYSTEM_OPS),
    ...Object.values(INFRA_OPS),
    ...Object.values(SHEET_OPS),
    ...Object.values(INVESTIGATION_OPS),
    'get_function_body', 'get_symbols_for_files',
    'get_call_path', 'get_call_graph_for_files',
    'get_build_spec', 'get_plan_status',
    'annotate_sheet', 'edit_note', 'delete_note',
  ]
}

/**
 * Tools that remain their own thing. None now: reading code is the agent's own
 * job (search, read), and drawing a plan is a sheet edit (DECISIONS 2026-11-19).
 */
export const STANDALONE_TOOLS = [] as const
