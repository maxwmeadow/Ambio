package api

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"strings"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

// A folder of repositories has no branch at the project root. After the
// index has settled, compose its Floor from each independently observed HEAD.
// The caller holds the workspace branch lock.
func (s *Server) nestedMapsLocked(database *sql.DB, root db.Root, indexed map[string]gitworktree.Head) (bool, error) {
	if err := verifyBindings(database, root); err != nil {
		return false, err
	}
	if !root.IsPrimary || branchKey(root) != "" {
		return false, nil
	}
	heads := map[string]db.RepositoryBranch{}
	for _, folder := range s.cachedNestedRepositories(root) {
		path := filepath.Join(root.Path, filepath.FromSlash(folder))
		checkout, err := gitworktree.Locate(path)
		if err != nil || checkout.Prefix != "" {
			return false, fmt.Errorf("cannot verify repository %s", folder)
		}
		head, err := checkout.ReadHead()
		if err != nil {
			return false, err
		}
		if indexed != nil && indexed[folder] != head {
			return false, fmt.Errorf("%s changed during indexing", folder)
		}
		current := db.RepositoryBranch{Branch: head.Branch}
		if head.Branch == gitworktree.DetachedBranch || head.Branch == "" {
			current.Branch = detachedPrefix + head.Commit
		} else {
			origin := checkout.ReadBranchOrigin(head.Branch)
			current.Origin = origin.ID
			current.ForkCommit = origin.Commit
			current.Parent = checkout.CreationParent(head.Branch, origin)
			current.RenamedFrom = func(old string) bool {
				if !checkout.WasRenamed(gitworktree.Head{Branch: old, Commit: head.Commit}, head) {
					return false
				}
				tips, err := gitworktree.LocalTips(path)
				return err == nil && tips[old] == "" && tips[head.Branch] == head.Commit
			}
			current.Record = func(row db.BranchMap, next db.MapLayer, before, live db.MapModel) {
				rememberDependencies(db.Root{Path: path, HeadCommit: head.Commit}, row, next, before, live, folder+"/")
			}
		}
		if indexed != nil {
			current.Base = strings.TrimPrefix(gitworktree.DefaultBranch(path), "origin/")
		}
		heads[folder] = current
	}
	return db.SyncNestedMap(database, root, heads, indexed != nil)
}

func (s *Server) captureNestedLocked(database *sql.DB, workspaceID string) error {
	root, _, err := s.focusedRoot(database, workspaceID)
	if err != nil {
		return nil
	}
	_, err = s.nestedMapsLocked(database, root, nil)
	return err
}
