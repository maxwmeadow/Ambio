package db

import (
	"database/sql"
	"fmt"
	"io/fs"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// PortableMap is the plaintext intent shared by Git and the sync client.
// Keep this an allowlist. Neither a File nor a journal row is portable.
type PortableMap struct {
	Version int              `json:"version"`
	Systems []PortableSystem `json:"systems"`
}

type PortableSystem struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	ParentID    string   `json:"parentId,omitempty"`
	Description *string  `json:"description,omitempty"`
	Color       *string  `json:"color,omitempty"`
	AgentNotes  *string  `json:"agentNotes,omitempty"`
	Files       []string `json:"files"`
}

type MapImportPlan struct {
	Create    []string `json:"create"`
	Assign    int      `json:"assign"`
	Conflicts []string `json:"conflicts"`
	Missing   []string `json:"missing"`
}

func (p MapImportPlan) Blocked() bool { return len(p.Conflicts)+len(p.Missing) != 0 }

var portableID = regexp.MustCompile(`^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$`)

type siblingKey struct{ parent, name string }

// Validate both directions, including the case where a local filename or
// custom system ID cannot be represented safely on the other machine.
func (m PortableMap) orderedSystems() ([]PortableSystem, error) {
	if m.Version != 1 || m.Systems == nil {
		return nil, meaningErr("expected a version 1 map with a systems array")
	}
	seen := map[string]bool{}
	names := map[siblingKey]bool{}
	files := map[string]bool{}
	children := map[string][]PortableSystem{}
	for _, s := range m.Systems {
		if !portableID.MatchString(s.ID) || seen[s.ID] {
			return nil, meaningErr("invalid or duplicate system ID %q", s.ID)
		}
		seen[s.ID] = true
		key := siblingKey{s.ParentID, s.Name}
		if s.Name == "" || strings.TrimSpace(s.Name) != s.Name || names[key] || strings.ContainsRune(s.Name, 0) {
			return nil, meaningErr("invalid or duplicate sibling name %q", s.Name)
		}
		names[key] = true
		if s.Color != nil {
			if _, ok := NormalizeSystemColor(*s.Color); !ok {
				return nil, meaningErr("invalid color for %q", s.Name)
			}
		}
		if s.Files == nil {
			return nil, meaningErr("expected a files array for %q", s.Name)
		}
		for _, path := range s.Files {
			if path == "." || !fs.ValidPath(path) || strings.ContainsAny(path, "\\:\x00") || files[path] {
				return nil, meaningErr("invalid or duplicate relative file path %q", path)
			}
			files[path] = true
		}
		children[s.ParentID] = append(children[s.ParentID], s)
	}
	// A breadth-first walk also catches cycles without recursing into
	// untrusted input. Unreachable nodes have no valid chain to a root.
	ordered := children[""]
	for i := 0; i < len(ordered); i++ {
		ordered = append(ordered, children[ordered[i].ID]...)
	}
	if len(ordered) != len(m.Systems) {
		return nil, meaningErr("a system has a missing parent or a parent cycle")
	}
	return ordered, nil
}

// ExportPortableMap reads the live branch in one SQLite snapshot. Repository
// frames are derived locally and their IDs have no meaning in another clone.
func ExportPortableMap(database *sql.DB, root Root) (PortableMap, error) {
	tx, err := database.Begin()
	if err != nil {
		return PortableMap{}, err
	}
	defer tx.Rollback()
	systems, err := GetSystems(tx, root.WorkspaceID)
	if err != nil {
		return PortableMap{}, err
	}
	doc := PortableMap{Version: 1, Systems: []PortableSystem{}}
	index := map[string]int{}
	for _, s := range systems {
		if s.Kind == "repository" {
			continue
		}
		index[s.ID] = len(doc.Systems)
		doc.Systems = append(doc.Systems, PortableSystem{
			ID: s.ID, Name: s.Name, ParentID: stringOf(s.ParentID), Description: s.Description,
			Color: s.Color, AgentNotes: s.AgentNotes, Files: []string{},
		})
	}
	files, err := portableMemberships(tx, root)
	if err != nil {
		return PortableMap{}, err
	}
	for path, f := range files {
		if f.owner == "" {
			continue
		}
		i, ok := index[f.owner]
		if !ok {
			return PortableMap{}, meaningErr("cannot export a file assigned outside an authored system")
		}
		s := &doc.Systems[i]
		s.Files = append(s.Files, path)
	}
	for _, s := range doc.Systems {
		sort.Strings(s.Files)
	}
	sort.Slice(doc.Systems, func(i, j int) bool { return doc.Systems[i].ID < doc.Systems[j].ID })
	if _, err := doc.orderedSystems(); err != nil {
		return PortableMap{}, err
	}
	return doc, nil
}

// ImportPortableMap never treats absence as deletion. Re-plan inside the
// meaning transaction so a change since preview cannot be overwritten.
func ImportPortableMap(database *sql.DB, root Root, actor MeaningActor, doc PortableMap, apply bool) (MapImportPlan, MeaningResult, error) {
	plan := MapImportPlan{Create: []string{}, Conflicts: []string{}, Missing: []string{}}
	systems, err := doc.orderedSystems()
	if err != nil {
		return plan, MeaningResult{}, err
	}
	result, err := withMeaningBatch(database, nil, root.WorkspaceID, actor, func(b *meaningBatch) error {
		b.base.RootID, b.base.Branch = root.ID, root.Branch
		local, err := portableMemberships(b.tx, root)
		if err != nil {
			return err
		}
		edits := b.planMapImport(local, systems, &plan)
		if !apply || plan.Blocked() {
			return nil
		}
		return b.applyEdits(edits)
	})
	return plan, result, err
}

type localMembership struct{ id, owner string }

func portableMemberships(tx *sql.Tx, root Root) (map[string]localMembership, error) {
	state, err := GetBranchMapState(tx, root.WorkspaceID)
	if err != nil {
		return nil, err
	}
	local := map[string]localMembership{}
	rows, err := tx.Query("SELECT rel_path, id, COALESCE(system_id, '') FROM files WHERE root_id=?", root.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var path string
		var f localMembership
		if err := rows.Scan(&path, &f.id, &f.owner); err != nil {
			return nil, err
		}
		path = filepath.ToSlash(path)
		// A pending path may never exist on this branch. Only block when
		// the index has the file but the branch has yet to place it.
		if state != nil {
			if _, waiting := state.Pending[path]; waiting {
				return nil, conflictErr("branch switch started, waiting for file assignments")
			}
		}
		local[path] = f
	}
	return local, rows.Err()
}

func (b *meaningBatch) planMapImport(local map[string]localMembership, systems []PortableSystem, plan *MapImportPlan) []MeaningEdit {
	names := map[siblingKey]bool{}
	for _, s := range b.systems {
		names[siblingKey{stringOf(s.ParentID), s.Name}] = true
	}
	var edits []MeaningEdit
	for _, s := range systems {
		edit := MeaningEdit{Op: MeaningAssign, SystemID: s.ID}
		if old := b.systems[s.ID]; old != nil {
			if old.Kind == "repository" || old.Name != s.Name || stringOf(old.ParentID) != s.ParentID ||
				!sameText(old.Description, s.Description) || s.Color != nil && !sameText(old.Color, s.Color) || !sameText(old.AgentNotes, s.AgentNotes) {
				plan.Conflicts = append(plan.Conflicts, fmt.Sprintf("system %q (%s) differs locally", s.Name, s.ID))
			}
		} else if names[siblingKey{s.ParentID, s.Name}] {
			plan.Conflicts = append(plan.Conflicts, fmt.Sprintf("another system already has the name %q", s.Name))
		} else {
			plan.Create = append(plan.Create, s.Name)
			edit.Op, edit.Name, edit.ParentID = MeaningCreate, s.Name, optionalID(&s.ParentID)
			edit.Description, edit.Color, edit.agentNotes = s.Description, s.Color, s.AgentNotes
		}
		for _, path := range s.Files {
			f, ok := local[path]
			switch {
			case !ok:
				plan.Missing = append(plan.Missing, path)
			case f.owner == "":
				edit.FileIDs = append(edit.FileIDs, f.id)
				plan.Assign++
			case f.owner != s.ID:
				plan.Conflicts = append(plan.Conflicts, fmt.Sprintf("%q already belongs to another system", path))
			}
		}
		if edit.Op == MeaningCreate || len(edit.FileIDs) > 0 {
			edits = append(edits, edit)
		}
	}
	return edits
}
