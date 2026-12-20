package api

import (
	"database/sql"
	"strings"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

// Git rejects colons in refs. Keep private identities out of Git commands.
const (
	detachedPrefix = db.DetachedMapPrefix
	archivePrefix  = "archive:"
	absentOrigin   = "missing"
)

func detachedMap(key string) bool { return strings.HasPrefix(key, detachedPrefix) }
func archivedMap(key string) bool { return strings.HasPrefix(key, archivePrefix) }

func replacedBranch(row db.BranchMap, origin gitworktree.BranchOrigin) bool {
	return row.Origin == absentOrigin || (row.Origin != "" && origin.ID != "" && row.Origin != origin.ID)
}

// Run before creating a map or interpreting a change of name as a switch.
// The branch lock is held. Only a successful ref listing proves absence.
// An expired log alone must never retire a map.
func (s *Server) reconcileBranchIdentities(database *sql.DB, workspaceID string, floor db.Root, roots []db.Root, state *db.BranchMapState, maps map[string]db.BranchMap) (bool, error) {
	checkout, err := gitworktree.Locate(floor.Path)
	if err != nil {
		return false, err
	}
	tips, err := gitworktree.LocalTips(floor.Path)
	if err != nil {
		return false, err
	}
	key := branchKey(floor)
	changed := false
	// A missing previous branch alone is not evidence of a rename.
	if old := state.LiveBranch; old != key && tips[old] == "" && tips[key] != "" &&
		checkout.WasRenamed(gitworktree.Head{Branch: old, Commit: floor.HeadCommit}, gitworktree.Head{Branch: key, Commit: floor.HeadCommit}) {
		if _, exists := maps[key]; exists {
			if err := db.ArchiveBranchMap(database, workspaceID, key); err != nil {
				return false, err
			}
		}
		if err := db.RenameBranchMap(database, workspaceID, old, key); err != nil {
			return false, err
		}
		return true, nil
	}
	for name, row := range maps {
		if archivedMap(name) || detachedMap(name) || strings.HasPrefix(name, "@base:") {
			continue
		}
		// Older builds shared one map across all detached revisions. No
		// commit can safely claim those edits. Keep them for manual recovery.
		legacy := name == gitworktree.DetachedBranch && tips[name] == ""
		if !legacy && tips[name] == "" {
			if row.Origin != absentOrigin && checkoutOfRoots(roots, name) == nil {
				row.Origin = absentOrigin
				if err := db.SetBranchOrigin(database, workspaceID, name, row.Origin); err != nil {
					return false, err
				}
				maps[name] = row
			}
			continue
		}
		origin := checkout.ReadBranchOrigin(name)
		if legacy || replacedBranch(row, origin) {
			if err := db.ArchiveBranchMap(database, workspaceID, name); err != nil {
				return false, err
			}
			s.branchMaps.mu.Lock()
			delete(s.branchMaps.mergeErrors[workspaceID], name)
			s.branchMaps.mu.Unlock()
			changed = true
		} else if row.Origin == "" && origin.ID != "" {
			row.Origin = origin.ID
			if err := db.SetBranchOrigin(database, workspaceID, name, row.Origin); err != nil {
				return false, err
			}
			maps[name] = row
		}
	}
	return changed, nil
}

func checkoutOfRoots(roots []db.Root, key string) *db.Root {
	for i := range roots {
		if branchKey(roots[i]) == key {
			return &roots[i]
		}
	}
	return nil
}

// A named starting point takes precedence over distance, even when several
// refs share the very same tip. Exclude map cycles and earlier lifetimes.
func creationParent(checkout gitworktree.Checkout, row db.BranchMap, origin gitworktree.BranchOrigin, maps map[string]db.BranchMap) string {
	name := checkout.CreationParent(row.Branch, origin)
	parent, known := maps[name]
	if !known || name == row.Branch || parent.Dismissed || archivedMap(name) || descendsFrom(maps, name, row.Branch) {
		return ""
	}
	if replacedBranch(parent, checkout.ReadBranchOrigin(name)) {
		return ""
	}
	return name
}
