package db

import (
	"database/sql"
	"encoding/json"
	"maps"
	"sort"
	"strings"
)

// NestedMergeSource limits a merge to one repository's checked-out parent.
// Both the layer and the entire receiving Floor are checked again on write.
type NestedMergeSource struct {
	Folder     string
	From, Into BranchMap
}

func NestedMergeSources(r Reader, rootID string) ([]NestedMergeSource, error) {
	state, err := readNestedMap(r, rootID)
	if err != nil || state == nil {
		return nil, err
	}
	var sources []NestedMergeSource
	for folder, repo := range state.Repos {
		for name, row := range repo.Branches {
			if name == repo.Active || row.Dismissed || strings.HasPrefix(name, DetachedMapPrefix) || len(row.Layer) == 0 {
				continue
			}
			if row.Parent != repo.Active && !(row.Parent == "" && strings.HasPrefix(name, "@old:"+repo.Active+":")) {
				continue
			}
			// Ignoring first sightings avoids querying Git for every branch
			// whose only difference was a file appearing in Unsorted.
			decision := false
			for key, entry := range row.Layer {
				if _, file := MapKeyFile(key); !file || entry.From != "" || entry.To != mapFileUnassigned {
					decision = true
					break
				}
			}
			if !decision {
				continue
			}
			into := repo.Branches[repo.Active]
			sources = append(sources, NestedMergeSource{Folder: folder,
				From: BranchMap{Branch: name, Parent: row.Parent, Origin: row.Origin, ForkCommit: row.ForkCommit, Layer: row.Layer},
				Into: BranchMap{Branch: repo.Active, Origin: into.Origin, Layer: into.Layer}})
		}
	}
	sort.Slice(sources, func(i, j int) bool {
		if sources[i].Folder != sources[j].Folder {
			return sources[i].Folder < sources[j].Folder
		}
		return sources[i].From.Branch < sources[j].From.Branch
	})
	return sources, nil
}

// A newly indexed file has no decision yet. An explicit unassignment on
// this target, even with the same displayed state, needs a choice.
func AcceptNestedIndexedFiles(r Reader, root Root, source NestedMergeSource, ready MapLayer, live MapModel) error {
	var fresh []string
	for key, entry := range ready {
		if _, file := MapKeyFile(key); file && entry.From == "" && live[key] == mapFileUnassigned {
			fresh = append(fresh, key)
		}
	}
	if len(fresh) == 0 {
		return nil
	}
	rows, err := r.Query("SELECT subject_label, detail FROM structural_events WHERE workspace_id=? AND kind=?", root.WorkspaceID, EventFileAssigned)
	if err != nil {
		return err
	}
	defer rows.Close()
	decided := map[string]bool{}
	for rows.Next() {
		var path, detail string
		if err := rows.Scan(&path, &detail); err != nil {
			return err
		}
		var event undoDetail
		if err := json.Unmarshal([]byte(detail), &event); err != nil {
			return err
		}
		ref, ok := event.NestedBranches[source.Folder]
		if !ok || ref.Branch == source.Into.Branch {
			decided[mapFileKey(strings.ReplaceAll(path, "\\", "/"))] = true
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, key := range fresh {
		if !decided[key] {
			entry := ready[key]
			entry.From = mapFileUnassigned
			ready[key] = entry
		}
	}
	return nil
}

// IncludeNestedDestinations follows only new systems in the verified
// layer. Never resurrect a deleted system from an inherited assignment.
func IncludeNestedDestinations(choice, ready MapLayer, live MapModel) {
	var destinations []string
	for key, change := range choice {
		if _, file := MapKeyFile(key); file {
			destinations = append(destinations, MapFileSystem(change.To))
		} else if _, field, ok := MapKeySystem(key); ok && field == "parent" {
			destinations = append(destinations, change.To)
		}
	}
	for _, id := range destinations {
		for id != "" && !live.has(id) {
			exists := mapSystemKey(id, "exists")
			created := ready[exists]
			if created.From != "" || created.To != "1" || choice[exists].To != "" {
				break
			}
			for key, entry := range ready {
				if owner, _, ok := MapKeySystem(key); ok && owner == id {
					choice[key] = entry
				}
			}
			id = ready[mapSystemKey(id, "parent")].To
		}
	}
}

// ApplyNestedMerge uses the normal meaning writer, keeping history, live
// placements and both branch layers together even if an edit fails halfway.
func ApplyNestedMerge(database *sql.DB, root Root, source NestedMergeSource, reviewed MapModel, plan MapMergePlan, remaining MapLayer, tip string, dismiss bool) (int, error) {
	result, err := withMeaningBatch(database, nil, root.WorkspaceID, MeaningActor{Kind: "human"}, func(b *meaningBatch) error {
		state, err := readNestedMap(b.tx, root.ID)
		if err != nil {
			return err
		}
		if state == nil || state.Repos[source.Folder] == nil {
			return conflictErr("the repository is unavailable")
		}
		repo := state.Repos[source.Folder]
		from, into := repo.Branches[source.From.Branch], repo.Branches[repo.Active]
		if repo.Active != source.Into.Branch || into.Origin != source.Into.Origin || from.Origin != source.From.Origin ||
			from.Parent != source.From.Parent || from.Dismissed || !SameLayer(from.Layer, source.From.Layer) || !SameLayer(into.Layer, source.Into.Layer) {
			return conflictErr("the repository switched maps. Review it again")
		}
		before, _, err := ReadLiveMap(b.tx, root.WorkspaceID, root.ID)
		if err != nil {
			return err
		}
		if !maps.Equal(before, reviewed) {
			return conflictErr("the project map changed. Review it again")
		}
		if dismiss {
			from.Dismissed = true
		} else {
			if len(plan.Conflicts) != 0 {
				return conflictErr("choose which changes to keep before merging")
			}
			if err := checkSiblingNames(plan.Applied); err != nil {
				return err
			}
			files, err := mergeFileIDs(b.tx, root.ID)
			if err != nil {
				return err
			}
			edits, pending := MapChangesToEdits(plan.Changes, before, plan.Applied, files)
			if len(pending) != 0 {
				return conflictErr("files are missing from the receiving repository")
			}
			if err := b.applyEdits(edits); err != nil {
				return err
			}
			after, observed, err := ReadLiveMap(b.tx, root.WorkspaceID, root.ID)
			if err != nil {
				return err
			}
			for key, change := range plan.Changes {
				if id, field, ok := MapKeySystem(key); ok && field == "source" && !before.has(id) && after.has(id) {
					continue
				}
				if after[key] != change.To {
					return conflictErr("a map edit no longer fits the receiving repository")
				}
			}
			_, parts := state.split(after)
			into.Layer = CaptureLayer(into.Layer, repo.resolve(into.Parent), parts[source.Folder], observed, nil)
			repo.Branches[repo.Active] = into
			from.Layer = remaining
			if len(remaining) == 0 && tip != "" {
				from.ForkCommit = tip
			}
		}
		repo.Branches[source.From.Branch] = from
		data, err := json.Marshal(state)
		if err != nil {
			return err
		}
		_, err = b.tx.Exec("UPDATE nested_branch_maps SET state_json=? WHERE root_id=?", string(data), root.ID)
		return err
	})
	return len(result.Changes), err
}
