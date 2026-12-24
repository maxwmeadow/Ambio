package db

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/google/uuid"
)

// RepositoryBranch is a stable observation of one checkout inside a plain
// project folder. Paths in its map remain relative to the project.
type RepositoryBranch struct {
	Branch, Origin, Parent, Base string
	ForkCommit                   string
	Record                       func(BranchMap, MapLayer, MapModel, MapModel)
	RenamedFrom                  func(string) bool
}

type nestedLayer struct {
	Parent, Origin string
	Lifetime       string
	ForkCommit     string
	Dismissed      bool
	PreviousNames  []string
	Layer          MapLayer
}

type repositoryMap struct {
	Active   string
	Branches map[string]nestedLayer
	Pending  map[string]string
}

type nestedMap struct {
	Repos  map[string]*repositoryMap
	Shared map[string]bool
	// Repositories the person went on without, kept but never composed.
	Released map[string]*repositoryMap `json:",omitempty"`
}

func (repo *repositoryMap) resolve(key string) MapModel {
	layers := map[string]BranchMap{}
	for name, row := range repo.Branches {
		layers[name] = BranchMap{Parent: row.Parent, Layer: row.Layer}
	}
	// References to shared parents are valid only after all parts are combined.
	return readBranchLayers(layers, key)
}

func (repo *repositoryMap) archive(key string) string {
	row := repo.Branches[key]
	archive := "@old:" + key + ":" + uuid.NewString()
	repo.Branches[archive] = row
	delete(repo.Branches, key)
	for child, layer := range repo.Branches {
		if layer.Parent == key {
			layer.Parent = archive
			repo.Branches[child] = layer
		}
	}
	return archive
}

// A successful ref listing can prove deletion even when reflogs are off.
// Archive while the absence is still observable. A reused name must start
// a new lifetime even if Git records an identical first update.
func ArchiveNestedBranch(database *sql.DB, rootID, folder, key string) (string, error) {
	tx, err := database.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	state, err := readNestedMap(tx, rootID)
	if err != nil {
		return "", err
	}
	if state == nil || state.Repos[folder] == nil {
		return "", errors.New("missing repository map")
	}
	repo := state.Repos[folder]
	if _, ok := repo.Branches[key]; !ok || repo.Active == key {
		return "", errors.New("the repository changed branches")
	}
	archive := repo.archive(key)
	data, err := json.Marshal(state)
	if err != nil {
		return "", err
	}
	if _, err := tx.Exec("UPDATE nested_branch_maps SET state_json=? WHERE root_id=?", string(data), rootID); err != nil {
		return "", err
	}
	return archive, tx.Commit()
}

func (repo *repositoryMap) selectBranch(head RepositoryBranch) {
	key := head.Branch
	row, known := repo.Branches[key]
	if known && row.Origin != "" && head.Origin != "" && row.Origin != head.Origin {
		// Keep a replaced lifetime available to its children.
		repo.archive(key)
		known = false
	}
	if !known {
		parent := head.Base
		if _, exists := repo.Branches[head.Parent]; exists {
			parent = head.Parent
		}
		if parent == key || key == head.Base {
			parent = ""
		}
		row = nestedLayer{Parent: parent, ForkCommit: head.ForkCommit, Lifetime: uuid.NewString()}
	}
	if head.Origin != "" {
		row.Origin = head.Origin
	}
	repo.Branches[key] = row
	repo.Active = key
}

// Determine ownership from all descendants, never from a system's title,
// location or the checkout that happened to submit an edit.
func (state *nestedMap) split(live MapModel) (MapModel, map[string]MapModel) {
	parts := map[string]MapModel{"": {}}
	owners := map[string]string{}
	folderOf := func(path string) string {
		best := ""
		for folder := range state.Repos {
			if len(folder) > len(best) && strings.HasPrefix(path, folder+"/") {
				best = folder
			}
		}
		return best
	}
	mark := func(id, folder string) {
		seen := map[string]bool{}
		for id != "" && !seen[id] && live.has(id) {
			seen[id] = true
			old, known := owners[id]
			if folder == "" || state.Shared[id] || (known && old != folder) || live[mapSystemKey(id, "kind")] == "repository" {
				folder = ""
				state.Shared[id] = true
			}
			owners[id] = folder
			id = live[mapSystemKey(id, "parent")]
		}
	}
	for folder, repo := range state.Repos {
		parts[folder] = MapModel{}
		// The watcher can remove a file before the HEAD poll. Retain the
		// outgoing system's owner even when its last file just disappeared.
		for key, value := range repo.resolve(repo.Active) {
			if id, field, ok := MapKeySystem(key); ok && field == "exists" && value != "" {
				mark(id, folder)
			}
		}
	}
	for key, value := range live {
		if path, ok := MapKeyFile(key); ok {
			owner := folderOf(path)
			mark(MapFileSystem(value), owner)
			parts[owner][key] = value
		}
	}
	for key, value := range live {
		if id, _, ok := MapKeySystem(key); ok {
			parts[owners[id]][key] = value
		}
	}
	// Promotion to a shared system is sticky. No older branch may restore
	// an exclusive version on top of it.
	for _, repo := range state.Repos {
		for _, row := range repo.Branches {
			for key := range row.Layer {
				if id, _, ok := MapKeySystem(key); ok && state.Shared[id] {
					delete(row.Layer, key)
				}
			}
		}
	}
	return parts[""], parts
}

// SyncNestedMap saves the leaving layers and installs the combined map in
// one transaction. Only switching folders contribute replacement values.
func SyncNestedMap(database *sql.DB, root Root, heads map[string]RepositoryBranch, allowSwitch bool) (bool, error) {
	if len(heads) == 0 {
		return false, nil
	}
	ctx := context.Background()
	conn, err := database.Conn(ctx)
	if err != nil {
		return false, err
	}
	defer conn.Close()
	result, err := writeMap(ctx, conn, func(tx *sql.Tx) (MaterializedMap, error) {
		var result MaterializedMap
		var raw string
		err := tx.QueryRow("SELECT state_json FROM nested_branch_maps WHERE root_id=?", root.ID).Scan(&raw)
		state := nestedMap{Repos: map[string]*repositoryMap{}, Shared: map[string]bool{}}
		if err == nil {
			if err = json.Unmarshal([]byte(raw), &state); err != nil {
				return result, err
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return result, err
		}
		switching := map[string]bool{}
		for folder, head := range heads {
			repo := state.Repos[folder]
			if repo == nil {
				repo = &repositoryMap{Branches: map[string]nestedLayer{}}
				repo.selectBranch(head)
				state.Repos[folder] = repo
			}
			origin := repo.Branches[repo.Active].Origin
			if allowSwitch && repo.Active != head.Branch && head.RenamedFrom != nil &&
				origin != "" && origin == head.Origin && head.RenamedFrom(repo.Active) {
				if _, exists := repo.Branches[head.Branch]; !exists {
					old := repo.Active
					row := repo.Branches[old]
					row.PreviousNames = append(row.PreviousNames, old)
					repo.Branches[head.Branch] = row
					delete(repo.Branches, old)
					repo.Active = head.Branch
					for name, child := range repo.Branches {
						if child.Parent == old {
							child.Parent = head.Branch
							repo.Branches[name] = child
						}
					}
				}
			}
			if repo.Active != head.Branch || (origin != "" && head.Origin != "" && origin != head.Origin) {
				if !allowSwitch {
					return result, errors.New("a repository is switching branches. Wait for its map to load and try again")
				}
				switching[folder] = true
			}
		}
		live, observed, err := ReadLiveMap(tx, root.WorkspaceID, root.ID)
		if err != nil {
			return result, err
		}
		// A file can arrive after a switch, for example on stash pop. Its
		// first appearance in Unsorted is not a decision to remove it.
		restore := false
		for folder, repo := range state.Repos {
			if switching[folder] {
				continue
			}
			for path, value := range repo.Pending {
				if !observed[path] {
					continue
				}
				key := mapFileKey(path)
				if live[key] == mapFileUnassigned && live.has(value) {
					live[key] = value
					restore = true
				}
				delete(repo.Pending, path)
			}
		}
		combined, parts := state.split(live)
		for folder, repo := range state.Repos {
			part := parts[folder]
			if head, active := heads[folder]; active {
				row := repo.Branches[repo.Active]
				next := CaptureLayer(row.Layer, repo.resolve(row.Parent), part, observed, nil)
				if !switching[folder] && head.Record != nil && !SameLayer(row.Layer, next) {
					head.Record(BranchMap{Branch: repo.Active, Parent: row.Parent, Layer: row.Layer}, next, repo.resolve(repo.Active), part)
				}
				row.Layer = next
				repo.Branches[repo.Active] = row
				repo.selectBranch(head)
				if switching[folder] {
					repo.Pending = nil
					// Keep a shared placement for a surviving path unless the
					// incoming branch has its own explicit choice.
					for key, value := range part {
						if _, ok := MapKeyFile(key); ok {
							combined[key] = mapFileUnassigned
							if state.Shared[value] {
								combined[key] = value
							}
						}
					}
					part = repo.resolve(repo.Active)
				}
			}
			for key, value := range part {
				combined[key] = value
			}
		}
		if len(switching) > 0 || restore {
			result, err = materializeMapTx(tx, root.WorkspaceID, root.ID, sanitizeMap(combined))
			if err != nil {
				return result, err
			}
			for folder := range switching {
				repo := state.Repos[folder]
				for key, value := range repo.resolve(repo.Active) {
					if path, ok := MapKeyFile(key); ok && !observed[path] && combined.has(value) {
						if repo.Pending == nil {
							repo.Pending = map[string]string{}
						}
						repo.Pending[path] = value
					}
				}
			}
		}
		data, err := json.Marshal(state)
		if err != nil {
			return result, err
		}
		if string(data) != raw {
			_, err = tx.Exec("INSERT INTO nested_branch_maps(root_id,state_json) VALUES(?,?) ON CONFLICT(root_id) DO UPDATE SET state_json=excluded.state_json", root.ID, string(data))
		}
		return result, err
	})
	return result.Changed, err
}
