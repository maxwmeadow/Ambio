package db

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"slices"
)

type nestedIdentity struct {
	Lifetime string `json:"lifetime,omitempty"`
	Branch   string `json:"branch"`
	Origin   string `json:"origin,omitempty"`
}

func readNestedMap(r Reader, rootID string) (*nestedMap, error) {
	var raw string
	err := r.QueryRow("SELECT state_json FROM nested_branch_maps WHERE root_id=?", rootID).Scan(&raw)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var state nestedMap
	if err := json.Unmarshal([]byte(raw), &state); err != nil {
		return nil, err
	}
	return &state, nil
}

// ActiveRepositoryBranches reads the branch identities represented on
// the Floor. Preview and export must not capture or materialize edits.
func ActiveRepositoryBranches(r Reader, rootID string) (map[string]RepositoryBranch, error) {
	state, err := readNestedMap(r, rootID)
	if err != nil || state == nil {
		return nil, err
	}
	active := make(map[string]RepositoryBranch, len(state.Repos))
	for folder, repo := range state.Repos {
		active[folder] = RepositoryBranch{Branch: repo.Active, Origin: repo.Branches[repo.Active].Origin}
	}
	return active, nil
}

// A create precedes its file assignments. Resolve ownership after the whole
// batch, inside its transaction, so the creation and its inverses agree.
func (b *meaningBatch) recordNestedBranches() error {
	state, err := readNestedMap(b.tx, b.base.RootID)
	if err != nil || state == nil {
		return err
	}
	live, _, err := ReadLiveMap(b.tx, b.workspaceID, b.base.RootID)
	if err != nil {
		return err
	}
	_, parts := state.split(live)
	for _, event := range b.journaled {
		refs := map[string]nestedIdentity{}
		for folder, repo := range state.Repos {
			owned := parts[folder].has(event.SubjectID)
			switch event.Kind {
			case EventFileAssigned:
				_, owned = parts[folder][mapFileKey(filepath.ToSlash(event.SubjectLabel))]
			case EventSystemMerged, EventSystemUngrouped:
				// These can move whole subtrees across repositories.
				owned = true
			}
			if owned {
				row := repo.Branches[repo.Active]
				refs[folder] = nestedIdentity{Branch: repo.Active, Origin: row.Origin, Lifetime: row.Lifetime}
			}
		}
		data, err := json.Marshal(refs)
		if err != nil {
			return err
		}
		// Preserve layout records added after the original journal insert.
		if _, err := b.tx.Exec("UPDATE structural_events SET detail=json_set(detail,'$.nestedBranches',json(?)) WHERE id=?", string(data), event.ID); err != nil {
			return err
		}
	}
	return nil
}

// Check every event before the first inverse. Matching names or file IDs
// alone cannot distinguish identical edits on two different branches.
func (b *meaningBatch) validateNestedUndo(events []undoEvent) error {
	state, err := readNestedMap(b.tx, b.base.RootID)
	if err != nil {
		return err
	}
	for _, event := range events {
		if state != nil && event.detail.NestedBranches == nil {
			return conflictErr("this older edit has no recorded repository branches. Review the map and edit it directly")
		}
		for folder, ref := range event.detail.NestedBranches {
			if state == nil || state.Repos[folder] == nil {
				return conflictErr("reopen %s to undo this edit", folder)
			}
			repo := state.Repos[folder]
			active := repo.Branches[repo.Active]
			sameName := repo.Active == ref.Branch || (ref.Origin != "" && slices.Contains(active.PreviousNames, ref.Branch))
			if !sameName || ref.Lifetime != active.Lifetime || (ref.Lifetime == "" && ref.Origin != "" && active.Origin != ref.Origin) {
				return conflictErr("this edit belongs to %s on %s. Return to that branch to undo it", folder, ref.Branch)
			}
		}
	}
	return nil
}
