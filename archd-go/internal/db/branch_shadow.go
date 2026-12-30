package db

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// ─── Materializing a map into the live tables ─────────────────────────────────

// MaterializedMap reports what writing a map into the tables did.
type MaterializedMap struct {
	Changed bool
	// Pending are file memberships whose files the tables do not hold yet.
	Pending map[string]string
}

// MaterializeMap writes a branch's map into the systems and file memberships
// of conn's tables. It is not an edit: nothing is journaled, and foreign keys
// are off so a system the branch does not have is removed without clearing
// sheets and history that refer to it on other branches.
func MaterializeMap(ctx context.Context, conn *sql.Conn, workspaceID, rootID string, model MapModel) (MaterializedMap, error) {
	return writeMap(ctx, conn, func(tx *sql.Tx) (MaterializedMap, error) {
		return materializeMapTx(tx, workspaceID, rootID, model)
	})
}

func writeMap(ctx context.Context, conn *sql.Conn, apply func(*sql.Tx) (MaterializedMap, error)) (MaterializedMap, error) {
	result := MaterializedMap{Pending: map[string]string{}}
	if _, err := conn.ExecContext(ctx, `PRAGMA foreign_keys=OFF`); err != nil {
		return result, err
	}
	defer conn.ExecContext(ctx, `PRAGMA foreign_keys=ON`) //nolint:errcheck // the pool reopens connections with foreign_keys=on
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer tx.Rollback() //nolint:errcheck
	result, err = apply(tx)
	if err != nil {
		return result, err
	}
	return result, tx.Commit()
}

func materializeMapTx(tx *sql.Tx, workspaceID, rootID string, model MapModel) (MaterializedMap, error) {
	result := MaterializedMap{Pending: map[string]string{}}
	existing, err := GetSystems(tx, workspaceID)
	if err != nil {
		return result, err
	}
	stored := make(map[string]System, len(existing))
	for _, system := range existing {
		stored[system.ID] = system
	}
	now := time.Now().UnixMilli()
	for _, id := range model.SystemIDs() {
		want := systemFromMap(model, id, workspaceID)
		have, exists := stored[id]
		if !exists {
			if _, err := tx.Exec(`
				INSERT INTO systems (id, workspace_id, name, parent_id, source, color, description, agent_notes,
				                     depth, position_x, position_y, created_at, updated_at, kind)
				VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?,?)`,
				id, workspaceID, want.Name, want.ParentID, want.Source, want.Color, want.Description,
				want.AgentNotes, want.Depth, now, now, want.Kind); err != nil {
				return result, err
			}
			result.Changed = true
			continue
		}
		if have.Name == want.Name && sameID(have.ParentID, want.ParentID) && have.Source == want.Source &&
			sameText(have.Color, want.Color) && sameText(have.Description, want.Description) &&
			sameText(have.AgentNotes, want.AgentNotes) && have.Depth == want.Depth && have.Kind == want.Kind {
			continue
		}
		if _, err := tx.Exec(`
			UPDATE systems SET name=?, parent_id=?, source=?, color=?, description=?, agent_notes=?,
			                   depth=?, kind=?, updated_at=?
			WHERE id=? AND workspace_id=?`,
			want.Name, want.ParentID, want.Source, want.Color, want.Description, want.AgentNotes,
			want.Depth, want.Kind, now, id, workspaceID); err != nil {
			return result, err
		}
		if !sameID(have.ParentID, want.ParentID) {
			// Geometry measured against the old parent means nothing in the new one.
			if _, err := tx.Exec(`DELETE FROM floor_layouts WHERE workspace_id=? AND node_type='system' AND node_id=?`,
				workspaceID, id); err != nil {
				return result, err
			}
		}
		result.Changed = true
	}
	for id := range stored {
		if model.has(id) {
			continue
		}
		if _, err := tx.Exec(`DELETE FROM systems WHERE id=? AND workspace_id=?`, id, workspaceID); err != nil {
			return result, err
		}
		result.Changed = true
	}

	type fileRow struct {
		id, relPath string
		systemID    string
	}
	rows, err := tx.Query(`SELECT id, rel_path, COALESCE(system_id, '') FROM files WHERE root_id = ?`, rootID)
	if err != nil {
		return result, err
	}
	files := []fileRow{}
	for rows.Next() {
		var row fileRow
		if err := rows.Scan(&row.id, &row.relPath, &row.systemID); err != nil {
			rows.Close()
			return result, err
		}
		row.relPath = filepath.ToSlash(row.relPath)
		files = append(files, row)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return result, err
	}
	present := make(map[string]bool, len(files))
	for _, file := range files {
		present[file.relPath] = true
		want := file.systemID
		if value, known := model[mapFileKey(file.relPath)]; known {
			want = MapFileSystem(value)
		} else if want != "" && !model.has(want) {
			want = ""
		}
		if want == file.systemID {
			continue
		}
		if err := setFileSystem(tx, workspaceID, file.id, want); err != nil {
			return result, err
		}
		result.Changed = true
	}
	for key, value := range model {
		if relPath, ok := MapKeyFile(key); ok && !present[relPath] {
			result.Pending[relPath] = value
		}
	}
	// Files on other roots of the project cannot point at a removed system.
	if _, err := tx.Exec(`
		UPDATE files SET system_id = NULL
		WHERE system_id IS NOT NULL AND system_id NOT IN (SELECT id FROM systems)
		  AND root_id IN (SELECT id FROM roots WHERE workspace_id = ?)`, workspaceID); err != nil {
		return result, err
	}
	return result, nil
}

// ApplyPendingFiles places files that arrived after a branch switch where
// the branch's map has them. It returns the memberships still waiting.
func ApplyPendingFiles(database *sql.DB, workspaceID, rootID string, pending map[string]string) (map[string]string, bool, error) {
	if len(pending) == 0 {
		return pending, false, nil
	}
	tx, err := database.Begin()
	if err != nil {
		return pending, false, err
	}
	defer tx.Rollback() //nolint:errcheck
	rows, err := tx.Query(`SELECT id, rel_path, COALESCE(system_id, '') FROM files WHERE root_id = ?`, rootID)
	if err != nil {
		return pending, false, err
	}
	type fileRow struct{ id, relPath, systemID string }
	files := []fileRow{}
	for rows.Next() {
		var row fileRow
		if err := rows.Scan(&row.id, &row.relPath, &row.systemID); err != nil {
			rows.Close()
			return pending, false, err
		}
		row.relPath = filepath.ToSlash(row.relPath)
		files = append(files, row)
	}
	rows.Close()
	systems := map[string]bool{}
	systemRows, err := tx.Query(`SELECT id FROM systems WHERE workspace_id = ?`, workspaceID)
	if err != nil {
		return pending, false, err
	}
	for systemRows.Next() {
		var id string
		if err := systemRows.Scan(&id); err == nil {
			systems[id] = true
		}
	}
	systemRows.Close()
	left := make(map[string]string, len(pending))
	for relPath, value := range pending {
		left[relPath] = value
	}
	changed := false
	for _, file := range files {
		value, waiting := left[file.relPath]
		if !waiting {
			continue
		}
		delete(left, file.relPath)
		want := MapFileSystem(value)
		if want != "" && !systems[want] {
			continue
		}
		if want == file.systemID {
			continue
		}
		if err := setFileSystem(tx, workspaceID, file.id, want); err != nil {
			return pending, false, err
		}
		changed = true
	}
	return left, changed, tx.Commit()
}

func setFileSystem(tx *sql.Tx, workspaceID, fileID, systemID string) error {
	var target any
	if systemID != "" {
		target = systemID
	}
	if _, err := tx.Exec(`UPDATE files SET system_id=? WHERE id=?`, target, fileID); err != nil {
		return err
	}
	_, err := tx.Exec(`DELETE FROM floor_layouts WHERE workspace_id=? AND node_type='file' AND node_id=?`,
		workspaceID, fileID)
	return err
}

func systemFromMap(model MapModel, id, workspaceID string) System {
	optional := func(field string) *string {
		if value := model[mapSystemKey(id, field)]; value != "" {
			return &value
		}
		return nil
	}
	source := model[mapSystemKey(id, "source")]
	if source == "" {
		source = "user"
	}
	depth := 0
	seen := map[string]bool{id: true}
	for parent := model[mapSystemKey(id, "parent")]; parent != "" && !seen[parent]; parent = model[mapSystemKey(parent, "parent")] {
		seen[parent] = true
		depth++
	}
	return System{
		ID: id, WorkspaceID: workspaceID, Name: model.Name(id), ParentID: optional("parent"),
		Source: source, Kind: model[mapSystemKey(id, "kind")], Color: optional("color"),
		Description: optional("description"), AgentNotes: optional("notes"), Depth: depth,
	}
}

func sameText(a, b *string) bool { return stringOf(a) == stringOf(b) }

// ─── Shadow maps: another branch's map on one connection ──────────────────────

// ShadowMap is a connection whose systems, files and floor_layouts are
// temporary copies holding another branch's map. SQLite resolves an
// unqualified table name to the temporary schema first, so every read and
// meaning edit run on Conn sees that branch's map, and the live tables are
// untouched. History written on Conn (structural_events) is real.
type ShadowMap struct {
	Conn        *sql.Conn
	ctx         context.Context
	workspaceID string
	rootID      string
}

// ShadowFiles are how a branch's files differ from the Floor's checkout.
type ShadowFiles struct {
	// Root is the branch's checkout folder, for the new files' paths.
	Root    string
	Added   []string
	Deleted []string
}

var shadowTables = []string{"systems", "files", "floor_layouts"}

var (
	ddlHead       = regexp.MustCompile(`(?is)^\s*CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?("?)(\w+)("?)`)
	ddlReferences = regexp.MustCompile(`(?is)\s+REFERENCES\s+"?\w+"?\s*\([^)]*\)(\s+ON\s+(DELETE|UPDATE)\s+(SET\s+NULL|SET\s+DEFAULT|CASCADE|RESTRICT|NO\s+ACTION))*`)
	ddlForeignKey = regexp.MustCompile(`(?is),\s*FOREIGN\s+KEY\s*\([^)]*\)`)
)

// ShadowFileID names a file that only another branch has.
func ShadowFileID(relPath string) string { return "branch-file:" + filepath.ToSlash(relPath) }

// OpenShadowMap copies the live map's tables into a connection's temporary
// schema and writes model into them. Close it when done.
func OpenShadowMap(
	ctx context.Context, database *sql.DB, workspaceID, rootID string, model MapModel, files ShadowFiles,
) (*ShadowMap, error) {
	conn, err := database.Conn(ctx)
	if err != nil {
		return nil, err
	}
	shadow := &ShadowMap{Conn: conn, ctx: ctx, workspaceID: workspaceID, rootID: rootID}
	if err := shadow.copyTables(); err != nil {
		shadow.Close()
		return nil, err
	}
	if err := shadow.applyFiles(files); err != nil {
		shadow.Close()
		return nil, err
	}
	if _, err := MaterializeMap(ctx, conn, workspaceID, rootID, model); err != nil {
		shadow.Close()
		return nil, err
	}
	return shadow, nil
}

func (s *ShadowMap) copyTables() error {
	for _, table := range shadowTables {
		var ddl string
		if err := s.Conn.QueryRowContext(s.ctx,
			`SELECT sql FROM main.sqlite_master WHERE type='table' AND name=?`, table).Scan(&ddl); err != nil {
			return fmt.Errorf("shadow %s: %w", table, err)
		}
		temp := ddlHead.ReplaceAllString(ddl, "CREATE TEMP TABLE "+table)
		temp = ddlForeignKey.ReplaceAllStringFunc(temp, func(string) string { return "" })
		temp = ddlReferences.ReplaceAllString(temp, "")
		if !strings.HasPrefix(temp, "CREATE TEMP TABLE "+table) {
			return fmt.Errorf("shadow %s: unexpected table definition", table)
		}
		if _, err := s.Conn.ExecContext(s.ctx, `DROP TABLE IF EXISTS temp.`+table); err != nil {
			return err
		}
		if _, err := s.Conn.ExecContext(s.ctx, temp); err != nil {
			return fmt.Errorf("shadow %s: %w", table, err)
		}
		if _, err := s.Conn.ExecContext(s.ctx, `INSERT INTO temp.`+table+` SELECT * FROM main.`+table); err != nil {
			return fmt.Errorf("shadow %s: %w", table, err)
		}
	}
	return nil
}

func (s *ShadowMap) applyFiles(files ShadowFiles) error {
	if len(files.Added) == 0 && len(files.Deleted) == 0 {
		return nil
	}
	rows, err := s.Conn.QueryContext(s.ctx, `SELECT id, rel_path FROM files WHERE root_id = ?`, s.rootID)
	if err != nil {
		return err
	}
	byPath := map[string]string{}
	for rows.Next() {
		var id, relPath string
		if err := rows.Scan(&id, &relPath); err == nil {
			byPath[filepath.ToSlash(relPath)] = id
		}
	}
	rows.Close()
	for _, relPath := range files.Deleted {
		if id, ok := byPath[filepath.ToSlash(relPath)]; ok {
			if _, err := s.Conn.ExecContext(s.ctx, `DELETE FROM files WHERE id = ?`, id); err != nil {
				return err
			}
		}
	}
	now := time.Now().UnixMilli()
	sorted := append([]string(nil), files.Added...)
	sort.Strings(sorted)
	for _, relPath := range sorted {
		relPath = filepath.ToSlash(relPath)
		if _, exists := byPath[relPath]; exists {
			continue
		}
		absolute := filepath.Join(files.Root, filepath.FromSlash(relPath))
		if files.Root == "" {
			absolute = path.Clean(relPath)
		}
		if _, err := s.Conn.ExecContext(s.ctx, `
			INSERT INTO files (id, root_id, path, rel_path, language, indexed_at) VALUES (?,?,?,?,?,?)`,
			ShadowFileID(relPath), s.rootID, absolute, relPath, languageOfPath(relPath), now); err != nil {
			return err
		}
	}
	return nil
}

// Read returns the branch's map as the shadow tables now hold it.
func (s *ShadowMap) Read() (MapModel, map[string]bool, error) {
	return ReadLiveMap(connReader{s.ctx, s.Conn}, s.workspaceID, s.rootID)
}

// Close drops the temporary tables and returns the connection.
func (s *ShadowMap) Close() {
	if s.Conn == nil {
		return
	}
	clean := true
	for _, table := range shadowTables {
		if _, err := s.Conn.ExecContext(context.Background(), `DROP TABLE IF EXISTS temp.`+table); err != nil {
			clean = false
		}
	}
	if !clean {
		// A connection still holding shadow tables must never serve the live
		// map: take it out of the pool.
		_ = s.Conn.Raw(func(any) error { return driver.ErrBadConn })
	}
	_ = s.Conn.Close()
	s.Conn = nil
}

// connReader lets the shared readers run on one connection.
type connReader struct {
	ctx  context.Context
	conn *sql.Conn
}

func (c connReader) Query(query string, args ...any) (*sql.Rows, error) {
	return c.conn.QueryContext(c.ctx, query, args...)
}

func (c connReader) QueryRow(query string, args ...any) *sql.Row {
	return c.conn.QueryRowContext(c.ctx, query, args...)
}

func languageOfPath(relPath string) string {
	switch strings.ToLower(path.Ext(relPath)) {
	case ".go":
		return "go"
	case ".ts", ".tsx":
		return "typescript"
	case ".js", ".jsx", ".mjs", ".cjs":
		return "javascript"
	case ".py":
		return "python"
	case ".rs":
		return "rust"
	case ".java":
		return "java"
	case ".rb":
		return "ruby"
	case ".php":
		return "php"
	case ".cs":
		return "csharp"
	}
	return "unknown"
}

// ─── Turning map differences into meaning edits ───────────────────────────────

// MapChangesToEdits turns merged changes into the meaning edits that make
// them, so a merge into a map is journaled, reviewable and undoable like any
// other edit. after is the target's map with the changes applied; fileIDs
// names the target's files by path. Files the target does not hold are
// returned as pending memberships instead.
func MapChangesToEdits(changes MapLayer, before, after MapModel, fileIDs map[string]string) ([]MeaningEdit, map[string]string) {
	pending := map[string]string{}
	created, deleted := []string{}, []string{}
	touched := map[string]map[string]bool{}
	assign := map[string][]string{}
	for key := range changes {
		if relPath, ok := MapKeyFile(key); ok {
			target := after[key]
			if target == "" {
				continue
			}
			id, present := fileIDs[relPath]
			if !present {
				pending[relPath] = target
				continue
			}
			assign[MapFileSystem(target)] = append(assign[MapFileSystem(target)], id)
			continue
		}
		id, field, ok := MapKeySystem(key)
		if !ok {
			continue
		}
		switch {
		case field == "exists" && after.has(id) && !before.has(id):
			created = append(created, id)
		case field == "exists" && !after.has(id) && before.has(id):
			deleted = append(deleted, id)
		default:
			if touched[id] == nil {
				touched[id] = map[string]bool{}
			}
			touched[id][field] = true
		}
	}
	depthOf := func(model MapModel, id string) int {
		depth := 0
		seen := map[string]bool{id: true}
		for parent := model[mapSystemKey(id, "parent")]; parent != "" && !seen[parent]; parent = model[mapSystemKey(parent, "parent")] {
			seen[parent] = true
			depth++
		}
		return depth
	}
	optional := func(value string) *string {
		if value == "" {
			return nil
		}
		return &value
	}
	edits := []MeaningEdit{}
	sort.Slice(created, func(i, j int) bool {
		di, dj := depthOf(after, created[i]), depthOf(after, created[j])
		return di < dj || (di == dj && created[i] < created[j])
	})
	isNew := map[string]bool{}
	for _, id := range created {
		isNew[id] = true
	}
	for _, id := range created {
		parent := after[mapSystemKey(id, "parent")]
		edits = append(edits, MeaningEdit{
			Op: MeaningCreate, SystemID: id, Name: after.Name(id), ParentID: optional(parent),
			Description: optional(after[mapSystemKey(id, "description")]),
			Color:       optional(after[mapSystemKey(id, "color")]),
			agentNotes:  optional(after[mapSystemKey(id, "notes")]),
		})
	}
	ids := make([]string, 0, len(touched))
	for id := range touched {
		if after.has(id) && !isNew[id] {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	for _, id := range ids {
		fields := touched[id]
		if fields["name"] && after.Name(id) != "" {
			edits = append(edits, MeaningEdit{Op: MeaningRename, SystemID: id, Name: after.Name(id)})
		}
		if fields["description"] {
			description := after[mapSystemKey(id, "description")]
			edits = append(edits, MeaningEdit{Op: MeaningDescribe, SystemID: id, Description: &description})
		}
	}
	for _, id := range ids {
		if touched[id]["parent"] {
			parent := after[mapSystemKey(id, "parent")]
			edits = append(edits, MeaningEdit{Op: MeaningNest, SystemID: id, ParentID: &parent})
		}
	}
	targets := make([]string, 0, len(assign))
	for target := range assign {
		targets = append(targets, target)
	}
	sort.Strings(targets)
	for _, target := range targets {
		files := assign[target]
		sort.Strings(files)
		edits = append(edits, MeaningEdit{Op: MeaningAssign, SystemID: target, FileIDs: files})
	}
	// Deepest first, so a removed system's removed children go before it.
	sort.Slice(deleted, func(i, j int) bool {
		di, dj := depthOf(before, deleted[i]), depthOf(before, deleted[j])
		return di > dj || (di == dj && deleted[i] < deleted[j])
	})
	for _, id := range deleted {
		edits = append(edits, MeaningEdit{Op: MeaningUngroup, SystemID: id})
	}
	// The merged map's colors stand, also where an edit above gave one.
	for _, id := range after.SystemIDs() {
		if isNew[id] || touched[id]["color"] || touched[id]["parent"] {
			edits = append(edits, MeaningEdit{
				Op: meaningColor, SystemID: id, Color: optional(after[mapSystemKey(id, "color")]), fromBranch: true,
			})
		}
	}
	return edits, pending
}
