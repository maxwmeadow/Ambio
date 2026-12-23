package api

import (
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

// Committing from the branch menu (docs/GIT_WORKFLOW.md stage 2), on the
// Floor's checkout:
//
//	GET  /api/checkouts/changes?workspace=   every changed file, staged or not
//	     &ignored=1 adds "ignored": the paths .gitignore leaves out
//	POST /api/checkouts/stage   {workspaceId, paths, stage}   stage or unstage
//	POST /api/checkouts/discard {workspaceId, paths}          drop unstaged changes
//	POST /api/checkouts/commit  {workspaceId, message, all}   commit
//
// Each POST requires the revision returned by GET (without ignored=1).
// Paths are relative to the checkout's folder and must be among its current
// changes, so nothing outside what the person sees can be touched. One of
// these runs per project at a time. A commit moves HEAD, which the worktree
// monitor journals like a commit made anywhere else.

func (s *Server) handleCheckoutChanges(w http.ResponseWriter, r *http.Request) {
	workspaceID := r.URL.Query().Get("workspace")
	focused, ok := s.commitCheckout(w, workspaceID, r.URL.Query().Get("repository"), false)
	if !ok {
		return
	}
	var changes []gitworktree.Change
	var revision string
	var err error
	if r.URL.Query().Get("ignored") == "1" {
		changes, err = gitworktree.ReadChanges(focused.Path)
	} else {
		var review gitworktree.FileReview
		review, err = gitworktree.ReviewedChanges(focused.Path)
		changes, revision, focused.Branch = review.Files, review.Revision, review.Branch
	}
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	result := map[string]any{"branch": focused.Branch, "files": changes, "revision": revision}
	// The editor's explorer dims what .gitignore leaves out; the commit list
	// never asks.
	if r.URL.Query().Get("ignored") == "1" {
		if ignored, err := gitworktree.ReadIgnored(focused.Path); err == nil {
			result["ignored"] = ignored
		}
	}
	jsonOK(w, result)
}

func (s *Server) handleStageChanges(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Revision    string   `json:"revision"`
		WorkspaceID string   `json:"workspaceId"`
		Repository  string   `json:"repository"`
		Paths       []string `json:"paths"`
		Stage       bool     `json:"stage"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	s.changeFiles(w, r, body.WorkspaceID, body.Repository, body.Revision, body.Paths, func(write *gitworktree.ReviewedWrite) error {
		return write.Stage(r.Context(), body.Paths, body.Stage)
	})
}

func (s *Server) handleDiscardChanges(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Revision    string   `json:"revision"`
		WorkspaceID string   `json:"workspaceId"`
		Repository  string   `json:"repository"`
		Paths       []string `json:"paths"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	s.changeFiles(w, r, body.WorkspaceID, body.Repository, body.Revision, body.Paths, func(write *gitworktree.ReviewedWrite) error {
		return write.Discard(r.Context(), body.Paths)
	})
}

func (s *Server) handleCommit(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Revision    string `json:"revision"`
		WorkspaceID string `json:"workspaceId"`
		Repository  string `json:"repository"`
		Message     string `json:"message"`
		All         bool   `json:"all"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	message := strings.TrimSpace(body.Message)
	if message == "" {
		jsonError(w, "Write a commit message first.", http.StatusBadRequest)
		return
	}
	key := indexLock(body.WorkspaceID, body.Repository)
	if !s.beginSync(key) {
		jsonError(w, "Ambio is already changing this checkout. Try again when it finishes.", http.StatusConflict)
		return
	}
	defer s.endSync(key)
	focused, ok := s.commitCheckout(w, body.WorkspaceID, body.Repository, true)
	if !ok {
		return
	}
	if focused.Branch == "" || focused.Branch == gitworktree.DetachedBranch {
		jsonError(w, "This checkout is not on a branch. Switch to a branch before committing.", http.StatusConflict)
		return
	}
	write, err := gitworktree.PrepareWrite(focused.Path, focused.Branch, body.Revision)
	var commit string
	var files int
	if err == nil {
		commit, files, err = write.Commit(r.Context(), message, body.All)
	}
	s.resyncWorktrees(body.WorkspaceID)
	if err != nil {
		reason := commitRefusal(err)
		if errors.Is(err, gitworktree.ErrCommitUncertain) {
			reason = "Commit paused. " + err.Error()
		} else if errors.Is(err, gitworktree.ErrReviewChanged) {
			reason = "Commit paused. " + reason
		}
		jsonError(w, reason, http.StatusConflict)
		return
	}
	jsonOK(w, map[string]any{"commit": commit, "branch": focused.Branch, "files": files})
}

// commitCheckout resolves the Source Control target or writes the refusal.
func (s *Server) commitCheckout(w http.ResponseWriter, workspaceID, repository string, write bool) (db.Root, bool) {
	sqlDB, err := s.dbFor(workspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return db.Root{}, false
	}
	focused, _, err := s.sourceControlCheckout(sqlDB, workspaceID, repository, write)
	if err != nil {
		jsonError(w, err.Error(), http.StatusConflict)
		return db.Root{}, false
	}
	return focused, true
}

// changeFiles runs work on the named paths once each is checked against the
// checkout's current changes.
func (s *Server) changeFiles(w http.ResponseWriter, r *http.Request, workspaceID, repository, revision string, paths []string,
	work func(*gitworktree.ReviewedWrite) error) {
	if len(paths) == 0 {
		jsonError(w, "paths is required", http.StatusBadRequest)
		return
	}
	for _, name := range paths {
		if !gitworktree.SafePath(name) {
			jsonError(w, fmt.Sprintf("%q is not a path in this checkout.", name), http.StatusBadRequest)
			return
		}
	}
	key := indexLock(workspaceID, repository)
	if !s.beginSync(key) {
		jsonError(w, "Ambio is already changing this checkout. Try again when it finishes.", http.StatusConflict)
		return
	}
	defer s.endSync(key)
	focused, ok := s.commitCheckout(w, workspaceID, repository, true)
	if !ok {
		return
	}
	write, err := gitworktree.PrepareWrite(focused.Path, focused.Branch, revision)
	if err == nil {
		err = work(write)
	}
	s.resyncWorktrees(workspaceID)
	if err != nil {
		jsonError(w, commitRefusal(err), http.StatusConflict)
		return
	}
	jsonOK(w, map[string]any{"files": len(paths)})
}

// indexLock keys index changes apart from network syncs, so staging is not
// refused while the menu's own fetch runs.
func indexLock(workspaceID, repository string) string {
	return workspaceID + "\x00index\x00" + repository
}

// commitRefusal says what Git's refusal means, keeping Git's own words for
// anything it does not recognise.
func commitRefusal(err error) string {
	var refusal *gitworktree.SyncError
	output := err.Error()
	if errors.As(err, &refusal) {
		output = refusal.Output + "\n" + refusal.Err.Error()
	}
	lower := strings.ToLower(output)
	switch {
	case strings.Contains(lower, "please tell me who you are"), strings.Contains(lower, "unable to auto-detect email"):
		return "Git does not know who you are yet. Set your name and email once in a terminal (git config --global user.name and user.email), then commit again."
	case strings.Contains(lower, "index.lock"), strings.Contains(lower, "head.lock"):
		return "Git has locked this checkout. Wait for any running command to finish. If the lock remains, check Git status before retrying."
	case strings.Contains(lower, "gpg failed"), strings.Contains(lower, "failed to sign"):
		return "Git could not sign the commit. Commit once in a terminal to unlock your signing key, then try again."
	case strings.Contains(lower, "did not finish in time"):
		return "Git did not finish in time; a commit hook may be waiting for input. Commit in a terminal to see it."
	}
	return firstLine(output)
}

// Resolve the affected checkout from the project's own bindings. The
// renderer supplies only the revision shown in the recovery panel.
func (s *Server) handleReviewInterruptedWrite(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var body struct {
		WorkspaceID string `json:"workspaceId"`
		Revision    string `json:"revision"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	database, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	unlock := s.branchLock(body.WorkspaceID)
	defer unlock()
	root, _, err := s.focusedRoot(database, body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusConflict)
		return
	}
	saved, err := db.RepositoryBindings(database, root.ID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusConflict)
		return
	}
	for folder, id := range saved {
		if excludedBinding(root, folder) {
			continue
		}
		if current, err := checkoutID(root, folder); err != nil || current != id {
			continue
		}
		path := filepath.Join(root.Path, filepath.FromSlash(folder))
		pending, err := gitworktree.PendingWrite(path)
		if err != nil || pending == nil || pending.Revision != body.Revision {
			continue
		}
		if err = gitworktree.AcknowledgeWrite(path, body.Revision); err != nil {
			jsonError(w, err.Error(), http.StatusConflict)
			return
		}
		s.launchRootSync(database, root, false)
		s.resyncWorktrees(body.WorkspaceID)
		s.hub.Broadcast("checkouts:changed", map[string]any{"workspaceId": body.WorkspaceID})
		jsonOK(w, map[string]bool{"reviewed": true})
		return
	}
	jsonError(w, gitworktree.ErrReviewChanged.Error(), http.StatusConflict)
}
