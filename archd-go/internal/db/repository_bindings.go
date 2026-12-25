package db

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
)

// A binding belongs to this machine's checkout. The empty folder is the
// project checkout itself. Never export these as repository identities.
func RepositoryBindings(r Reader, rootID string) (map[string]string, error) {
	rows, err := r.Query("SELECT folder, local_id FROM repository_bindings WHERE root_id=?", rootID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var folder, id string
		if err := rows.Scan(&folder, &id); err != nil {
			return nil, err
		}
		out[folder] = id
	}
	return out, rows.Err()
}

// ForgetLocalCheckouts clears what a map file knows about the checkouts it was
// made from: their bindings, and the creation records that tell a branch from
// a later one with its name. Both describe one machine's Git folders, so in a
// map that travels they would name a checkout that is not there and hold every
// edit for review. Cleared, the map takes to the checkout it is opened on, as
// one from before bindings does. Branches known to be deleted stay so.
//
// The file can be from any earlier version, so a missing table is skipped.
func ForgetLocalCheckouts(database *sql.DB) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	has := func(table, column string) (found bool, err error) {
		err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM pragma_table_info(?) WHERE name=?)", table, column).Scan(&found)
		return found, err
	}
	if found, err := has("repository_bindings", "local_id"); err != nil {
		return err
	} else if found {
		if _, err := tx.Exec("DELETE FROM repository_bindings"); err != nil {
			return err
		}
	}
	if found, err := has("branch_maps", "origin"); err != nil {
		return err
	} else if found {
		if _, err := tx.Exec("UPDATE branch_maps SET origin='' WHERE origin!='missing'"); err != nil {
			return err
		}
	}
	if found, err := has("nested_branch_maps", "state_json"); err != nil {
		return err
	} else if found {
		if err := forgetNestedOrigins(tx); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func forgetNestedOrigins(tx *sql.Tx) error {
	rows, err := tx.Query("SELECT root_id FROM nested_branch_maps")
	if err != nil {
		return err
	}
	var roots []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		roots = append(roots, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range roots {
		state, err := readNestedMap(tx, id)
		if err != nil {
			return err
		}
		if state == nil {
			continue
		}
		for _, repo := range state.Repos {
			for name, row := range repo.Branches {
				row.Origin = ""
				repo.Branches[name] = row
			}
		}
		data, err := json.Marshal(state)
		if err != nil {
			return err
		}
		if _, err := tx.Exec("UPDATE nested_branch_maps SET state_json=? WHERE root_id=?", string(data), id); err != nil {
			return err
		}
	}
	return nil
}

// Registering a new folder must never silently overwrite a known binding.
func BindRepository(database *sql.DB, rootID, folder, id string) error {
	_, err := database.Exec("INSERT INTO repository_bindings(root_id,folder,local_id) VALUES(?,?,?) ON CONFLICT DO NOTHING", rootID, folder, id)
	if err != nil {
		return err
	}
	var saved string
	if err := database.QueryRow("SELECT local_id FROM repository_bindings WHERE root_id=? AND folder=?", rootID, folder).Scan(&saved); err != nil {
		return err
	}
	if saved != id {
		return fmt.Errorf("repository changed during registration")
	}
	return nil
}

// ReleaseRepository lets a project go on without a repository that was
// deleted, or whose Git folder was. What is on the Floor stays as part of the
// project; the repository's saved branches are set aside, so another
// repository in the same folder starts afresh.
func ReleaseRepository(database *sql.DB, rootID, folder, id string) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	gone, err := tx.Exec("DELETE FROM repository_bindings WHERE root_id=? AND folder=? AND local_id=?", rootID, folder, id)
	if err != nil {
		return err
	}
	if n, err := gone.RowsAffected(); err != nil || n != 1 {
		return fmt.Errorf("repository changed since review")
	}
	if _, err := tx.Exec("DELETE FROM nested_repository_heads WHERE root_id=? AND folder=?", rootID, folder); err != nil {
		return err
	}
	state, err := readNestedMap(tx, rootID)
	if err != nil {
		return err
	}
	if state != nil && state.Repos[folder] != nil {
		if state.Released == nil {
			state.Released = map[string]*repositoryMap{}
		}
		state.Released[folder+"@"+uuid.NewString()] = state.Repos[folder]
		delete(state.Repos, folder)
		data, err := json.Marshal(state)
		if err != nil {
			return err
		}
		if _, err := tx.Exec("UPDATE nested_branch_maps SET state_json=? WHERE root_id=?", string(data), rootID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// MoveRepository changes a single binding and every live or inactive map
// reference in one transaction. A collision or a stale approval rolls back
// the entire move. The caller holds the branch lock.
func MoveRepository(database *sql.DB, root Root, from, to, oldID, newID, approvedBranch, approvedOrigin string) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	changed, err := tx.Exec("UPDATE repository_bindings SET folder=?,local_id=? WHERE root_id=? AND folder=? AND local_id=?", to, newID, root.ID, from, oldID)
	if err != nil {
		return err
	}
	if n, err := changed.RowsAffected(); err != nil || n != 1 {
		return fmt.Errorf("repository changed since review")
	}
	// A new clone has its own creation records. Only adopt the origin of
	// the branch shown at confirmation, never every branch with a matching name.
	if from == "" && to == "" {
		if approvedBranch != "" {
			if _, err := tx.Exec("UPDATE branch_maps SET origin=? WHERE workspace_id=? AND branch=? AND origin!='missing'", approvedOrigin, root.WorkspaceID, approvedBranch); err != nil {
				return err
			}
		}
		return tx.Commit()
	}
	if from == "" || to == "" || !filepath.IsLocal(from) || !filepath.IsLocal(to) {
		return fmt.Errorf("invalid repository move")
	}
	pathAt := func(path string) string {
		if rest, ok := strings.CutPrefix(path, from+"/"); ok {
			return to + "/" + rest
		}
		return path
	}
	state, err := readNestedMap(tx, root.ID)
	if err != nil {
		return err
	}
	if state != nil && state.Repos[from] != nil {
		if from != to && state.Repos[to] != nil {
			return fmt.Errorf("a saved map already exists for %s", to)
		}
		repo := state.Repos[from]
		if row, ok := repo.Branches[approvedBranch]; ok && approvedBranch != "" {
			row.Origin = approvedOrigin
			repo.Branches[approvedBranch] = row
		}
		delete(state.Repos, from)
		state.Repos[to] = repo
		pending := map[string]string{}
		for path, value := range repo.Pending {
			pending[pathAt(path)] = value
		}
		repo.Pending = pending
		for branch, row := range repo.Branches {
			layer := MapLayer{}
			for key, entry := range row.Layer {
				if path, ok := MapKeyFile(key); ok {
					key = mapFileKey(pathAt(path))
				}
				if entry.Requires != nil {
					requires := map[string]string{}
					for path, blob := range entry.Requires {
						requires[pathAt(path)] = blob
					}
					entry.Requires = requires
				}
				layer[key] = entry
			}
			row.Layer = layer
			repo.Branches[branch] = row
		}
		data, err := json.Marshal(state)
		if err != nil {
			return err
		}
		if _, err = tx.Exec("UPDATE nested_branch_maps SET state_json=? WHERE root_id=?", string(data), root.ID); err != nil {
			return err
		}
	}
	if from == to {
		return tx.Commit()
	}
	if _, err = tx.Exec("UPDATE nested_repository_heads SET folder=? WHERE root_id=? AND folder=?", to, root.ID, from); err != nil {
		return err
	}
	// The indexer keys files by slash-separated relative paths, but older
	// rows can use native separators. Move both in the binding transaction
	// so reconciliation sees the existing ID even on Windows.
	oldPrefix := from + "/"
	newPrefix := to + "/"
	separator := string(filepath.Separator)
	absolute := filepath.Join(root.Path, filepath.FromSlash(to)) + string(filepath.Separator)
	if _, err = tx.Exec(`UPDATE files
 SET path=? || replace(substr(rel_path,length(?)+1),'/',?),
     rel_path=? || replace(substr(rel_path,length(?)+1),?,'/')
 WHERE root_id=? AND replace(substr(rel_path,1,length(?)),?,'/')=?`,
		absolute, oldPrefix, separator, newPrefix, oldPrefix, separator,
		root.ID, oldPrefix, separator, oldPrefix); err != nil {
		return err
	}
	if err = moveNestedHistory(tx, root, from, to); err != nil {
		return err
	}
	return tx.Commit()
}

// Treat names as data, never as JSON paths. Preserve all other event fields.
func moveNestedHistory(tx *sql.Tx, root Root, from, to string) error {
	rows, err := tx.Query(`SELECT id,kind,subject_label,json_extract(detail,'$.nestedBranches') FROM structural_events
 WHERE workspace_id=? AND CASE WHEN json_valid(detail) THEN json_type(detail,'$.nestedBranches')='object' ELSE 0 END`, root.WorkspaceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	type update struct {
		id          int64
		label, refs string
	}
	var updates []update
	for rows.Next() {
		var u update
		var kind, raw string
		if err := rows.Scan(&u.id, &kind, &u.label, &raw); err != nil {
			return err
		}
		var refs map[string]json.RawMessage
		if err := json.Unmarshal([]byte(raw), &refs); err != nil {
			return err
		}
		value, ok := refs[from]
		if !ok {
			continue
		}
		if _, exists := refs[to]; exists {
			return fmt.Errorf("repository history already exists for %s", to)
		}
		refs[to] = value
		delete(refs, from)
		data, err := json.Marshal(refs)
		if err != nil {
			return err
		}
		u.refs = string(data)
		if kind == EventFileAssigned {
			if suffix, ok := strings.CutPrefix(filepath.ToSlash(u.label), from+"/"); ok {
				u.label = to + "/" + suffix
			}
		}
		updates = append(updates, u)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, u := range updates {
		if _, err := tx.Exec("UPDATE structural_events SET subject_label=?,detail=json_set(detail,'$.nestedBranches',json(?)) WHERE id=?", u.label, u.refs, u.id); err != nil {
			return err
		}
	}
	return nil
}
