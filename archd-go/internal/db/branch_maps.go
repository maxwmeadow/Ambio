package db

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Branch maps (DECISIONS 2026-11-24): every branch has its own map. A
// branch's map is the map of the branch it was cut from with a layer of its
// own changes on top, so it keeps receiving its parent's later changes, and
// merging the code brings the layer into the target's map.
//
// Only authored meaning branches: which systems exist, their names, nesting
// and descriptions, and which system each file belongs to. Files and
// dependencies already come from each checkout's code, and camera, panels and
// layout are the project's.
//
// The live tables (systems, files.system_id) always hold the map of the
// branch on the Floor. A map is flattened into keys so layers, captures and
// merges are the same small operations on strings:
//
//	s/<id>/exists       "1" while the system exists
//	s/<id>/name         its name
//	s/<id>/parent       its parent's ID, absent at the top level
//	s/<id>/description  its description
//	s/<id>/color, kind, source, notes
//	f/<rel path>        the system the file belongs to, or "~" for none
//
// An absent key is the empty value. An absent file key means the map does
// not know the file (it never saw it), which is not the same as "~".

const (
	mapFileUnassigned = "~"
	mapSystemPrefix   = "s/"
	mapFilePrefix     = "f/"
)

// MapModel is one branch's map, flattened.
type MapModel map[string]string

// LayerEntry is one key a branch changed: From is its parent's value when the
// branch first changed it (the merge base), To is the branch's value.
type LayerEntry struct {
	From string `json:"from"`
	To   string `json:"to"`
	// Requires records the Git blobs of uncommitted files this decision
	// used. Older layers have no such evidence. Only local IDs are stored.
	Requires map[string]string `json:"requires,omitempty"`
	// Since is the checkout's commit when Requires was recorded. A commit
	// after it that changes a required file carried the decision's code.
	Since string `json:"since,omitempty"`
}

func (entry LayerEntry) Equal(other LayerEntry) bool {
	return entry.From == other.From && entry.To == other.To && entry.Since == other.Since && maps.Equal(entry.Requires, other.Requires)
}

// MapLayer is what a branch changed over its parent's map.
type MapLayer map[string]LayerEntry

// DetachedMapPrefix separates a checkout at a revision from a named ref.
const DetachedMapPrefix = "@detached:"

// BranchMap is one branch's stored layer.
type BranchMap struct {
	WorkspaceID string   `json:"workspaceId"`
	Branch      string   `json:"branch"`
	Parent      string   `json:"parent"`
	Layer       MapLayer `json:"-"`
	ForkCommit  string   `json:"forkCommit"`
	Origin      string   `json:"-"` // fingerprint of Git's creation record, or a witnessed absence
	MergedInto  string   `json:"mergedInto,omitempty"`
	MergedAt    int64    `json:"mergedAt,omitempty"`
	// Dismissed is set when the person chose not to bring a branch's map in.
	Dismissed bool  `json:"dismissed,omitempty"`
	CreatedAt int64 `json:"createdAt"`
	UpdatedAt int64 `json:"updatedAt"`
}

// BranchMapState says which branch's map the live tables hold.
type BranchMapState struct {
	WorkspaceID string
	LiveBranch  string
	RootBranch  string
	// Pending are file memberships of the live map whose files are not in
	// the live tables yet (a branch switch indexes them afterwards).
	Pending map[string]string
}

// BranchMapConflict is a key two branches changed differently. Ours is the
// target's value, Theirs the merged branch's.
type BranchMapConflict struct {
	WorkspaceID string `json:"-"`
	Into        string `json:"into"`
	From        string `json:"from"`
	Key         string `json:"key"`
	Base        string `json:"base"`
	Ours        string `json:"ours"`
	Theirs      string `json:"theirs"`
	CreatedAt   int64  `json:"createdAt"`
}

func migrateBranchMaps(db *sql.DB) error {
	_, err := db.Exec(`
	CREATE TABLE IF NOT EXISTS branch_maps (
		workspace_id TEXT NOT NULL,
		branch       TEXT NOT NULL,
		parent       TEXT NOT NULL DEFAULT '',
		layer_json   TEXT NOT NULL DEFAULT '{}',
		fork_commit  TEXT NOT NULL DEFAULT '',
		merged_into  TEXT NOT NULL DEFAULT '',
		merged_at    INTEGER NOT NULL DEFAULT 0,
		dismissed    INTEGER NOT NULL DEFAULT 0,
		created_at   INTEGER NOT NULL,
		updated_at   INTEGER NOT NULL,
		PRIMARY KEY (workspace_id, branch)
	);
	CREATE TABLE IF NOT EXISTS branch_map_state (
		workspace_id TEXT PRIMARY KEY,
		live_branch  TEXT NOT NULL,
		root_branch  TEXT NOT NULL,
		pending_json TEXT NOT NULL DEFAULT '{}',
		updated_at   INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS branch_map_conflicts (
		workspace_id TEXT NOT NULL,
		into_branch  TEXT NOT NULL,
		from_branch  TEXT NOT NULL,
		key          TEXT NOT NULL,
		base         TEXT NOT NULL DEFAULT '',
		ours         TEXT NOT NULL DEFAULT '',
		theirs       TEXT NOT NULL DEFAULT '',
		created_at   INTEGER NOT NULL,
		PRIMARY KEY (workspace_id, into_branch, key)
	);`)
	if err != nil {
		return err
	}
	var hasOrigin bool
	if err := db.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('branch_maps') WHERE name='origin')`).Scan(&hasOrigin); err != nil {
		return err
	}
	if !hasOrigin {
		_, err = db.Exec(`ALTER TABLE branch_maps ADD COLUMN origin TEXT NOT NULL DEFAULT ''`)
	}
	return err
}

// ─── Keys ─────────────────────────────────────────────────────────────────────

func mapSystemKey(id, field string) string { return mapSystemPrefix + id + "/" + field }
func mapFileKey(relPath string) string {
	return mapFilePrefix + filepath.ToSlash(relPath)
}

// MapFileKey is the key that says which system a file is in.
func MapFileKey(relPath string) string { return mapFileKey(relPath) }

// MapKeySystem splits a system key into its system and field.
func MapKeySystem(key string) (id, field string, ok bool) {
	rest, found := strings.CutPrefix(key, mapSystemPrefix)
	if !found {
		return "", "", false
	}
	slash := strings.LastIndex(rest, "/")
	if slash <= 0 {
		return "", "", false
	}
	return rest[:slash], rest[slash+1:], true
}

// MapKeyFile returns the file a file key names.
func MapKeyFile(key string) (string, bool) {
	return strings.CutPrefix(key, mapFilePrefix)
}

// MapFileSystem reads a file value: its system, or "" for none.
func MapFileSystem(value string) string {
	if value == mapFileUnassigned {
		return ""
	}
	return value
}

// SystemIDs lists the systems the map holds.
func (m MapModel) SystemIDs() []string {
	ids := []string{}
	for key, value := range m {
		if id, field, ok := MapKeySystem(key); ok && field == "exists" && value != "" {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	return ids
}

func (m MapModel) has(id string) bool { return m[mapSystemKey(id, "exists")] != "" }

// Name is a system's name in this map.
func (m MapModel) Name(id string) string { return m[mapSystemKey(id, "name")] }

// SystemValues gives conflict review a stable view of the whole system,
// including fields that did not clash when the merge was first attempted.
func (m MapModel) SystemValues(id string) []string {
	values := []string{}
	for _, field := range []string{"exists", "name", "parent", "description", "color", "kind", "source", "notes"} {
		values = append(values, m[mapSystemKey(id, field)])
	}
	return values
}

func (m MapModel) clone() MapModel {
	out := make(MapModel, len(m))
	for key, value := range m {
		out[key] = value
	}
	return out
}

func (m MapModel) set(key, value string) {
	if value == "" {
		delete(m, key)
		return
	}
	m[key] = value
}

// ─── Reading the live map ─────────────────────────────────────────────────────

// ReadLiveMap reads the map the live tables hold, with the files it observed
// (every file row of the projection root).
func ReadLiveMap(r Reader, workspaceID, rootID string) (MapModel, map[string]bool, error) {
	model := MapModel{}
	systems, err := GetSystems(r, workspaceID)
	if err != nil {
		return nil, nil, err
	}
	for _, system := range systems {
		model.set(mapSystemKey(system.ID, "exists"), "1")
		model.set(mapSystemKey(system.ID, "name"), system.Name)
		model.set(mapSystemKey(system.ID, "parent"), stringOf(system.ParentID))
		model.set(mapSystemKey(system.ID, "description"), stringOf(system.Description))
		model.set(mapSystemKey(system.ID, "color"), stringOf(system.Color))
		model.set(mapSystemKey(system.ID, "kind"), system.Kind)
		model.set(mapSystemKey(system.ID, "source"), system.Source)
		model.set(mapSystemKey(system.ID, "notes"), stringOf(system.AgentNotes))
	}
	rows, err := r.Query(`SELECT rel_path, system_id FROM files WHERE root_id = ?`, rootID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	observed := map[string]bool{}
	for rows.Next() {
		var relPath string
		var systemID sql.NullString
		if err := rows.Scan(&relPath, &systemID); err != nil {
			return nil, nil, err
		}
		relPath = filepath.ToSlash(relPath)
		observed[relPath] = true
		value := mapFileUnassigned
		if systemID.Valid && systemID.String != "" {
			value = systemID.String
		}
		model[mapFileKey(relPath)] = value
	}
	return model, observed, rows.Err()
}

// ─── Layers ───────────────────────────────────────────────────────────────────

func applyLayer(model MapModel, layer MapLayer) {
	for key, entry := range layer {
		model.set(key, entry.To)
	}
}

// sanitizeMap keeps a map whole after layers from different branches meet:
// fields of missing systems go, parents that are gone become the top level,
// nesting cycles are cut, and files in a missing system belong to none.
func sanitizeMap(model MapModel) MapModel {
	retireMapGuesses(model)
	for key := range model {
		if id, field, ok := MapKeySystem(key); ok && field != "exists" && !model.has(id) {
			delete(model, key)
		}
	}
	ids := model.SystemIDs()
	for _, id := range ids {
		parentKey := mapSystemKey(id, "parent")
		if parent := model[parentKey]; parent != "" && (!model.has(parent) || parent == id) {
			delete(model, parentKey)
		}
	}
	// Cut each cycle at its smallest ID, so every branch cuts it the same way.
	for _, id := range ids {
		seen := map[string]bool{}
		path := []string{}
		for current := id; current != ""; current = model[mapSystemKey(current, "parent")] {
			if seen[current] {
				cycle := []string{}
				for i := len(path) - 1; i >= 0; i-- {
					cycle = append(cycle, path[i])
					if path[i] == current {
						break
					}
				}
				sort.Strings(cycle)
				delete(model, mapSystemKey(cycle[0], "parent"))
				break
			}
			seen[current] = true
			path = append(path, current)
		}
	}
	for key, value := range model {
		if _, ok := MapKeyFile(key); ok && value != mapFileUnassigned && !model.has(value) {
			model[key] = mapFileUnassigned
		}
	}
	return model
}

// ResolveBranchMap builds a branch's map: its root ancestor's layer, then
// each descendant's down to the branch.
func ResolveBranchMap(maps map[string]BranchMap, branch string) MapModel {
	return sanitizeMap(readBranchLayers(maps, branch))
}

func readBranchLayers(maps map[string]BranchMap, branch string) MapModel {
	chain := []BranchMap{}
	seen := map[string]bool{}
	for current := branch; current != "" && !seen[current]; {
		seen[current] = true
		row, ok := maps[current]
		if !ok {
			break
		}
		chain = append(chain, row)
		current = row.Parent
	}
	model := MapModel{}
	for i := len(chain) - 1; i >= 0; i-- {
		applyLayer(model, chain[i].Layer)
	}
	return model
}

// LayerOver is everything a branch changes over the map of into, an ancestor
// that need not be its parent: its own layer on top of the layers between
// them. A branch in between whose map already came in, or was set aside,
// adds nothing.
func LayerOver(maps map[string]BranchMap, from, into string) MapLayer {
	var chain []MapLayer
	seen := map[string]bool{}
	for current := from; current != into; {
		row, ok := maps[current]
		if !ok || seen[current] {
			return maps[from].Layer // into is not an ancestor
		}
		seen[current] = true
		if current == from || (row.MergedInto == "" && !row.Dismissed) {
			chain = append(chain, row.Layer)
		}
		current = row.Parent
	}
	if len(chain) == 1 {
		return maps[from].Layer
	}
	layer := MapLayer{}
	for i := len(chain) - 1; i >= 0; i-- {
		for key, entry := range chain[i] {
			if below, ok := layer[key]; ok {
				entry.From = below.From
			}
			if entry.From == entry.To {
				delete(layer, key)
			} else {
				layer[key] = entry
			}
		}
	}
	return layer
}

// CaptureLayer records what the live map now differs by from its parent.
// Files the live tables do not hold (another branch's files, or files still
// being indexed after a switch) keep whatever the layer said about them, so
// a capture never forgets a file it cannot see.
func CaptureLayer(old MapLayer, parent, live MapModel, observed map[string]bool, pending map[string]string) MapLayer {
	next := MapLayer{}
	keys := map[string]bool{}
	for key := range live {
		keys[key] = true
	}
	for key := range parent {
		keys[key] = true
	}
	for key := range old {
		keys[key] = true
	}
	for key := range keys {
		if relPath, isFile := MapKeyFile(key); isFile {
			if _, waiting := pending[relPath]; waiting || !observed[relPath] {
				if entry, ok := old[key]; ok {
					next[key] = entry
				}
				continue
			}
		}
		liveValue, parentValue := live[key], parent[key]
		if liveValue == parentValue {
			continue
		}
		from := parentValue
		if entry, ok := old[key]; ok {
			if entry.To == liveValue {
				// Re-indexing or switching back is not a new decision.
				next[key] = entry
				continue
			}
			from = entry.From
		}
		next[key] = LayerEntry{From: from, To: liveValue}
	}
	return next
}

// PruneLayer drops entries that now agree with the parent, for a branch whose
// map is not live (after its changes were merged into the parent).
func PruneLayer(layer MapLayer, parent MapModel) MapLayer {
	next := MapLayer{}
	for key, entry := range layer {
		if parent[key] != entry.To {
			next[key] = entry
		}
	}
	return next
}

// MapMergePlan is what merging a branch's layer into a target would do.
type MapMergePlan struct {
	// Applied is the target's map with every change that does not clash.
	Applied MapModel
	// Changes are the keys that would change, with the target's value as From.
	Changes   MapLayer
	Conflicts []BranchMapConflict
}

// PlanMapMerge compares a branch's changes with a target's map. A key the
// target still has at the branch's base takes the branch's value; a key the
// target changed some other way is a conflict.
func PlanMapMerge(layer MapLayer, target MapModel) MapMergePlan {
	plan := MapMergePlan{Applied: target.clone(), Changes: MapLayer{}}
	keys := make([]string, 0, len(layer))
	for key := range layer {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	clean := []string{}
	clashing := map[string]bool{} // systems with a clash, held back whole
	for _, key := range keys {
		entry := layer[key]
		current := target[key]
		if current == entry.To {
			continue
		}
		// A file the target never saw takes the branch's placement.
		_, isFile := MapKeyFile(key)
		if current == entry.From || (isFile && current == "") {
			clean = append(clean, key)
			continue
		}
		if id, _, ok := MapKeySystem(key); ok {
			clashing[id] = true
		}
		plan.Conflicts = append(plan.Conflicts, BranchMapConflict{
			Key: key, Base: entry.From, Ours: current, Theirs: entry.To,
		})
	}
	// A system is resolved as one thing: deleting it on one side and renaming
	// it on the other is one choice, not a delete that lands and a rename
	// left asking about a system that is gone.
	for _, key := range clean {
		entry, current := layer[key], target[key]
		if id, _, ok := MapKeySystem(key); ok && clashing[id] {
			plan.Conflicts = append(plan.Conflicts, BranchMapConflict{
				Key: key, Base: entry.From, Ours: current, Theirs: entry.To,
			})
			continue
		}
		plan.Applied.set(key, entry.To)
		plan.Changes[key] = LayerEntry{From: current, To: entry.To}
	}
	sort.Slice(plan.Conflicts, func(i, j int) bool { return plan.Conflicts[i].Key < plan.Conflicts[j].Key })
	sanitizeMap(plan.Applied)
	return plan
}

// ─── Storage ──────────────────────────────────────────────────────────────────

func GetBranchMapState(r Reader, workspaceID string) (*BranchMapState, error) {
	state := &BranchMapState{WorkspaceID: workspaceID}
	var pending string
	err := r.QueryRow(`SELECT live_branch, root_branch, pending_json FROM branch_map_state WHERE workspace_id = ?`,
		workspaceID).Scan(&state.LiveBranch, &state.RootBranch, &pending)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(pending), &state.Pending); err != nil {
		return nil, fmt.Errorf("read pending map assignments: %w", err)
	}
	if state.Pending == nil {
		state.Pending = map[string]string{}
	}
	return state, nil
}

type execer interface {
	Exec(string, ...any) (sql.Result, error)
}

func SaveBranchMapState(e execer, state BranchMapState) error {
	pending := state.Pending
	if pending == nil {
		pending = map[string]string{}
	}
	encoded, err := json.Marshal(pending)
	if err != nil {
		return err
	}
	_, err = e.Exec(`
		INSERT INTO branch_map_state (workspace_id, live_branch, root_branch, pending_json, updated_at)
		VALUES (?,?,?,?,?)
		ON CONFLICT(workspace_id) DO UPDATE SET live_branch=excluded.live_branch,
			root_branch=excluded.root_branch, pending_json=excluded.pending_json, updated_at=excluded.updated_at`,
		state.WorkspaceID, state.LiveBranch, state.RootBranch, string(encoded), time.Now().UnixMilli())
	return err
}

func GetBranchMaps(r Reader, workspaceID string) (map[string]BranchMap, error) {
	rows, err := r.Query(`
		SELECT branch, parent, layer_json, fork_commit, merged_into, merged_at, dismissed, created_at, updated_at, origin
		FROM branch_maps WHERE workspace_id = ?`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	maps := map[string]BranchMap{}
	for rows.Next() {
		row := BranchMap{WorkspaceID: workspaceID}
		var layer string
		var dismissed int
		if err := rows.Scan(&row.Branch, &row.Parent, &layer, &row.ForkCommit, &row.MergedInto,
			&row.MergedAt, &dismissed, &row.CreatedAt, &row.UpdatedAt, &row.Origin); err != nil {
			return nil, err
		}
		row.Dismissed = dismissed != 0
		row.Layer = MapLayer{}
		if err := json.Unmarshal([]byte(layer), &row.Layer); err != nil {
			return nil, fmt.Errorf("read map for %s: %w", row.Branch, err)
		}
		maps[row.Branch] = row
	}
	return maps, rows.Err()
}

func SaveBranchMap(e execer, row BranchMap) error {
	layer := row.Layer
	if layer == nil {
		layer = MapLayer{}
	}
	encoded, err := json.Marshal(layer)
	if err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	if row.CreatedAt == 0 {
		row.CreatedAt = now
	}
	dismissed := 0
	if row.Dismissed {
		dismissed = 1
	}
	_, err = e.Exec(`
		INSERT INTO branch_maps (workspace_id, branch, parent, layer_json, fork_commit, merged_into,
			merged_at, dismissed, created_at, updated_at, origin)
		VALUES (?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(workspace_id, branch) DO UPDATE SET parent=excluded.parent,
			layer_json=excluded.layer_json, fork_commit=excluded.fork_commit,
			merged_into=excluded.merged_into, merged_at=excluded.merged_at,
			dismissed=excluded.dismissed, updated_at=excluded.updated_at, origin=excluded.origin`,
		row.WorkspaceID, row.Branch, row.Parent, string(encoded), row.ForkCommit, row.MergedInto,
		row.MergedAt, dismissed, row.CreatedAt, now, row.Origin)
	return err
}

// SameLayer reports whether two layers hold the same entries.
func SameLayer(a, b MapLayer) bool {
	if len(a) != len(b) {
		return false
	}
	for key, entry := range a {
		if other, ok := b[key]; !ok || !other.Equal(entry) {
			return false
		}
	}
	return true
}

func GetBranchMapConflicts(r Reader, workspaceID, into string) ([]BranchMapConflict, error) {
	query := `SELECT into_branch, from_branch, key, base, ours, theirs, created_at
		FROM branch_map_conflicts WHERE workspace_id = ?`
	args := []any{workspaceID}
	if into != "" {
		query += ` AND into_branch = ?`
		args = append(args, into)
	}
	rows, err := r.Query(query+` ORDER BY created_at, key`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	conflicts := []BranchMapConflict{}
	for rows.Next() {
		conflict := BranchMapConflict{WorkspaceID: workspaceID}
		if err := rows.Scan(&conflict.Into, &conflict.From, &conflict.Key, &conflict.Base,
			&conflict.Ours, &conflict.Theirs, &conflict.CreatedAt); err != nil {
			return nil, err
		}
		conflicts = append(conflicts, conflict)
	}
	return conflicts, rows.Err()
}

func SaveBranchMapConflicts(e execer, workspaceID, into, from string, conflicts []BranchMapConflict) error {
	now := time.Now().UnixMilli()
	for _, conflict := range conflicts {
		if _, err := e.Exec(`
			INSERT INTO branch_map_conflicts (workspace_id, into_branch, from_branch, key, base, ours, theirs, created_at)
			VALUES (?,?,?,?,?,?,?,?)`,
			workspaceID, into, from, conflict.Key, conflict.Base, conflict.Ours, conflict.Theirs, now); err != nil {
			return err
		}
	}
	return nil
}

func DeleteBranchMapConflicts(e execer, workspaceID, into string, keys []string) error {
	for _, key := range keys {
		if _, err := e.Exec(`DELETE FROM branch_map_conflicts WHERE workspace_id=? AND into_branch=? AND key=?`,
			workspaceID, into, key); err != nil {
			return err
		}
	}
	return nil
}

// SetBranchOrigin only touches identity. A different branch may just have
// been archived, changing this row's parent or merge destination.
func SetBranchOrigin(database *sql.DB, workspaceID, name, origin string) error {
	_, err := database.Exec(`UPDATE branch_maps SET origin=? WHERE workspace_id=? AND branch=?`, origin, workspaceID, name)
	return err
}

// RenameBranchMap follows a branch renamed in Git (git branch -m).
func RenameBranchMap(database *sql.DB, workspaceID, from, to string) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := moveBranchMap(tx, workspaceID, from, to); err != nil {
		return err
	}
	return tx.Commit()
}

// ArchiveBranchMap frees a reused Git name without letting old children,
// pending choices, review watermarks or undo follow it to a new branch.
// A colon cannot occur in a Git ref. The old map remains available for
// the same explicit recovery as a deleted branch.
func ArchiveBranchMap(database *sql.DB, workspaceID, from string) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var to string
	if err := tx.QueryRow(`SELECT 'archive:' || lower(hex(randomblob(8))) || ':' || ?`, from).Scan(&to); err != nil {
		return err
	}
	if err := moveBranchMap(tx, workspaceID, from, to); err != nil {
		return err
	}
	// The project's default is still the named ref, even if it was recreated.
	if _, err := tx.Exec(`UPDATE branch_map_state SET root_branch=? WHERE workspace_id=? AND root_branch=?`, from, workspaceID, to); err != nil {
		return err
	}
	for _, table := range []string{"structural_events", "delta_watermarks", "root_delta_snapshots", "work_sessions", "agent_actions"} {
		if _, err := tx.Exec(`UPDATE `+table+` SET branch=? WHERE branch=? AND root_id IN (SELECT id FROM roots WHERE workspace_id=?)`, to, from, workspaceID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func moveBranchMap(tx *sql.Tx, workspaceID, from, to string) error {
	result, err := tx.Exec(`UPDATE branch_maps SET branch=? WHERE workspace_id=? AND branch=?`, to, workspaceID, from)
	if err != nil {
		return err
	}
	if count, err := result.RowsAffected(); err != nil || count == 0 {
		return err
	}
	for _, statement := range []string{
		`UPDATE branch_maps SET parent=? WHERE workspace_id=? AND parent=?`,
		`UPDATE branch_maps SET merged_into=? WHERE workspace_id=? AND merged_into=?`,
		`UPDATE branch_map_state SET live_branch=? WHERE workspace_id=? AND live_branch=?`,
		`UPDATE branch_map_state SET root_branch=? WHERE workspace_id=? AND root_branch=?`,
		`UPDATE branch_map_conflicts SET into_branch=? WHERE workspace_id=? AND into_branch=?`,
		`UPDATE branch_map_conflicts SET from_branch=? WHERE workspace_id=? AND from_branch=?`,
	} {
		if _, err := tx.Exec(statement, to, workspaceID, from); err != nil {
			return err
		}
	}
	return nil
}
