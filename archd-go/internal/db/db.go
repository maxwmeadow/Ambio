// Package db manages the SQLite database that is archd's single source of truth.
// Every system assignment, file record, edge, and infra node lives here.
// The canvas and MCP layer are purely read/write clients of this store.
package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	_ "github.com/mattn/go-sqlite3"
)

const (
	// SQLite still permits a single writer, but WAL mode lets readers continue
	// while that writer is active. A bounded pool prevents watcher writes from
	// occupying the only connection and stalling API reads behind them.
	maxOpenConnections = 8
	busyTimeoutMillis  = 5000
)

// SchemaVersion identifies what this build's migrations produce. It is
// stamped into every database (PRAGMA user_version) once migration succeeds.
// Bump it whenever migrate gains a table, column, index or data rewrite, so an
// older Ambio can recognise a database written by a newer one.
const SchemaVersion = 27 // 27: top-level systems without a color get one; 26: local checkout bindings; 25: independent nested branch maps; 24: branch creation identity; 23: a turn records /plan as a flag, not a mode; 22: proposed systems carry a color; 21: Retire indexed system guesses; 20: a map per branch (branch_maps); 19: Floor layouts record who placed them; 18: versioned infrastructure records; 17: infra nodes carry a subtitle; 16: proposed systems can name the host they run on; 15: last indexed HEAD per nested repository

// ErrNewerSchema reports a database written by a newer Ambio. Opening it
// with this build could silently drop what the newer schema added, so it is
// refused rather than migrated.
var ErrNewerSchema = errors.New("this project was last opened by a newer version of Ambio; update Ambio to open it")

// Open creates (or opens) the SQLite database at the given path and runs
// all schema migrations. Returns a ready-to-use *sql.DB.
func Open(dataDir string) (*sql.DB, error) {
	if err := os.MkdirAll(dataDir, 0755); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}

	dbPath := filepath.Join(dataDir, "ambio.db")
	dsn := fmt.Sprintf(
		"%s?_foreign_keys=on&_journal_mode=WAL&_synchronous=NORMAL&_busy_timeout=%d&_txlock=immediate",
		dbPath,
		busyTimeoutMillis,
	)
	db, err := sql.Open("sqlite3", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}

	db.SetMaxOpenConns(maxOpenConnections)
	db.SetMaxIdleConns(maxOpenConnections)

	var stamped int
	if err := db.QueryRow("PRAGMA user_version").Scan(&stamped); err != nil {
		db.Close()
		return nil, fmt.Errorf("read schema version: %w", err)
	}
	if stamped > SchemaVersion {
		db.Close()
		return nil, fmt.Errorf("%w (database schema %d, this build understands %d)", ErrNewerSchema, stamped, SchemaVersion)
	}
	if stamped == SchemaVersion {
		return db, nil
	}

	if err := migrate(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("migrate: %w", err)
	}
	if _, err := db.Exec(fmt.Sprintf("PRAGMA user_version = %d", SchemaVersion)); err != nil {
		db.Close()
		return nil, fmt.Errorf("stamp schema version: %w", err)
	}

	return db, nil
}

// OpenMetadata opens an existing map for a short-lived read without creating
// a workspace or executing migrations. Callers can separately handle legacy maps.
func OpenMetadata(dbPath string) (*sql.DB, int, error) {
	path := url.URL{Path: filepath.ToSlash(dbPath)}
	database, err := sql.Open("sqlite3", fmt.Sprintf("file:%s?mode=ro&_busy_timeout=%d", path.EscapedPath(), busyTimeoutMillis))
	if err != nil {
		return nil, 0, err
	}
	database.SetMaxOpenConns(1)
	var version int
	if err := database.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		database.Close()
		return nil, 0, err
	}
	if version > SchemaVersion {
		database.Close()
		return nil, 0, ErrNewerSchema
	}
	return database, version, nil
}

// migrate applies all schema definitions idempotently via CREATE TABLE IF NOT EXISTS.
// Add new tables here; never alter existing columns (add new migrations below instead).
func migrate(db *sql.DB) error {
	// Rename old edges table/column if they exist
	var hasEdges int
	err := db.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='edges'").Scan(&hasEdges)
	if err == nil && hasEdges > 0 {
		// Table exists, rename it
		if _, err := db.Exec("ALTER TABLE edges RENAME TO dependencies"); err == nil {
			// Try to rename column (ignoring error if already renamed or unsupported)
			_, _ = db.Exec("ALTER TABLE dependencies RENAME COLUMN edge_type TO dependency_type")
		}
	} else {
		// If dependencies exists, check if we need to rename edge_type to dependency_type
		var hasEdgeCol int
		_ = db.QueryRow("SELECT count(*) FROM pragma_table_info('dependencies') WHERE name='edge_type'").Scan(&hasEdgeCol)
		if hasEdgeCol > 0 {
			_, _ = db.Exec("ALTER TABLE dependencies RENAME COLUMN edge_type TO dependency_type")
		}
	}

	schema := `
	-- ─── Workspace ────────────────────────────────────────────────────────────
	-- One workspace = one Ambio project. Can span multiple code roots.
	CREATE TABLE IF NOT EXISTS workspaces (
		id          TEXT PRIMARY KEY,
		name        TEXT NOT NULL,
		opened_at   INTEGER NOT NULL
	);

	-- ─── Roots ────────────────────────────────────────────────────────────────
	-- A root is one filesystem directory that belongs to a workspace.
	-- A workspace can have multiple roots (backend + frontend + chrome-ext, etc.)
	CREATE TABLE IF NOT EXISTS roots (
		id            TEXT PRIMARY KEY,
		workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		path          TEXT NOT NULL,
		branch        TEXT NOT NULL DEFAULT '',
		head_commit   TEXT NOT NULL DEFAULT '',
		is_primary   INTEGER NOT NULL DEFAULT 0,
		is_active    INTEGER NOT NULL DEFAULT 1,
		indexed_at    INTEGER,
		classifier_version INTEGER NOT NULL DEFAULT 0,
		ignored_paths_json TEXT NOT NULL DEFAULT '[]',
		source_boundaries_reviewed_at INTEGER,
		delta_reviewed_at INTEGER,
		is_focused   INTEGER NOT NULL DEFAULT 0
	);

	CREATE TABLE IF NOT EXISTS repository_bindings (
		root_id TEXT NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
		folder TEXT NOT NULL,
		local_id TEXT NOT NULL,
		PRIMARY KEY(root_id, folder)
	);

	CREATE TABLE IF NOT EXISTS nested_repository_heads (
		root_id       TEXT NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
		folder        TEXT NOT NULL,
		branch        TEXT NOT NULL,
		head_commit   TEXT NOT NULL,
		PRIMARY KEY (root_id, folder)
	);

	-- ─── Systems ──────────────────────────────────────────────────────────────
	-- Systems form a tree. parent_id = NULL means top-level.
	-- source tracks who created this system: semantic classifier, user, or agent.
	CREATE TABLE IF NOT EXISTS systems (
		id            TEXT PRIMARY KEY,
		workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		name          TEXT NOT NULL,
		parent_id     TEXT REFERENCES systems(id) ON DELETE SET NULL,
		source        TEXT NOT NULL DEFAULT 'user',      -- 'user'|'agent'|'repository'
		color         TEXT,
		description   TEXT,
		agent_notes   TEXT,
		depth         INTEGER NOT NULL DEFAULT 0,
		position_x    REAL NOT NULL DEFAULT 0,
		position_y    REAL NOT NULL DEFAULT 0,
		created_at    INTEGER NOT NULL,
		updated_at    INTEGER NOT NULL,
		kind          TEXT NOT NULL DEFAULT ''    -- '' | 'repository'
	);

	-- ─── Files ────────────────────────────────────────────────────────────────
	-- One row per source file. system_id is the leaf system this file belongs to.
	-- A file is implicitly part of all ancestor systems via the systems tree.
	CREATE TABLE IF NOT EXISTS files (
		id            TEXT PRIMARY KEY,
		root_id       TEXT NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
		path          TEXT NOT NULL,                -- absolute path
		rel_path      TEXT NOT NULL,                -- relative to root
		language      TEXT NOT NULL DEFAULT 'unknown',
		system_id     TEXT REFERENCES systems(id) ON DELETE SET NULL,
		line_count    INTEGER NOT NULL DEFAULT 0,
		churn_score   REAL NOT NULL DEFAULT 0,
		position_x    REAL NOT NULL DEFAULT 0,
		position_y    REAL NOT NULL DEFAULT 0,
		indexed_at    INTEGER NOT NULL
	);
	CREATE UNIQUE INDEX IF NOT EXISTS files_root_path ON files(root_id, rel_path);

	-- ─── Symbols ──────────────────────────────────────────────────────────────
	-- Symbols are NOT canvas nodes. They live here to power the call graph.
	-- The canvas detail panel reads them; agents trace them via MCP.
	CREATE TABLE IF NOT EXISTS symbols (
		id            TEXT PRIMARY KEY,
		file_id       TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
		name          TEXT NOT NULL,
		kind          TEXT NOT NULL,   -- 'function'|'class'|'interface'|'type'|'variable'|'method'
		line_start    INTEGER NOT NULL DEFAULT 0,
		line_end      INTEGER NOT NULL DEFAULT 0,
		body_hash     TEXT NOT NULL DEFAULT ''
	);
	CREATE INDEX IF NOT EXISTS symbols_file ON symbols(file_id);

	-- ─── Dependencies ──────────────────────────────────────────────────────────
	-- All project dependencies: file→file imports, system→system, file→infra, etc.
	-- src_type / dst_type let us join to the right table without a union.
	CREATE TABLE IF NOT EXISTS dependencies (
		id               TEXT PRIMARY KEY,
		workspace_id     TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		src              TEXT NOT NULL,
		dst              TEXT NOT NULL,
		src_type         TEXT NOT NULL,   -- 'file'|'system'|'infra'
		dst_type         TEXT NOT NULL,
		dependency_type  TEXT NOT NULL,   -- 'IMPORTS'|'CALLS'|'DEPENDS_ON'|... + infra kinds (registry.Categories)
		weight           INTEGER NOT NULL DEFAULT 1,
		created_by       TEXT NOT NULL DEFAULT 'parser',  -- 'parser'|'agent'|'user'|'runtime'
		target_item      TEXT NOT NULL DEFAULT '',        -- infra edges: the contents item (table, topic, ...) or ''
		status           TEXT NOT NULL DEFAULT 'confirmed' -- 'proposed'|'confirmed'|'dismissed'
	);
	CREATE INDEX IF NOT EXISTS dependencies_src ON dependencies(src);
	CREATE INDEX IF NOT EXISTS dependencies_dst ON dependencies(dst);
	-- The unique key includes target_item and is created after the column
	-- migrations below, so an older database gains the column first.

	-- ─── Call graph ───────────────────────────────────────────────────────────
	-- Symbol-level call graph. Separate table because it can have millions of rows.
	-- Used by agents for tracing; aggregated into edge weights for the canvas.
	CREATE TABLE IF NOT EXISTS call_graph (
		id            INTEGER PRIMARY KEY AUTOINCREMENT,
		caller_file   TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
		caller_symbol TEXT NOT NULL,
		callee_file   TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
		callee_symbol TEXT NOT NULL,
		call_count    INTEGER NOT NULL DEFAULT 1
	);
	CREATE INDEX IF NOT EXISTS cg_caller ON call_graph(caller_file);
	CREATE INDEX IF NOT EXISTS cg_callee ON call_graph(callee_file);

	-- ─── Variable references (data-flow, Phase 7) ─────────────────────────────
	-- def/param/write rows are stored per-occurrence. 'read' rows are AGGREGATED
	-- to one row per (file, variable) with count - reads are ~80% of references
	-- and per-occurrence storage would explode the table. The data-flow API
	-- re-parses candidate files on demand for exact read lines (hybrid model).
	CREATE TABLE IF NOT EXISTS variable_refs (
		id               INTEGER PRIMARY KEY AUTOINCREMENT,
		file_id          TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
		variable         TEXT NOT NULL,
		kind             TEXT NOT NULL,              -- 'def'|'param'|'write'|'read'
		line             INTEGER NOT NULL,           -- first line for aggregated reads
		count            INTEGER NOT NULL DEFAULT 1, -- >1 only for 'read' rows
		enclosing_symbol TEXT NOT NULL DEFAULT ''
	);
	CREATE INDEX IF NOT EXISTS varrefs_variable ON variable_refs(variable);
	CREATE INDEX IF NOT EXISTS varrefs_file ON variable_refs(file_id);

	-- ─── Investigation captures (Phase 8) ─────────────────────────────────────
	-- A recorded agent investigation: the full ordered event timeline serialized
	-- as JSON (the 'data' column is the AmbioTrace document), linked to the git
	-- commit it was captured against so replay renders the right code version.
	CREATE TABLE IF NOT EXISTS investigations (
		id            TEXT PRIMARY KEY,               -- short id (shareable)
		workspace_id  TEXT NOT NULL,
		name          TEXT NOT NULL DEFAULT '',
		commit_sha    TEXT NOT NULL DEFAULT '',
		branch        TEXT NOT NULL DEFAULT '',
		created_at    INTEGER NOT NULL,
		duration_ms   INTEGER NOT NULL DEFAULT 0,
		event_count   INTEGER NOT NULL DEFAULT 0,
		data          TEXT NOT NULL                   -- full AmbioTrace JSON
	);
	CREATE INDEX IF NOT EXISTS investigations_ws ON investigations(workspace_id);

	-- Retired file heat storage, retained for compatibility with older builds.
	CREATE TABLE IF NOT EXISTS file_activity (
		id            INTEGER PRIMARY KEY AUTOINCREMENT,
		workspace_id  TEXT NOT NULL,
		file_id       TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
		ts            INTEGER NOT NULL,               -- burst end, ms epoch
		actor         TEXT NOT NULL DEFAULT 'human',  -- 'human'|'agent'
		weight        REAL NOT NULL DEFAULT 0,        -- log10(1+dLines)+dSymbols, actor-scaled
		lines_delta   INTEGER NOT NULL DEFAULT 0,
		symbols_delta INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX IF NOT EXISTS file_activity_file ON file_activity(file_id, ts);
	CREATE INDEX IF NOT EXISTS file_activity_ws   ON file_activity(workspace_id, ts);

	-- ─── Sheets (UML experience layer - docs/history/UML_UX_PLAN.md Phase U1) ─────────────
	-- A sheet is a named, curated diagram: a subset of live model elements,
	-- arranged by hand, annotated. Elements are REFERENCES, never copies.
	CREATE TABLE IF NOT EXISTS sheets (
		id            TEXT PRIMARY KEY,
		workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		name          TEXT NOT NULL,
		purpose       TEXT,
		kind          TEXT NOT NULL DEFAULT 'structure',  -- 'structure'|'class'|'sequence'|'intent'
		folder        TEXT NOT NULL DEFAULT '',
		created_by    TEXT NOT NULL DEFAULT 'user',       -- 'user'|'agent'
		revision      INTEGER NOT NULL DEFAULT 1,
		viewport      TEXT,                               -- json {x,y,zoom}
		created_at    INTEGER NOT NULL,
		updated_at    INTEGER NOT NULL
	);

	-- Membership: concrete nullable FKs (exactly one set) instead of a
	-- polymorphic (type,id) pair - native integrity, no trigger web.
	-- ON DELETE SET NULL + the cached label IS the tombstone mechanism: ref
	-- gone but label present renders "payments/handler.go - deleted".
	CREATE TABLE IF NOT EXISTS sheet_elements (
		id            TEXT PRIMARY KEY,
		sheet_id      TEXT NOT NULL REFERENCES sheets(id) ON DELETE CASCADE,
		system_id     TEXT REFERENCES systems(id)     ON DELETE SET NULL,
		file_id       TEXT REFERENCES files(id)       ON DELETE SET NULL,
		infra_id      TEXT REFERENCES infra_nodes(id) ON DELETE SET NULL,
		symbol_ref    TEXT,             -- 'fileId::kind::name' (symbols lack stable ids)
		label         TEXT NOT NULL,    -- display snapshot cached at add time
		position_x    REAL NOT NULL DEFAULT 0,
		position_y    REAL NOT NULL DEFAULT 0,
		width         REAL,
		height        REAL,
		parent_system_id TEXT,
		emphasis      TEXT,             -- json {dim, accent, expandedToSymbols}
		design_metadata TEXT NOT NULL DEFAULT '{}', -- sheet-local authored design overlay for live entities
		tombstone_ack INTEGER NOT NULL DEFAULT 0,
		ghost         INTEGER NOT NULL DEFAULT 0,
		added_by      TEXT NOT NULL DEFAULT 'user',
		CHECK ((system_id IS NOT NULL) + (file_id IS NOT NULL) +
		       (infra_id IS NOT NULL) + (symbol_ref IS NOT NULL) = 1)
	);
	CREATE INDEX IF NOT EXISTS sheet_elements_sheet ON sheet_elements(sheet_id);

	-- Notes/flags: attachable to a sheet element or floating on a sheet;
	-- sheet_id NULL = model-global note. Agent replies to canvas messages
	-- land here too (threaded via canvas_outbox.answer_annotation_id).
	CREATE TABLE IF NOT EXISTS annotations (
		id            TEXT PRIMARY KEY,
		workspace_id  TEXT NOT NULL,
		sheet_id      TEXT REFERENCES sheets(id) ON DELETE CASCADE,
		target_type   TEXT,             -- 'system'|'file'|'infra'|NULL floating
		target_id     TEXT,
		body          TEXT NOT NULL,    -- markdown
		kind          TEXT NOT NULL DEFAULT 'note',  -- 'note'|'flag'|'decision'|'reply'
		author        TEXT NOT NULL DEFAULT 'user',  -- 'user'|'agent'
		position_x REAL, position_y REAL,
		created_at    INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS annotations_sheet ON annotations(sheet_id);

	-- Planned elements (docs/history/UML_UX_PLAN.md REVISION 2): authored UML for code
	-- that does not exist yet. Lifecycle planned → partial → realized →
	-- flattened; the watcher reconciles declared paths/members against
	-- reality as the agent builds. Isolated from live tables by design.
	CREATE TABLE IF NOT EXISTS planned_nodes (
		id            TEXT PRIMARY KEY,
		sheet_id      TEXT NOT NULL REFERENCES sheets(id) ON DELETE CASCADE,
		workspace_id  TEXT NOT NULL,
		kind          TEXT NOT NULL DEFAULT 'class',   -- 'system'|'class'|'file'
		name          TEXT NOT NULL,
		declared_path TEXT NOT NULL DEFAULT '',        -- reconciliation hint (rel path)
		members       TEXT NOT NULL DEFAULT '[]',      -- json [{signature, intent, realized}]
		metadata      TEXT NOT NULL DEFAULT '{}',      -- versioned, kind-specific UML authoring metadata
		status        TEXT NOT NULL DEFAULT 'planned', -- 'planned'|'partial'|'realized'|'flattened'
		approval_status TEXT NOT NULL DEFAULT 'approved', -- 'pending'|'approved'|'rejected'
		realized_file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
		notes         TEXT NOT NULL DEFAULT '',
		position_x    REAL NOT NULL DEFAULT 0,
		position_y    REAL NOT NULL DEFAULT 0,
		width         REAL,
		height        REAL,
		parent_system_id TEXT,
		created_by    TEXT NOT NULL DEFAULT 'user',
		created_at    INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS planned_nodes_sheet ON planned_nodes(sheet_id);
	CREATE INDEX IF NOT EXISTS planned_nodes_ws    ON planned_nodes(workspace_id, status);

	CREATE TABLE IF NOT EXISTS planned_edges (
		id           TEXT PRIMARY KEY,
		sheet_id     TEXT NOT NULL REFERENCES sheets(id) ON DELETE CASCADE,
		workspace_id TEXT NOT NULL,
		kind         TEXT NOT NULL DEFAULT 'DEPENDS_ON', -- 'CALLS'|'DEPENDS_ON'|'CONTAINS'
		src_planned  TEXT REFERENCES planned_nodes(id) ON DELETE CASCADE,
		src_live     TEXT,   -- live node id (file/system/infra) when src is real
		dst_planned  TEXT REFERENCES planned_nodes(id) ON DELETE CASCADE,
		dst_live     TEXT,
		note         TEXT NOT NULL DEFAULT ''
	);
	CREATE INDEX IF NOT EXISTS planned_edges_sheet ON planned_edges(sheet_id);

	-- Agent-authored semantic systems remain isolated from the live graph until
	-- the user approves each candidate. Numbered rounds preserve review history.
	CREATE TABLE IF NOT EXISTS architecture_proposals (
		id TEXT PRIMARY KEY,
		workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		root_id TEXT REFERENCES roots(id) ON DELETE SET NULL,
		parent_scope_type TEXT NOT NULL CHECK(parent_scope_type IN ('workspace','system')),
		parent_scope_id TEXT NOT NULL DEFAULT '',
		current_revision INTEGER NOT NULL DEFAULT 1 CHECK(current_revision > 0),
		created_by TEXT NOT NULL DEFAULT 'agent',
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS architecture_proposals_ws ON architecture_proposals(workspace_id, updated_at DESC);
	-- Agents can assemble a large proposal across MCP calls and process restarts.
	-- Draft chunks are never visible as live systems or reviewable proposals.
	CREATE TABLE IF NOT EXISTS architecture_proposal_drafts (
		id TEXT PRIMARY KEY,
		workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		rationale TEXT NOT NULL DEFAULT '',
		status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','committed','aborted')),
		proposal_id TEXT NOT NULL DEFAULT '',
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS architecture_proposal_drafts_ws ON architecture_proposal_drafts(workspace_id,status,updated_at DESC);
	CREATE TABLE IF NOT EXISTS mapping_attempts (
		id TEXT PRIMARY KEY REFERENCES architecture_proposal_drafts(id) ON DELETE CASCADE,
		workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		root_id TEXT NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
		message_id TEXT NOT NULL DEFAULT '', token_hash TEXT NOT NULL,
		state TEXT NOT NULL DEFAULT 'mapping' CHECK(state IN ('mapping','submitted','cancelled')),
		proposal_id TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '[]',
		started_at INTEGER NOT NULL, submitted_at INTEGER NOT NULL DEFAULT 0, ended_at INTEGER NOT NULL DEFAULT 0
	);
	CREATE UNIQUE INDEX IF NOT EXISTS mapping_attempt_running ON mapping_attempts(workspace_id) WHERE ended_at=0;
	CREATE TABLE IF NOT EXISTS architecture_proposal_draft_chunks (
		draft_id TEXT NOT NULL REFERENCES architecture_proposal_drafts(id) ON DELETE CASCADE,
		chunk_id TEXT NOT NULL,
		ordinal INTEGER NOT NULL,
		systems_json TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		PRIMARY KEY(draft_id,chunk_id),
		UNIQUE(draft_id,ordinal)
	);
	CREATE TABLE IF NOT EXISTS architecture_proposal_rounds (
		proposal_id TEXT NOT NULL REFERENCES architecture_proposals(id) ON DELETE CASCADE,
		revision INTEGER NOT NULL CHECK(revision > 0),
		rationale TEXT NOT NULL DEFAULT '',
		evidence_summary TEXT NOT NULL DEFAULT '',
		coverage TEXT NOT NULL CHECK(coverage IN ('complete','partial','no_change')),
		created_by TEXT NOT NULL DEFAULT 'agent',
		created_at INTEGER NOT NULL,
		PRIMARY KEY(proposal_id, revision)
	);
	CREATE TABLE IF NOT EXISTS architecture_proposal_systems (
		proposal_id TEXT NOT NULL,
		revision INTEGER NOT NULL,
		system_key TEXT NOT NULL,
		name TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		parent_ref_type TEXT NOT NULL CHECK(parent_ref_type IN ('scope','live_system','proposed_system')),
		parent_ref_id TEXT NOT NULL DEFAULT '',
		depth INTEGER NOT NULL DEFAULT 0 CHECK(depth >= 0),
		decision TEXT NOT NULL DEFAULT 'pending' CHECK(decision IN ('pending','approved','rejected')),
		rejection_reason TEXT NOT NULL DEFAULT '',
		decided_by TEXT NOT NULL DEFAULT '',
		decided_at INTEGER,
		materialized_system_id TEXT REFERENCES systems(id) ON DELETE SET NULL,
		PRIMARY KEY(proposal_id, revision, system_key),
		FOREIGN KEY(proposal_id, revision) REFERENCES architecture_proposal_rounds(proposal_id, revision) ON DELETE CASCADE,
		CHECK(decision != 'rejected' OR length(trim(rejection_reason)) > 0)
	);
	CREATE TABLE IF NOT EXISTS architecture_proposal_memberships (
		id TEXT PRIMARY KEY,
		proposal_id TEXT NOT NULL,
		revision INTEGER NOT NULL,
		file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
		root_id TEXT NOT NULL DEFAULT '',
		file_path TEXT NOT NULL,
		target_system_key TEXT NOT NULL DEFAULT '',
		disposition TEXT NOT NULL CHECK(disposition IN ('assign','retain','unassigned','excluded')),
		rationale TEXT NOT NULL DEFAULT '',
		FOREIGN KEY(proposal_id, revision) REFERENCES architecture_proposal_rounds(proposal_id, revision) ON DELETE CASCADE,
		UNIQUE(proposal_id, revision, file_path),
		-- file_id may become NULL: deleting a file keeps the proposal's record
		-- of it by path. See migrateProposalMembershipDeletes.
		CHECK(disposition != 'assign' OR length(target_system_key) > 0)
	);
	CREATE INDEX IF NOT EXISTS architecture_proposal_memberships_target
		ON architecture_proposal_memberships(proposal_id, revision, target_system_key, disposition);
	-- Mutable review geometry is scoped to one immutable semantic proposal
	-- revision. Semantic references use proposal keys rather than renderer-only
	-- namespaced ids, so the daemon can validate and materialise them safely.
	CREATE TABLE IF NOT EXISTS architecture_proposal_layouts (
		proposal_id TEXT NOT NULL,
		revision INTEGER NOT NULL,
		node_type TEXT NOT NULL CHECK(node_type IN ('system','file')),
		node_key TEXT NOT NULL,
		parent_ref_type TEXT NOT NULL CHECK(parent_ref_type IN ('scope','live_system','proposed_system')),
		parent_ref_id TEXT NOT NULL DEFAULT '',
		position_x REAL NOT NULL DEFAULT 0,
		position_y REAL NOT NULL DEFAULT 0,
		width REAL NOT NULL,
		height REAL NOT NULL,
		scale REAL NOT NULL DEFAULT 1 CHECK(scale > 0),
		interior_scale REAL NOT NULL DEFAULT 1 CHECK(interior_scale > 0),
		updated_at INTEGER NOT NULL,
		PRIMARY KEY(proposal_id, revision, node_type, node_key),
		FOREIGN KEY(proposal_id, revision) REFERENCES architecture_proposal_rounds(proposal_id, revision) ON DELETE CASCADE
	);
	CREATE INDEX IF NOT EXISTS architecture_proposal_layouts_parent
		ON architecture_proposal_layouts(proposal_id, revision, parent_ref_type, parent_ref_id);

	-- Canvas→agent outbox (docs/history/UML_UX_PLAN.md Phase U-C). The user composes a
	-- note on the canvas; MCP tools claim it with a renewable lease. Tool
	-- responses carry an available-count hint for connected agents.
	CREATE TABLE IF NOT EXISTS canvas_outbox (
		id             TEXT PRIMARY KEY,
		workspace_id   TEXT NOT NULL,
		sheet_id       TEXT,
		note           TEXT NOT NULL,
		selection      TEXT NOT NULL DEFAULT '[]',  -- json durable refs
		change_summary TEXT NOT NULL DEFAULT '',    -- 12-verb semantic summary
		sheet_context  TEXT NOT NULL DEFAULT '',    -- immutable JSON snapshot resolved against the live Floor
		build_spec     TEXT NOT NULL DEFAULT '',    -- approved planned increment at send time
		status         TEXT NOT NULL DEFAULT 'queued', -- 'queued'|'delivered'|'answered'|'cancelled'
		delivered_to   TEXT,
		answer_annotation_id TEXT,
		created_at INTEGER NOT NULL, delivered_at INTEGER, answered_at INTEGER
	);
	CREATE INDEX IF NOT EXISTS canvas_outbox_ws ON canvas_outbox(workspace_id, status);

	-- ─── Infra nodes ──────────────────────────────────────────────────────────
	-- External dependencies (databases, queues, APIs, platforms) as first-class
	-- canvas nodes. See docs/INFRA.md. Identity is Category x Provider x
	-- Service: category drives edge semantics + node silhouette, provider drives
	-- the brand skin, service is the registry id ('aws/rds', 'openai/api', ...).
	CREATE TABLE IF NOT EXISTS infra_nodes (
		id            TEXT PRIMARY KEY,
		workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		name          TEXT NOT NULL,
		infra_type    TEXT NOT NULL DEFAULT 'custom',  -- DEPRECATED: superseded by category/provider/service
		category      TEXT NOT NULL DEFAULT 'api',     -- 'database'|'cache'|'queue'|'storage'|'search'|'llm'|'api'|'auth'|'platform'|'cdn'|'observability'|'email'
		provider      TEXT NOT NULL DEFAULT 'generic', -- 'aws'|'openai'|'stripe'|'generic'|...
		service       TEXT NOT NULL DEFAULT '',        -- registry id, e.g. 'aws/rds'; '' = unassigned generic
		subtype       TEXT NOT NULL DEFAULT '',        -- category-specific ('sql'|'document'|'kv'|'vector'|...)
		status        TEXT NOT NULL DEFAULT 'confirmed', -- 'proposed'|'confirmed'|'dismissed'
		detected_by   TEXT,                            -- json evidence [{signal, file, evidence, confidence}]
		config        TEXT,                             -- json blob (registry configFields values)
		position_x    REAL NOT NULL DEFAULT 0,
		position_y    REAL NOT NULL DEFAULT 0,
		implementations TEXT,                           -- json [{environment, kind, ref, evidence}]
		policies        TEXT                            -- json {costs_money, external_side_effects, never_in_tests, confirm_before_running}
	);

	-- Detection evidence, rebuilt with every parse of a file: the external
	-- packages it loads and the environment variables it reads, with lines.
	CREATE TABLE IF NOT EXISTS file_packages (
		file_id  TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
		package  TEXT NOT NULL,
		line     INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS file_packages_file ON file_packages(file_id);
	CREATE INDEX IF NOT EXISTS file_packages_package ON file_packages(package);
	CREATE TABLE IF NOT EXISTS file_env_reads (
		file_id  TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
		name     TEXT NOT NULL,
		line     INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS file_env_reads_file ON file_env_reads(file_id);

	-- Which version of detection evidence each root's index carries, so an
	-- index built before the evidence existed is backfilled exactly once.
	CREATE TABLE IF NOT EXISTS detection_state (
		root_id           TEXT PRIMARY KEY,
		evidence_version  INTEGER NOT NULL DEFAULT 0
	);

	-- What code depends on inside an infra node: tables, topics, cache keys,
	-- methods, webhooks, models, prompts, flags, schedules, channels, routes.
	CREATE TABLE IF NOT EXISTS infra_contents (
		id            TEXT PRIMARY KEY,
		workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		infra_id      TEXT NOT NULL REFERENCES infra_nodes(id) ON DELETE CASCADE,
		kind          TEXT NOT NULL,
		name          TEXT NOT NULL,
		detail        TEXT,                              -- json: columns, payload shape, ttl, cron expression, ...
		evidence      TEXT,                              -- file:line
		source        TEXT NOT NULL DEFAULT 'agent',     -- 'parser'|'agent'|'user'|'runtime'
		UNIQUE(infra_id, kind, name)
	);

	-- Shared infrastructure settings carry their own environment and history.
	CREATE TABLE IF NOT EXISTS infra_record_entries (
		infra_id      TEXT NOT NULL REFERENCES infra_nodes(id) ON DELETE CASCADE,
		environment   TEXT NOT NULL,
		field         TEXT NOT NULL,
		revision      INTEGER NOT NULL,
		value         TEXT NOT NULL,
		state         TEXT NOT NULL CHECK(state IN ('planned', 'confirmed', 'removed')),
		source        TEXT NOT NULL CHECK(source IN ('user', 'agent')),
		author        TEXT NOT NULL,
		evidence      TEXT NOT NULL,
		updated_at    INTEGER NOT NULL,
		PRIMARY KEY(infra_id, environment, field, revision)
	);

	-- What running this code needs. kind 'env': an environment variable, read
	-- by name only; present says whether it is defined for local runs. Values
	-- are never stored.
	CREATE TABLE IF NOT EXISTS infra_requirements (
		id            TEXT PRIMARY KEY,
		workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		kind          TEXT NOT NULL DEFAULT 'env',
		name          TEXT NOT NULL,
		infra_id      TEXT REFERENCES infra_nodes(id) ON DELETE SET NULL,
		evidence      TEXT,
		present       INTEGER NOT NULL DEFAULT 0,
		source        TEXT NOT NULL DEFAULT 'parser',
		UNIQUE(workspace_id, kind, name)
	);

	-- ─── Structural journal (Morning Delta) ──────────────────────────────────
	-- Durable record of how the architecture changed, so a delta survives the
	-- app being closed. Deliberately denormalized: a row must outlive the file
	-- it describes, so it carries labels and holds no foreign keys.
	CREATE TABLE IF NOT EXISTS structural_events (
		id            INTEGER PRIMARY KEY AUTOINCREMENT,
		workspace_id  TEXT NOT NULL,
		root_id       TEXT,
		branch        TEXT,
		ts            INTEGER NOT NULL,               -- ms epoch
		actor         TEXT NOT NULL DEFAULT 'human',  -- 'human'|'agent'
		trace_id      TEXT NOT NULL DEFAULT '',       -- correlates one save's events
		kind          TEXT NOT NULL,
		subject_id    TEXT NOT NULL DEFAULT '',
		subject_label TEXT NOT NULL DEFAULT '',
		object_id     TEXT NOT NULL DEFAULT '',
		object_label  TEXT NOT NULL DEFAULT '',
		detail        TEXT NOT NULL DEFAULT '',       -- kind-specific JSON
		count         INTEGER NOT NULL DEFAULT 1      -- collapsed repeat saves
	);
	CREATE INDEX IF NOT EXISTS structural_events_ws ON structural_events(workspace_id, ts);
	-- Exact system-graph snapshots at delta read boundaries. Keeping the
	-- snapshot keyed by the returned until timestamp lets a later ack persist
	-- the precise graph the user reviewed, even if more work landed meanwhile.
	CREATE TABLE IF NOT EXISTS delta_snapshots (
		workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		at           INTEGER NOT NULL,
		snapshot     TEXT NOT NULL,
		PRIMARY KEY(workspace_id, at)
	);
	CREATE INDEX IF NOT EXISTS delta_snapshots_ws ON delta_snapshots(workspace_id, at);
	-- Review Changes watermark per checkout and branch: switching branches in
	-- one folder keeps each branch's "unreviewed since" (GIT_AND_PROJECT_SHAPES).
	CREATE TABLE IF NOT EXISTS delta_watermarks (
		root_id     TEXT NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
		branch      TEXT NOT NULL,
		reviewed_at INTEGER NOT NULL,
		PRIMARY KEY(root_id, branch)
	);
	-- Branch-local snapshots are additive. Legacy workspace snapshots remain
	-- readable as the primary root's fallback at pre-migration watermarks.
	CREATE TABLE IF NOT EXISTS root_delta_snapshots (
		root_id   TEXT NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
		branch    TEXT NOT NULL,
		at        INTEGER NOT NULL,
		snapshot  TEXT NOT NULL,
		PRIMARY KEY(root_id, branch, at)
	);
	CREATE INDEX IF NOT EXISTS root_delta_snapshots_root
		ON root_delta_snapshots(root_id, branch, at);

	-- An agent's own account of what it set out to do. Structural facts are
	-- true but thin; narration is how the agent writes intent INTO the map so
	-- a delta reads as work rather than as topology.
	CREATE TABLE IF NOT EXISTS work_sessions (
		id            TEXT PRIMARY KEY,
		workspace_id  TEXT NOT NULL,
		message_id    TEXT NOT NULL DEFAULT '',
		root_id       TEXT,
		branch        TEXT,
		owner_key     TEXT NOT NULL DEFAULT '',
		agent         TEXT NOT NULL DEFAULT '',
		goal          TEXT NOT NULL,
		summary       TEXT NOT NULL DEFAULT '',
		notes         TEXT NOT NULL DEFAULT '[]',   -- JSON [{ts,text}]
		focus_system_ids TEXT NOT NULL DEFAULT '[]',
		focus_file_ids   TEXT NOT NULL DEFAULT '[]',
		started_at    INTEGER NOT NULL,
		ended_at      INTEGER NOT NULL DEFAULT 0    -- 0 = still open
	);
	CREATE INDEX IF NOT EXISTS work_sessions_ws ON work_sessions(workspace_id, started_at);

	-- Everything an agent DOES, including reads. The structural journal only
	-- records changes to the architecture; this records activity, because
	-- watching an agent trace a call path is the point of a living canvas even
	-- though tracing changes nothing.
	CREATE TABLE IF NOT EXISTS agent_actions (
		id            INTEGER PRIMARY KEY AUTOINCREMENT,
		workspace_id  TEXT NOT NULL,
		root_id       TEXT,
		branch        TEXT,
		ts            INTEGER NOT NULL,
		session_id    TEXT NOT NULL DEFAULT '',
		agent         TEXT NOT NULL DEFAULT '',
		tool          TEXT NOT NULL,
		kind          TEXT NOT NULL,            -- read|trace|write|plan|debug|narrate
		summary       TEXT NOT NULL DEFAULT '',
		targets       TEXT NOT NULL DEFAULT '[]', -- JSON canvas node IDs
		detail        TEXT NOT NULL DEFAULT '',   -- JSON, tool-specific
		duration_ms   INTEGER NOT NULL DEFAULT 0,
		status        TEXT NOT NULL DEFAULT 'ok',
		error         TEXT NOT NULL DEFAULT ''
	);
	CREATE INDEX IF NOT EXISTS agent_actions_ws ON agent_actions(workspace_id, ts);

	-- Floor geometry is deliberately separate from semantic ownership. A file's
	-- system_id and a system's parent_id describe the live codebase; layout_parent
	-- describes the coordinate frame it is visually placed in (including hosting).
	CREATE TABLE IF NOT EXISTS floor_layouts (
		workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		node_id           TEXT NOT NULL,
		node_type         TEXT NOT NULL CHECK(node_type IN ('system','file','infra','note')),
		parent_node_id    TEXT,
		parent_node_type  TEXT CHECK(parent_node_type IS NULL OR parent_node_type IN ('system','infra')),
		containment_kind  TEXT NOT NULL DEFAULT 'root' CHECK(containment_kind IN ('root','part_of','hosted_by')),
		position_x        REAL NOT NULL DEFAULT 0,
		position_y        REAL NOT NULL DEFAULT 0,
		width             REAL NOT NULL,
		height            REAL NOT NULL,
		scale             REAL NOT NULL DEFAULT 1 CHECK(scale > 0),
		-- How much this frame shrinks its CONTENTS, independent of its own size.
		-- scale answers "how big am I in my parent"; interior_scale answers
		-- "how big is everything inside me". Keeping them separate is what lets a
		-- crowded frame compress its interior without its own chrome reacting.
		interior_scale    REAL NOT NULL DEFAULT 1 CHECK(interior_scale > 0),
		updated_at        INTEGER NOT NULL,
		-- Who set this position and size: 'hand' (you dragged or resized it) or
		-- 'auto' (Ambio placed it). Only Ambio's placements close up when a
		-- member leaves a frame (layout_reflow.go); yours never move.
		placed_by         TEXT NOT NULL DEFAULT 'hand' CHECK(placed_by IN ('auto','hand')),
		PRIMARY KEY(workspace_id, node_type, node_id)
	);
	CREATE INDEX IF NOT EXISTS floor_layouts_parent
		ON floor_layouts(workspace_id, parent_node_type, parent_node_id);
	CREATE TABLE IF NOT EXISTS floor_layout_revisions (
		workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
		revision INTEGER NOT NULL DEFAULT 0
	);
	-- Sheet geometry uses the exact same spatial algebra as the Floor while
	-- remaining proposal-local. Membership/intent stays in sheet_elements and
	-- planned_nodes; this table owns geometry only.
	CREATE TABLE IF NOT EXISTS sheet_layouts (
		sheet_id           TEXT NOT NULL REFERENCES sheets(id) ON DELETE CASCADE,
		workspace_id       TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
		node_id            TEXT NOT NULL,
		node_type          TEXT NOT NULL CHECK(node_type IN ('system','file','infra','note')),
		parent_node_id     TEXT,
		parent_node_type   TEXT CHECK(parent_node_type IS NULL OR parent_node_type IN ('system','infra')),
		containment_kind   TEXT NOT NULL DEFAULT 'root' CHECK(containment_kind IN ('root','part_of','hosted_by')),
		position_x         REAL NOT NULL DEFAULT 0,
		position_y         REAL NOT NULL DEFAULT 0,
		width              REAL NOT NULL,
		height             REAL NOT NULL,
		scale              REAL NOT NULL DEFAULT 1 CHECK(scale > 0),
		interior_scale     REAL NOT NULL DEFAULT 1 CHECK(interior_scale > 0),
		updated_at         INTEGER NOT NULL,
		PRIMARY KEY(sheet_id, node_id)
	);
	CREATE INDEX IF NOT EXISTS sheet_layouts_parent
		ON sheet_layouts(sheet_id, parent_node_type, parent_node_id);
	CREATE TRIGGER IF NOT EXISTS floor_layout_cleanup_system AFTER DELETE ON systems BEGIN
		DELETE FROM floor_layouts WHERE node_type='system' AND node_id=OLD.id;
		UPDATE floor_layouts SET parent_node_id=NULL, parent_node_type=NULL, containment_kind='root'
			WHERE parent_node_type='system' AND parent_node_id=OLD.id;
	END;
	CREATE TRIGGER IF NOT EXISTS floor_layout_cleanup_file AFTER DELETE ON files BEGIN
		DELETE FROM floor_layouts WHERE node_type='file' AND node_id=OLD.id;
	END;
	CREATE TRIGGER IF NOT EXISTS floor_layout_cleanup_infra AFTER DELETE ON infra_nodes BEGIN
		DELETE FROM floor_layouts WHERE node_type='infra' AND node_id=OLD.id;
		UPDATE floor_layouts SET parent_node_id=NULL, parent_node_type=NULL, containment_kind='root'
			WHERE parent_node_type='infra' AND parent_node_id=OLD.id;
	END;
	CREATE TRIGGER IF NOT EXISTS sheet_layout_cleanup_system AFTER DELETE ON systems BEGIN
		DELETE FROM sheet_layouts WHERE node_type='system' AND node_id=OLD.id;
		UPDATE sheet_layouts SET parent_node_id=NULL, parent_node_type=NULL, containment_kind='root'
			WHERE parent_node_type='system' AND parent_node_id=OLD.id;
	END;
	CREATE TRIGGER IF NOT EXISTS sheet_layout_cleanup_file AFTER DELETE ON files BEGIN
		DELETE FROM sheet_layouts WHERE node_type='file' AND node_id=OLD.id;
	END;
	CREATE TRIGGER IF NOT EXISTS sheet_layout_cleanup_infra AFTER DELETE ON infra_nodes BEGIN
		DELETE FROM sheet_layouts WHERE node_type='infra' AND node_id=OLD.id;
		UPDATE sheet_layouts SET parent_node_id=NULL, parent_node_type=NULL, containment_kind='root'
			WHERE parent_node_type='infra' AND parent_node_id=OLD.id;
	END;
	`

	if _, err := db.Exec(schema); err != nil {
		return err
	}

	// Preserve Floor containment when the sheet override column is first added
	// to an existing database. On later starts the duplicate-column result skips
	// this backfill, so an intentional NULL (sheet-root placement) stays NULL.
	if _, err := db.Exec(`ALTER TABLE sheet_elements ADD COLUMN parent_system_id TEXT`); err == nil {
		if _, err := db.Exec(`
			UPDATE sheet_elements
			SET parent_system_id = CASE
				WHEN file_id IS NOT NULL THEN (SELECT system_id FROM files WHERE files.id = sheet_elements.file_id)
				WHEN system_id IS NOT NULL THEN (SELECT parent_id FROM systems WHERE systems.id = sheet_elements.system_id)
				ELSE NULL
			END`); err != nil {
			return fmt.Errorf("backfill sheet containment: %w", err)
		}
	} else if !strings.Contains(err.Error(), "duplicate column name") {
		return fmt.Errorf("migration: sheet parent override: %w", err)
	}

	// Additive column migrations - SQLite has no IF NOT EXISTS for columns;
	// we attempt each ALTER and ignore "duplicate column name" errors.
	for _, col := range []string{
		`ALTER TABLE systems ADD COLUMN width  REAL`,
		`ALTER TABLE systems ADD COLUMN height REAL`,
		`ALTER TABLE files   ADD COLUMN width  REAL`,
		`ALTER TABLE files   ADD COLUMN height REAL`,
		// Unified shape vocabulary (docs/history/UML_UX_PLAN.md Rev 2b): shape is a SEMANTIC
		// role inferred at index time ('', 'class', 'cylinder', 'hexagon');
		// display_name is the class-first title (dominant class ≈ filename);
		// shape_override wins over inference when the user/agent sets it.
		`ALTER TABLE files ADD COLUMN shape          TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE files ADD COLUMN shape_override TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE files ADD COLUMN display_name   TEXT NOT NULL DEFAULT ''`,
		// Morning Delta watermark: the moment the user last acknowledged the
		// structural journal. Zero means never reviewed.
		`ALTER TABLE workspaces ADD COLUMN delta_reviewed_at INTEGER NOT NULL DEFAULT 0`,
		// Links a structural change to the work an agent declared it was doing.
		`ALTER TABLE structural_events ADD COLUMN session_id TEXT NOT NULL DEFAULT ''`,
		// Work-session ownership allows independent MCP clients to narrate work
		// concurrently. Focus is the durable scope used for honest attribution
		// and for live presence on the canvas.
		`ALTER TABLE work_sessions ADD COLUMN owner_key TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE work_sessions ADD COLUMN focus_system_ids TEXT NOT NULL DEFAULT '[]'`,
		`ALTER TABLE work_sessions ADD COLUMN focus_file_ids TEXT NOT NULL DEFAULT '[]'`,
		// An investigation is flushed periodically while recording, so a crash
		// cannot silently discard it. Rows still marked 'recording' when no
		// recorder is live were interrupted, and are reported as such.
		`ALTER TABLE investigations ADD COLUMN status TEXT NOT NULL DEFAULT 'saved'`,
		`ALTER TABLE investigations ADD COLUMN origin TEXT NOT NULL DEFAULT 'agent'`,
		// Retired file heat columns, retained for compatibility with older builds.
		`ALTER TABLE files ADD COLUMN activity_score REAL    NOT NULL DEFAULT 0`,
		`ALTER TABLE files ADD COLUMN activity_at    INTEGER NOT NULL DEFAULT 0`,
		// File content identity for change detection and move tracking.
		`ALTER TABLE files ADD COLUMN content_hash   TEXT    NOT NULL DEFAULT ''`,
		// Per-symbol content identity lets live relationship choreography
		// distinguish a connected function edit from an unrelated file write.
		`ALTER TABLE symbols ADD COLUMN body_hash TEXT NOT NULL DEFAULT ''`,
		// Classifier contract version. A bump triggers a one-time semantic
		// reclassification without reparsing source files.
		`ALTER TABLE roots ADD COLUMN classifier_version INTEGER NOT NULL DEFAULT 0`,
		// Source-boundary decisions are first-class persisted project state.
		// An empty JSON array is a valid completed "include everything" choice.
		`ALTER TABLE roots ADD COLUMN ignored_paths_json TEXT NOT NULL DEFAULT '[]'`,
		`ALTER TABLE roots ADD COLUMN source_boundaries_reviewed_at INTEGER`,
		// Git worktrees are live roots. Existing roots stay active by default and
		// are identified as primary on the next workspace reconciliation.
		`ALTER TABLE roots ADD COLUMN branch TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE roots ADD COLUMN head_commit TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE roots ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE roots ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`,
		// The primary root falls back to the legacy workspace watermark while
		// this remains NULL; no existing acknowledgement is rewritten.
		`ALTER TABLE roots ADD COLUMN delta_reviewed_at INTEGER`,
		// The checkout someone chose to show on the Floor (GIT_AND_PROJECT_SHAPES).
		`ALTER TABLE roots ADD COLUMN is_focused INTEGER NOT NULL DEFAULT 0`,
		// A repository's frame inside a project of several (GIT_AND_PROJECT_SHAPES).
		`ALTER TABLE systems ADD COLUMN kind TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE annotations ADD COLUMN width REAL NOT NULL DEFAULT 260`,
		`ALTER TABLE annotations ADD COLUMN height REAL NOT NULL DEFAULT 180`,
		`ALTER TABLE annotations ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE annotations ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE annotations ADD COLUMN updated_by TEXT NOT NULL DEFAULT ''`,
		// Parallel-agent history is stamped at write time. NULL deliberately
		// remains the legacy representation and resolves to the primary root.
		`ALTER TABLE structural_events ADD COLUMN root_id TEXT`,
		`ALTER TABLE structural_events ADD COLUMN branch TEXT`,
		`ALTER TABLE work_sessions ADD COLUMN root_id TEXT`,
		`ALTER TABLE work_sessions ADD COLUMN branch TEXT`,
		`ALTER TABLE work_sessions ADD COLUMN message_id TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE agent_actions ADD COLUMN root_id TEXT`,
		`ALTER TABLE agent_actions ADD COLUMN branch TEXT`,
		// Planned UML authoring: semantic shape + user color (REVISION 2 UX)
		`ALTER TABLE planned_nodes ADD COLUMN shape TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE planned_nodes ADD COLUMN color TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE planned_nodes ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}'`,
		`ALTER TABLE planned_nodes ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'approved'`,
		// Sheet-local containment for planned elements.
		`ALTER TABLE planned_nodes ADD COLUMN parent_system_id TEXT`,
		`ALTER TABLE planned_nodes ADD COLUMN width REAL`,
		`ALTER TABLE planned_nodes ADD COLUMN height REAL`,
		`ALTER TABLE planned_nodes ADD COLUMN scale REAL NOT NULL DEFAULT 1`,
		`ALTER TABLE canvas_outbox ADD COLUMN sheet_context TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE canvas_outbox ADD COLUMN build_spec TEXT NOT NULL DEFAULT ''`,
		// New canvas work orders require an explicit ID in the receiving chat.
		// Existing messages remain open so older MCP clients can drain them.
		`ALTER TABLE canvas_outbox ADD COLUMN delivery_mode TEXT NOT NULL DEFAULT 'open'`,
		// A request is a turn in a conversation. A message from before threads
		// is a conversation of one, so nothing is hidden or regrouped.
		`ALTER TABLE canvas_outbox ADD COLUMN thread_id TEXT NOT NULL DEFAULT ''`,
		// A turn sent with /plan plans without changing files.
		`ALTER TABLE canvas_outbox ADD COLUMN plan INTEGER NOT NULL DEFAULT 0`,
		// An open turn may be meant for the watching session of one host.
		`ALTER TABLE canvas_outbox ADD COLUMN target_host TEXT NOT NULL DEFAULT ''`,
		`UPDATE canvas_outbox SET thread_id=id WHERE thread_id=''`,
		`CREATE INDEX IF NOT EXISTS canvas_outbox_thread ON canvas_outbox(workspace_id, thread_id, created_at)`,
		`ALTER TABLE sheet_elements ADD COLUMN design_metadata TEXT NOT NULL DEFAULT '{}'`,
		// An agent's proposed move (a member under a new parent) and relationship
		// wait for the human like its planned nodes do. '' on an element means
		// it is context, not a proposed move.
		`ALTER TABLE sheet_elements ADD COLUMN approval_status TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE planned_edges ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'approved'`,
		`ALTER TABLE planned_edges ADD COLUMN created_by TEXT NOT NULL DEFAULT 'user'`,
		// A sheet can propose renaming an existing system; the rename has its
		// own decision, apart from any move of the same system.
		`ALTER TABLE sheet_elements ADD COLUMN proposed_name TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE sheet_elements ADD COLUMN rename_status TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE sheet_elements ADD COLUMN scale REAL NOT NULL DEFAULT 1`,
		// Migrate the original shape-overloaded stencil kinds to explicit semantics.
		`UPDATE planned_nodes SET kind='data_store' WHERE kind='class' AND shape='cylinder'`,
		`UPDATE planned_nodes SET kind='service' WHERE kind='class' AND shape='hexagon'`,
		// Infra layer (docs/INFRA.md Phase I1)
		`ALTER TABLE infra_nodes  ADD COLUMN category    TEXT NOT NULL DEFAULT 'api'`,
		`ALTER TABLE infra_nodes  ADD COLUMN provider    TEXT NOT NULL DEFAULT 'generic'`,
		`ALTER TABLE infra_nodes  ADD COLUMN service     TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE infra_nodes  ADD COLUMN subtype     TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE infra_nodes  ADD COLUMN status      TEXT NOT NULL DEFAULT 'confirmed'`,
		`ALTER TABLE infra_nodes  ADD COLUMN detected_by TEXT`,
		`ALTER TABLE dependencies ADD COLUMN evidence    TEXT`,
		// Infra layer, local-development plan (docs/INFRA.md L1).
		`ALTER TABLE dependencies ADD COLUMN target_item TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE dependencies ADD COLUMN status      TEXT NOT NULL DEFAULT 'confirmed'`,
		`ALTER TABLE infra_nodes  ADD COLUMN implementations TEXT`,
		`ALTER TABLE infra_nodes  ADD COLUMN policies        TEXT`,
		// Interior compression is a distinct property from a frame's own scale.
		// Existing rows default to 1, which is exactly "does not compress".
		`ALTER TABLE floor_layouts ADD COLUMN interior_scale REAL NOT NULL DEFAULT 1`,
		// The hosting infra node (Railway, Docker, ...) a proposed top-level
		// system runs on; Finish Review records it as the system's deployment.
		`ALTER TABLE architecture_proposal_systems ADD COLUMN host_ref_id TEXT NOT NULL DEFAULT ''`,
		// Which of several nodes of one service this is ("llm-manager" for one
		// Docker container of many); the name stays the service's.
		`ALTER TABLE infra_nodes ADD COLUMN subtitle TEXT NOT NULL DEFAULT ''`,
		// Subtitles a mapping agent gives the hosts it uses, {hostId: subtitle}.
		`ALTER TABLE architecture_proposal_drafts ADD COLUMN host_labels TEXT NOT NULL DEFAULT '{}'`,
		// Who placed a Floor layout row. Rows from before default to 'hand', so
		// nothing already on someone's map moves.
		`ALTER TABLE floor_layouts ADD COLUMN placed_by TEXT NOT NULL DEFAULT 'hand' CHECK(placed_by IN ('auto','hand'))`,
		// The #rrggbb a proposed system takes when approved; '' for none.
		`ALTER TABLE architecture_proposal_systems ADD COLUMN color TEXT NOT NULL DEFAULT ''`,
	} {
		if _, err := db.Exec(col); err != nil {
			// "duplicate column name" means the column already exists - safe to ignore
			if !strings.Contains(err.Error(), "duplicate column name") {
				return fmt.Errorf("migration: %s: %w", col, err)
			}
		}
	}
	if err := migrateTurnPlan(db); err != nil {
		return fmt.Errorf("migrate turn plan: %w", err)
	}
	if err := migrateInbox(db); err != nil {
		return fmt.Errorf("migrate inbox: %w", err)
	}
	if err := migrateSheetWork(db); err != nil {
		return err
	}
	if err := migrateCodeChecks(db); err != nil {
		return fmt.Errorf("migrate work order code checks: %w", err)
	}
	if err := migrateSheetRemovals(db); err != nil {
		return fmt.Errorf("migrate sheet removals: %w", err)
	}
	if err := migrateBranchMaps(db); err != nil {
		return fmt.Errorf("migrate branch maps: %w", err)
	}
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS nested_branch_maps (
        root_id TEXT PRIMARY KEY REFERENCES roots(id) ON DELETE CASCADE,
        state_json TEXT NOT NULL
    )`); err != nil {
		return fmt.Errorf("migrate nested branch maps: %w", err)
	}
	// Item-level infra edges: "writes orders" and "writes customers" are two
	// relationships, so the unique key includes target_item.
	if _, err := db.Exec(`
		DROP INDEX IF EXISTS dependencies_unique;
		CREATE UNIQUE INDEX IF NOT EXISTS dependencies_unique_item
			ON dependencies(src, dst, dependency_type, target_item);
		UPDATE infra_nodes SET category = 'platform', subtype = 'cdn' WHERE category = 'cdn';`); err != nil {
		return fmt.Errorf("infra roles migration: %w", err)
	}
	if err := migrateProposalMembershipDeletes(db); err != nil {
		return fmt.Errorf("migrate proposal memberships: %w", err)
	}
	if err := migrateNoteLayouts(db); err != nil {
		return err
	}
	if _, err := db.Exec(`ALTER TABLE sheet_layouts ADD COLUMN presentation_only INTEGER NOT NULL DEFAULT 0`); err != nil && !strings.Contains(err.Error(), "duplicate column name") {
		return fmt.Errorf("migrate sheet layout presentation: %w", err)
	}
	if err := RepairUnplacedSheetLayouts(db); err != nil {
		return err
	}
	if err := BackfillSheetLayouts(db); err != nil {
		return err
	}
	if _, err := db.Exec(`
		CREATE INDEX IF NOT EXISTS structural_events_root ON structural_events(workspace_id, root_id, ts);
		CREATE INDEX IF NOT EXISTS work_sessions_root ON work_sessions(workspace_id, root_id, started_at);
		CREATE INDEX IF NOT EXISTS work_sessions_message ON work_sessions(workspace_id, message_id, started_at);
		CREATE INDEX IF NOT EXISTS agent_actions_root ON agent_actions(workspace_id, root_id, ts);
	`); err != nil {
		return fmt.Errorf("create branch-history indexes: %w", err)
	}

	// 2026-07: filename-based cylinder/hexagon shape guessing was removed
	// (shape now derives only from proven structure). Purge stale guesses;
	// explicit user/agent choices live in shape_override and are untouched.
	if _, err := db.Exec(`UPDATE files SET shape='' WHERE shape IN ('cylinder','hexagon')`); err != nil {
		return fmt.Errorf("purge guessed shapes: %w", err)
	}

	// The classification job workflow was removed 2026-07 (superseded by the
	// indexer's clustering + the start_review agent flow). Drop its tables.
	if _, err := db.Exec(`
		DROP TABLE IF EXISTS classification_assignments;
		DROP TABLE IF EXISTS classification_jobs`); err != nil {
		return fmt.Errorf("drop classification tables: %w", err)
	}

	// Referential-integrity triggers: `dependencies` is polymorphic (src/dst +
	// type columns), so SQLite cannot enforce foreign keys across it. Without
	// these, deleting a file/system/infra node strands its edges forever.
	if _, err := db.Exec(`
		CREATE TRIGGER IF NOT EXISTS deps_cleanup_on_file_delete
		AFTER DELETE ON files BEGIN
			DELETE FROM dependencies
			WHERE (src = OLD.id AND src_type = 'file') OR (dst = OLD.id AND dst_type = 'file');
		END;
		CREATE TRIGGER IF NOT EXISTS deps_cleanup_on_system_delete
		AFTER DELETE ON systems BEGIN
			DELETE FROM dependencies
			WHERE (src = OLD.id AND src_type = 'system') OR (dst = OLD.id AND dst_type = 'system');
		END;
		CREATE TRIGGER IF NOT EXISTS deps_cleanup_on_infra_delete
		AFTER DELETE ON infra_nodes BEGIN
			DELETE FROM dependencies
			WHERE (src = OLD.id AND src_type = 'infra') OR (dst = OLD.id AND dst_type = 'infra');
		END`); err != nil {
		return fmt.Errorf("create integrity triggers: %w", err)
	}

	// One-time sweep of edges already orphaned before the triggers existed.
	if _, err := db.Exec(`
		DELETE FROM dependencies WHERE
			(src_type='file'   AND src NOT IN (SELECT id FROM files))    OR
			(dst_type='file'   AND dst NOT IN (SELECT id FROM files))    OR
			(src_type='system' AND src NOT IN (SELECT id FROM systems))  OR
			(dst_type='system' AND dst NOT IN (SELECT id FROM systems))  OR
			(src_type='infra'  AND src NOT IN (SELECT id FROM infra_nodes)) OR
			(dst_type='infra'  AND dst NOT IN (SELECT id FROM infra_nodes))`); err != nil {
		return fmt.Errorf("orphaned dependency sweep: %w", err)
	}

	if _, err := db.Exec(`
		CREATE UNIQUE INDEX IF NOT EXISTS systems_unique_name
			ON systems(workspace_id, COALESCE(parent_id, ''), name)`); err != nil {
		return err
	}
	if err := retireInferredSystems(db); err != nil {
		return err
	}
	return colorUncoloredSystems(db)
}

// migrateProposalMembershipDeletes lets a file that a proposal assigned be
// deleted.
//
// A membership's file_id is ON DELETE SET NULL, so the proposal keeps its
// record of the file by path once the file is gone. The original CHECK
// forbade exactly that on 'assign' rows, so deleting any file placed during
// onboarding failed inside the watcher and the file stayed on the map for
// good. SQLite cannot alter a CHECK, so the table is rebuilt once, on one
// connection with foreign keys off: with them on, dropping the old table
// would run its ON DELETE actions.
func migrateProposalMembershipDeletes(db *sql.DB) error {
	var ddl string
	err := db.QueryRow(`SELECT sql FROM sqlite_master WHERE type='table' AND name='architecture_proposal_memberships'`).Scan(&ddl)
	if err != nil {
		return err
	}
	if !strings.Contains(ddl, "file_id IS NOT NULL AND") {
		return nil
	}
	ctx := context.Background()
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, `PRAGMA foreign_keys=OFF`); err != nil {
		return err
	}
	defer conn.ExecContext(ctx, `PRAGMA foreign_keys=ON`) //nolint:errcheck // best effort; the pool reopens connections with the DSN's foreign_keys=on
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit
	for _, stmt := range []string{
		`CREATE TABLE architecture_proposal_memberships_next (
			id TEXT PRIMARY KEY,
			proposal_id TEXT NOT NULL,
			revision INTEGER NOT NULL,
			file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
			root_id TEXT NOT NULL DEFAULT '',
			file_path TEXT NOT NULL,
			target_system_key TEXT NOT NULL DEFAULT '',
			disposition TEXT NOT NULL CHECK(disposition IN ('assign','retain','unassigned','excluded')),
			rationale TEXT NOT NULL DEFAULT '',
			FOREIGN KEY(proposal_id, revision) REFERENCES architecture_proposal_rounds(proposal_id, revision) ON DELETE CASCADE,
			UNIQUE(proposal_id, revision, file_path),
			CHECK(disposition != 'assign' OR length(target_system_key) > 0)
		)`,
		`INSERT INTO architecture_proposal_memberships_next(id,proposal_id,revision,file_id,root_id,file_path,target_system_key,disposition,rationale)
			SELECT id,proposal_id,revision,file_id,root_id,file_path,target_system_key,disposition,rationale FROM architecture_proposal_memberships`,
		`DROP TABLE architecture_proposal_memberships`,
		`ALTER TABLE architecture_proposal_memberships_next RENAME TO architecture_proposal_memberships`,
		`CREATE INDEX IF NOT EXISTS architecture_proposal_memberships_target
			ON architecture_proposal_memberships(proposal_id, revision, target_system_key, disposition)`,
	} {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	var violations int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM pragma_foreign_key_check('architecture_proposal_memberships')`).Scan(&violations); err != nil {
		return err
	}
	if violations > 0 {
		return fmt.Errorf("%d proposal memberships reference missing rows", violations)
	}
	return tx.Commit()
}

// migrateTurnPlan replaces the mode column ("propose" for a /plan turn, "build"
// or the retired "ask" otherwise) with the plan flag it always meant.
func migrateTurnPlan(db *sql.DB) error {
	var hasMode int
	if err := db.QueryRow(`SELECT count(*) FROM pragma_table_info('canvas_outbox') WHERE name='mode'`).Scan(&hasMode); err != nil || hasMode == 0 {
		return err
	}
	_, err := db.Exec(`
		UPDATE canvas_outbox SET plan = 1 WHERE mode = 'propose';
		ALTER TABLE canvas_outbox DROP COLUMN mode;`)
	return err
}
