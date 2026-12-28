package db

import (
	"database/sql"
	"fmt"
	"maps"
	"path/filepath"
	"time"
)

// MapMergeWrite is prepared under the workspace branch lock. Resolved is
// nonempty only when settling a previously saved group of conflicts.
type MapMergeWrite struct {
	From, Into string
	RootID     string
	Maps       map[string]BranchMap
	Plan       MapMergePlan
	Deferred   MapLayer
	Resolved   []string
	// Actor is who settled the conflicts; the person when nil.
	Actor *MeaningActor
}

// ApplyMapMerge commits the meaning edits, journal, layer, pending files and
// merge bookkeeping together. A shadow connection uses TEMP systems/files
// but writes the same durable journal and branch tables in this transaction.
func ApplyMapMerge(database *sql.DB, workspaceID string, target *MeaningTarget, write MapMergeWrite) (MeaningResult, int, error) {
	applied := 0
	working := maps.Clone(write.Maps)
	actor := MeaningActor{Kind: "human"}
	if write.Actor != nil {
		actor = *write.Actor
	}
	result, err := withMeaningBatch(database, target, workspaceID, actor, func(b *meaningBatch) error {
		state, err := GetBranchMapState(b.tx, workspaceID)
		if err != nil {
			return err
		}
		if state == nil || (state.LiveBranch == write.Into) != (target == nil) {
			return conflictErr("the map switched during the merge")
		}
		row := write.Maps[write.Into]
		parent := ResolveBranchMap(write.Maps, row.Parent)
		before := ResolveBranchMap(write.Maps, write.Into)
		var waiting map[string]string
		if target == nil {
			b.base.RootID, b.base.Branch = write.RootID, write.Into
			waiting = state.Pending
			live, observed, err := ReadLiveMap(b.tx, workspaceID, write.RootID)
			if err != nil {
				return err
			}
			if !SameLayer(row.Layer, CaptureLayer(row.Layer, parent, live, observed, waiting)) {
				return conflictErr("the map changed during the merge. Review it and try again")
			}
		}
		if len(write.Plan.Changes) > 0 {
			files, err := mergeFileIDs(b.tx, write.RootID)
			if err != nil {
				return err
			}
			edits, pending := MapChangesToEdits(write.Plan.Changes, before, write.Plan.Applied, files)
			// Shadow tables do not carry the live table's unique indexes.
			if err := checkSiblingNames(write.Plan.Applied); err != nil {
				return err
			}
			if err := b.applyEdits(edits); err != nil {
				return err
			}
			applied = len(edits) + len(pending)
			after, observed, err := ReadLiveMap(b.tx, workspaceID, write.RootID)
			if err != nil {
				return err
			}
			// A rename of a deleted system, for example, can disappear when
			// the plan is sanitized. Never mark a skipped edit as complete.
			for key, change := range write.Plan.Changes {
				got := after[key]
				if path, ok := MapKeyFile(key); ok {
					if value, deferred := pending[path]; deferred {
						got = value
					} else if _, blocked := waiting[path]; blocked {
						return conflictErr("wait for the map to finish assigning files and try again")
					}
				} else if id, field, ok := MapKeySystem(key); ok && field == "source" && !before.has(id) && after.has(id) {
					// The journal attributes a newly merged system to the reviewer.
					continue
				}
				if got != change.To {
					return conflictErr("a map edit no longer fits the receiving branch. Review the affected systems and try again")
				}
			}
			row.Layer = CaptureLayer(row.Layer, parent, after, observed, waiting)
			for path, value := range pending {
				key := mapFileKey(path)
				base := parent[key]
				if old, ok := row.Layer[key]; ok {
					base = old.From
				}
				row.Layer[key] = LayerEntry{From: base, To: value}
				if target == nil {
					state.Pending[path] = value
				}
			}
			if target == nil && len(pending) > 0 {
				if err := SaveBranchMapState(b.tx, *state); err != nil {
					return err
				}
			}
			if err := SaveBranchMap(b.tx, row); err != nil {
				return err
			}
			working[write.Into] = row
		}
		if len(write.Resolved) > 0 {
			return DeleteBranchMapConflicts(b.tx, workspaceID, write.Into, write.Resolved)
		}
		if err := SaveBranchMapConflicts(b.tx, workspaceID, write.Into, write.From, write.Plan.Conflicts); err != nil {
			return err
		}
		source := write.Maps[write.From]
		if len(write.Deferred) > 0 {
			// A partial automatic merge has no conflicts. Keep the original
			// bases for a later poll. The code is in write.Into now, so what
			// waits is a change over that map, past any branch in between.
			if len(write.Plan.Conflicts) != 0 || source.MergedInto != "" {
				return conflictErr("the branch changed while its map was waiting")
			}
			source.Layer, source.Parent = write.Deferred, write.Into
			if err := SaveBranchMap(b.tx, source); err != nil {
				return err
			}
			working[write.From] = source
			return nil
		}
		source.MergedInto, source.MergedAt, source.Parent = write.Into, time.Now().UnixMilli(), write.Into
		source.Layer = PruneLayer(source.Layer, ResolveBranchMap(working, write.Into))
		if err := SaveBranchMap(b.tx, source); err != nil {
			return err
		}
		working[write.From] = source
		return nil
	})
	if err != nil {
		return MeaningResult{}, 0, err
	}
	maps.Copy(write.Maps, working)
	return result, applied, nil
}

func mergeFileIDs(tx *sql.Tx, rootID string) (map[string]string, error) {
	rows, err := tx.Query("SELECT id, rel_path FROM files WHERE root_id=?", rootID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byPath := map[string]string{}
	for rows.Next() {
		var id, path string
		if err := rows.Scan(&id, &path); err != nil {
			return nil, err
		}
		byPath[filepath.ToSlash(path)] = id
	}
	return byPath, rows.Err()
}

func checkSiblingNames(model MapModel) error {
	names := map[siblingKey]bool{}
	for _, id := range model.SystemIDs() {
		key := siblingKey{model[mapSystemKey(id, "parent")], model.Name(id)}
		if names[key] {
			return fmt.Errorf("two systems would be named %q in the same place. Rename one and try again", key.name)
		}
		names[key] = true
	}
	return nil
}
