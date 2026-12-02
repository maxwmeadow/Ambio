package db

import (
	"database/sql"
	"encoding/json"
)

// Rewrite only layer keys affected by retiring guesses. Other entries retain
// their From values, which branch merge needs to detect genuine conflicts.
func retireBranchGuesses(tx *sql.Tx) error {
	rows, err := tx.Query(`SELECT DISTINCT workspace_id FROM branch_maps`)
	if err != nil {
		return err
	}
	var workspaces []string
	for rows.Next() {
		var workspace string
		if err := rows.Scan(&workspace); err != nil {
			rows.Close()
			return err
		}
		workspaces = append(workspaces, workspace)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, workspace := range workspaces {
		if err := retireWorkspaceBranchGuesses(tx, workspace); err != nil {
			return err
		}
	}
	return nil
}

func retireWorkspaceBranchGuesses(tx *sql.Tx, workspace string) error {
	maps, err := GetBranchMaps(tx, workspace)
	if err != nil {
		return err
	}
	clean := make(map[string]MapModel, len(maps))
	touched := make(map[string]map[string]bool, len(maps))
	for branch := range maps {
		model := readBranchLayers(maps, branch)
		retired := model.clone()
		retireMapGuesses(retired)
		clean[branch] = retired
		keys := make(map[string]bool)
		for key, value := range model {
			if retired[key] != value {
				keys[key] = true
			}
		}
		touched[branch] = keys
	}
	for branch, row := range maps {
		keys := make(map[string]bool)
		for _, related := range []string{branch, row.Parent} {
			for key := range touched[related] {
				keys[key] = true
			}
		}
		if len(keys) == 0 {
			continue
		}
		if row.Layer == nil {
			row.Layer = MapLayer{}
		}
		for key := range keys {
			from, to := clean[row.Parent][key], clean[branch][key]
			if from == to {
				delete(row.Layer, key)
			} else {
				row.Layer[key] = LayerEntry{From: from, To: to}
			}
			if _, err := tx.Exec(`DELETE FROM branch_map_conflicts
				WHERE workspace_id=? AND key=? AND (into_branch=? OR from_branch=?)`, workspace, key, branch, branch); err != nil {
				return err
			}
		}
		layer, err := json.Marshal(row.Layer)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(`UPDATE branch_maps SET layer_json=? WHERE workspace_id=? AND branch=?`, string(layer), workspace, branch); err != nil {
			return err
		}
	}
	state, err := GetBranchMapState(tx, workspace)
	if err != nil || state == nil || len(state.Pending) == 0 {
		return err
	}
	changed := false
	for path := range state.Pending {
		if touched[state.LiveBranch][mapFileKey(path)] {
			delete(state.Pending, path)
			changed = true
		}
	}
	if changed {
		return SaveBranchMapState(tx, *state)
	}
	return nil
}

func retireMapGuesses(model MapModel) {
	parents := make(map[string]string)
	clearOwner := make(map[string]bool)
	for key, source := range model {
		if !isRetiredSystemSource(source) {
			continue
		}
		id, field, system := MapKeySystem(key)
		if !system || field != "source" {
			continue
		}
		clearOwner[id] = true
		if model[mapSystemKey(id, "kind")] == "repository" {
			model[key] = "repository"
		} else {
			parents[id] = model[mapSystemKey(id, "parent")]
		}
	}
	if len(clearOwner) == 0 {
		return
	}
	for key, value := range model {
		id, field, system := MapKeySystem(key)
		if _, retired := parents[id]; system && retired {
			delete(model, key)
		} else if _, file := MapKeyFile(key); file && clearOwner[value] {
			model[key] = mapFileUnassigned
		} else if _, retired := parents[value]; system && field == "parent" && retired {
			seen := map[string]bool{id: true}
			for {
				parent, gone := parents[value]
				if seen[value] {
					value = ""
					break
				}
				if !gone {
					break
				}
				seen[value] = true
				value = parent
			}
			model.set(key, value)
		}
	}
}
