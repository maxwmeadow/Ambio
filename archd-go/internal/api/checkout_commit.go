package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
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
		changes, revision, err = gitworktree.ReviewedChanges(focused.Path)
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
	s.changeFiles(w, r, body.WorkspaceID, body.Repository, body.Revision, body.Paths, func(ctx context.Context, dir string, picked []gitworktree.Change) error {
		paths := make([]string, len(picked))
		for index, change := range picked {
			paths[index] = change.Path
		}
		if body.Stage {
			return gitworktree.Stage(ctx, dir, paths)
		}
		return gitworktree.Unstage(ctx, dir, paths)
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
	s.changeFiles(w, r, body.WorkspaceID, body.Repository, body.Revision, body.Paths, gitworktree.Discard)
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
	changes, current, err := gitworktree.ReviewedChanges(focused.Path)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if body.Revision != current || body.Revision == "" {
		jsonError(w, "Commit paused. The checkout changed. Review the updated files before committing.", http.StatusConflict)
		return
	}
	staged, conflicted := 0, false
	for _, change := range changes {
		if change.Staged != "" {
			staged++
		}
		conflicted = conflicted || change.Conflicted
	}
	switch {
	case conflicted:
		jsonError(w, "Some files still have merge conflicts. Resolve them before committing.", http.StatusConflict)
		return
	case len(changes) == 0:
		jsonError(w, "There is nothing to commit.", http.StatusConflict)
		return
	case staged == 0 && !body.All:
		jsonError(w, "Nothing is staged. Stage the files to commit, or commit all of them.", http.StatusConflict)
		return
	}
	if err := gitworktree.CheckCommitScope(focused.Path); err != nil {
		jsonError(w, err.Error(), http.StatusConflict)
		return
	}
	if body.All {
		// Never sweep up new paths added after review.
		paths := make([]string, 0, len(changes))
		for _, c := range changes {
			if c.Unstaged != "" {
				paths = append(paths, c.Path)
			}
		}
		if len(paths) > 0 {
			if err := gitworktree.Stage(r.Context(), focused.Path, paths); err != nil {
				jsonError(w, commitRefusal(err), http.StatusConflict)
				return
			}
		}
	}
	commit, err := gitworktree.Commit(r.Context(), focused.Path, message, false)
	s.resyncWorktrees(body.WorkspaceID)
	if err != nil {
		jsonError(w, commitRefusal(err), http.StatusConflict)
		return
	}
	files := staged
	if body.All {
		files = len(changes)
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
	work func(ctx context.Context, dir string, picked []gitworktree.Change) error) {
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
	changes, current, err := gitworktree.ReviewedChanges(focused.Path)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if revision != current || revision == "" {
		jsonError(w, "The checkout changed. Review the updated files before trying again.", http.StatusConflict)
		return
	}
	byPath := map[string]gitworktree.Change{}
	for _, change := range changes {
		byPath[change.Path] = change
	}
	picked := []gitworktree.Change{}
	for _, name := range paths {
		change, found := byPath[name]
		if !found {
			jsonError(w, fmt.Sprintf("%s has no changes now. Refresh and try again.", name), http.StatusConflict)
			return
		}
		picked = append(picked, change)
	}
	err = work(r.Context(), focused.Path, picked)
	s.resyncWorktrees(workspaceID)
	if err != nil {
		jsonError(w, commitRefusal(err), http.StatusConflict)
		return
	}
	jsonOK(w, map[string]any{"files": len(picked)})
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
	case strings.Contains(lower, "index.lock"):
		return "Another Git command is changing this repository right now. Try again when it finishes."
	case strings.Contains(lower, "gpg failed"), strings.Contains(lower, "failed to sign"):
		return "Git could not sign the commit. Commit once in a terminal to unlock your signing key, then try again."
	case strings.Contains(lower, "did not finish in time"):
		return "Git did not finish in time; a commit hook may be waiting for input. Commit in a terminal to see it."
	}
	return firstLine(output)
}
