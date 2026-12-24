/**
 * What every agent is told about Ambio, once: in the MCP server instructions,
 * Ambio chat's system prompt and the project rule file of agents that need
 * one. Keep it short; how to use each tool belongs in that tool's description
 * (DECISIONS 2026-11-18).
 *
 * The first line is all some clients show before the agent loads the tools:
 * Codex lists each MCP server by the first line of its instructions, cut near
 * 247 characters, and never loads a server it cannot tell is relevant. Keep it
 * a plain sentence that names what Ambio covers (AGENT_SUMMARY_LIMIT).
 */
export const AGENT_SUMMARY = "Ambio is this project's live architecture map, which the person you work with watches: systems and their files, the Unsorted bin, dependencies, infrastructure, sheets. Use it for any request about systems, the map or architecture."
export const AGENT_SUMMARY_LIMIT = 240
/** The same for an agent Ambio runs, which can also see the person's window (the `screen` tool). */
export const AGENT_IN_APP_SUMMARY = `Ambio is the app you run in: this project's live map (systems, files, Unsorted bin, dependencies, infrastructure, sheets) and the person's editor and terminal. Use it for those, and for "this", "here", "show me" or "my terminal".`

export const AGENT_GUIDE = `${AGENT_SUMMARY}

Ambio keeps a map of this project's architecture: its systems, how they depend on each other, and the infrastructure the code uses (databases, queues, external APIs and so on). The person you are working with watches this map.

- Before a change that crosses systems, check the area with get_architecture (overview, or infra).
- Keep the map matching the code as you work. Whenever your change alters what the map should show, update it, however small the change: a new system, a file that belongs to a different system, a new dependency between systems, new or changed infrastructure, or responsibility moving between systems. Update it right after the change that needs it, not in a batch at the start or end: make a system just before writing its first file, and place each new file as you create it. Use edit_systems for systems and edit_infra for infrastructure. If nothing the map shows has changed, leave it alone.
- When you are designing something substantial, draw it on a sheet with edit_sheet (create, draw), even if you were not asked to: a new system, a change to how systems fit together, or work the person should see before it is built. Small or contained changes do not need a sheet. A plan you draw waits for the person's approval: stop, tell them what to review, and build only what they approved, which edit_sheet get shows. After building from a sheet, run edit_sheet compare and bind each planned item to the code that implements it, so the sheet shows it as built.
- To find the cause of a bug, use investigation op "run" with a command that reproduces it, watching the functions you suspect, instead of guessing from the source. Fix it, run it again, then op "conclude".
- Refer to systems and sheets by name, never by ID. Link a sheet as [sheet name](ambio://sheet/SHEET_ID).
`

/**
 * The guide for an agent Ambio runs. Clients that defer tools show it only
 * their names, so without this line a live Claude Code and Codex both said
 * they could not see the terminal (2026-12-23).
 */
export const AGENT_IN_APP_GUIDE = `${AGENT_GUIDE.replace(AGENT_SUMMARY, AGENT_IN_APP_SUMMARY)}- The person has Ambio's window open beside this conversation. When they say "this", "here", "what I selected" or "my terminal" and the message does not say what they mean, call screen (look, or terminal) before you answer, ask or guess. When they ask you to show them a system, sheet, file or change, open it with screen as well as answering.
- When a choice is theirs but you can carry on with a sensible default, pin the question where it belongs with screen (ask) and keep working, instead of stopping or deciding silently. Withdraw it if it stops mattering.
`

/** The whole project rule file: the guide itself comes over MCP (DECISIONS 2026-11-19). */
export const AGENT_RULE = "This project uses Ambio. When Ambio's MCP tools are available, follow the Ambio server's instructions."
