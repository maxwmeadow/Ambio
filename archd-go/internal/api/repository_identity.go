package api

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
	"ambio.local/archd/internal/indexer"
)

type repositoryChoice struct {
	Folder   string `json:"folder"`
	Branch   string `json:"branch"`
	origin   string
	Revision string `json:"revision"`
}

func connectionChoice(root db.Root, from, to, old, id, atOld string) (repositoryChoice, error) {
	checkout, err := gitworktree.Locate(filepath.Join(root.Path, to))
	if err != nil {
		return repositoryChoice{}, err
	}
	head, err := checkout.ReadHead()
	if err != nil {
		return repositoryChoice{}, err
	}
	origin := checkout.ReadBranchOrigin(head.Branch).ID
	payload, _ := json.Marshal([]string{root.ID, from, old, to, id, atOld, head.Branch, head.Commit, origin})
	return repositoryChoice{Folder: to, Branch: head.Branch, origin: origin, Revision: fmt.Sprintf("%x", sha256.Sum256(payload))}, nil
}

type repositoryIssue struct {
	Folder   string             `json:"folder"`
	Replaced bool               `json:"replaced"`
	Choices  []repositoryChoice `json:"choices"`
	// Approves going on without a repository that is no longer in its folder.
	Release string `json:"release,omitempty"`
}

func checkoutID(root db.Root, folder string) (string, error) {
	path := filepath.Join(root.Path, filepath.FromSlash(folder))
	if folder != "" {
		// Never fall back to an enclosing project after a nested .git disappears.
		if _, err := os.Lstat(filepath.Join(path, ".git")); err != nil {
			return "", err
		}
	}
	return gitworktree.LocalCheckoutID(path)
}

func excludedBinding(root db.Root, folder string) bool {
	return folder != "" && indexer.SkipFolder(root, folder, filepath.Base(folder))
}

// Fast path shared by watcher bursts, map writes and Git commands. No
// recursive discovery and no Git subprocess for an ordinary repository.
func verifyBindings(database *sql.DB, root db.Root) error {
	saved, err := db.RepositoryBindings(database, root.ID)
	if err != nil {
		return err
	}
	for folder, id := range saved {
		if excludedBinding(root, folder) {
			continue
		}
		if current, err := checkoutID(root, folder); err != nil || current != id {
			return fmt.Errorf("the checkout at %s changed. Review the repository in Source Control before continuing", filepath.Join(root.Path, folder))
		}
		path := filepath.Join(root.Path, filepath.FromSlash(folder))
		if pending, err := gitworktree.PendingWrite(path); err != nil {
			return err
		} else if pending != nil {
			return pending
		}
	}
	return nil
}

func observeBindings(root db.Root, folders []string) map[string]string {
	current := map[string]string{}
	if branchKey(root) != "" {
		if id, err := checkoutID(root, ""); err == nil {
			current[""] = id
		}
	}
	for _, folder := range folders {
		if id, err := checkoutID(root, folder); err == nil {
			current[folder] = id
		}
	}
	return current
}

func reviewBindings(root db.Root, saved, current map[string]string) []repositoryIssue {
	var issues []repositoryIssue
	for from, old := range saved {
		if current[from] == old || excludedBinding(root, from) {
			continue
		}
		issue := repositoryIssue{Folder: from, Replaced: current[from] != "", Choices: []repositoryChoice{}}
		if !issue.Replaced {
			payload, _ := json.Marshal([]string{"release", root.ID, from, old})
			issue.Release = fmt.Sprintf("%x", sha256.Sum256(payload))
		}
		for to, id := range current {
			if (from == "") != (to == "") || (from != to && saved[to] != "") {
				continue
			}
			// Never offer a folder already owned by a different checkout.
			owned := false
			for other, known := range saved {
				if other != from && known == id {
					owned = true
				}
			}
			if owned {
				continue
			}
			if choice, err := connectionChoice(root, from, to, old, id, current[from]); err == nil {
				issue.Choices = append(issue.Choices, choice)
			}
		}
		sort.Slice(issue.Choices, func(i, j int) bool { return issue.Choices[i].Folder < issue.Choices[j].Folder })
		issues = append(issues, issue)
	}
	sort.Slice(issues, func(i, j int) bool { return issues[i].Folder < issues[j].Folder })
	return issues
}

// Caller holds the branch lock. Bind new folders only after accounting
// for moves. In particular a replacement at the old path cannot steal the
// old layers even when the branch, HEAD and remote all match.
func (s *Server) reconcileBindings(database *sql.DB, root db.Root, folders []string, approval string) (bool, error) {
	saved, err := db.RepositoryBindings(database, root.ID)
	if err != nil {
		return false, err
	}
	current := observeBindings(root, folders)
	moved := false
	approved := false
	for _, issue := range reviewBindings(root, saved, current) {
		from := issue.Folder
		if approval != "" && issue.Release == approval {
			if _, err := checkoutID(root, from); err == nil {
				return false, fmt.Errorf("the repository is back. Check Source Control again")
			}
			if err := db.ReleaseRepository(database, root.ID, from, saved[from]); err != nil {
				return false, err
			}
			delete(saved, from)
			approved, moved = true, true
			continue
		}
		var matches []repositoryChoice
		for _, choice := range issue.Choices {
			if current[choice.Folder] == saved[from] {
				matches = append(matches, choice)
			}
		}
		for _, choice := range issue.Choices {
			to := choice.Folder
			if approval != "" {
				if choice.Revision != approval {
					continue
				}
				approved = true
			} else if len(matches) != 1 || matches[0] != choice || from == "" || issue.Replaced {
				continue
			}
			if approval == "" {
				// An accessible old folder with no Git metadata can still hold
				// untracked changes. Only move automatically when it actually left.
				if _, err := os.Stat(filepath.Join(root.Path, from)); !os.IsNotExist(err) && !sameRootPath(filepath.Join(root.Path, from), filepath.Join(root.Path, to)) {
					continue
				}
			}
			if id, err := checkoutID(root, to); err != nil || id != current[to] {
				return false, fmt.Errorf("checkout changed during review")
			}
			var approvedBranch, approvedOrigin string
			if approval != "" && current[to] != saved[from] && choice.Branch != gitworktree.DetachedBranch {
				approvedBranch, approvedOrigin = choice.Branch, choice.origin
			}
			if err := db.MoveRepository(database, root, from, to, saved[from], current[to], approvedBranch, approvedOrigin); err != nil {
				return false, err
			}
			delete(saved, from)
			saved[to] = current[to]
			moved = true
			break
		}
	}
	if approval != "" && !approved {
		return false, fmt.Errorf("the folders changed. Review the current choices in Source Control")
	}
	if moved {
		indexer.ForgetCheckout(root.ID)
		s.mu.Lock()
		delete(s.nestedCache, root.ID)
		s.checkoutGeneration[root.WorkspaceID]++
		delete(s.checkoutsCache, root.WorkspaceID)
		s.mu.Unlock()
	}
	if err := verifyBindings(database, root); err != nil {
		return moved, err
	}
	for folder, id := range current {
		if saved[folder] == "" {
			if err := db.BindRepository(database, root.ID, folder, id); err != nil {
				return moved, err
			}
		}
	}
	return moved, nil
}

func (s *Server) handleReconnectRepository(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var req struct {
		WorkspaceID string `json:"workspaceId"`
		Revision    string `json:"revision"`
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil || !validWorkspaceID(req.WorkspaceID) || strings.TrimSpace(req.Revision) == "" {
		jsonError(w, "workspaceId and revision are required", http.StatusBadRequest)
		return
	}
	database, err := s.dbFor(req.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	unlock := s.branchLock(req.WorkspaceID)
	defer unlock()
	root, _, err := s.focusedRoot(database, req.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusConflict)
		return
	}
	s.mu.RLock()
	busy := s.rootSyncing[root.ID]
	s.mu.RUnlock()
	if busy {
		jsonError(w, "Wait for indexing to finish and try again", http.StatusConflict)
		return
	}
	folders := s.nestedRepositories(root)
	moved, err := s.reconcileBindings(database, root, folders, req.Revision)
	if !moved {
		if err == nil {
			err = fmt.Errorf("repository is unavailable")
		}
		jsonError(w, err.Error(), http.StatusConflict)
		return
	}
	if err == nil {
		indexer.SeedRepositories(database, root, folders)
		s.launchRootSync(database, root, false)
		s.resyncWorktrees(req.WorkspaceID)
	}
	s.hub.Broadcast("checkouts:changed", map[string]any{"workspaceId": req.WorkspaceID})
	jsonOK(w, map[string]any{"reconnected": true})
}
