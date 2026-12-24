package api

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"ambio.local/archd/internal/gitworktree"
)

// POST /api/checkouts/init {workspaceId, branch?}
//
// Initializes the open project folder as a Git repository when it is not
// already inside one, then reconciles roots so Source Control reflects the
// new unborn branch immediately.
func (s *Server) handleInitGit(w http.ResponseWriter, r *http.Request) {
	var body struct {
		WorkspaceID string `json:"workspaceId"`
		Branch      string `json:"branch"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	sqlDB, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	key := indexLock(body.WorkspaceID, "")
	if !s.beginSync(key) {
		jsonError(w, "Ambio is already changing this checkout. Try again when it finishes.", http.StatusConflict)
		return
	}
	defer s.endSync(key)

	focused, _, err := s.focusedRoot(sqlDB, body.WorkspaceID)
	if err == nil {
		err = verifyBindings(sqlDB, focused)
	}
	if err != nil {
		jsonError(w, err.Error(), http.StatusConflict)
		return
	}
	if _, err := gitworktree.Locate(focused.Path); err == nil {
		jsonError(w, "This folder is already inside a Git repository.", http.StatusConflict)
		return
	}
	if err := gitworktree.Init(r.Context(), focused.Path, body.Branch); err != nil {
		jsonError(w, remoteRefusal(err), http.StatusConflict)
		return
	}

	if worktrees, discoverErr := s.discoverWorktrees(focused.Path); discoverErr == nil {
		options := rootOpenOptions{
			IgnoredPaths:               focused.IgnoredPaths,
			SourceBoundariesReviewedAt: focused.SourceBoundariesReviewedAt,
		}
		if _, syncErr := s.syncWorkspaceWorktrees(
			sqlDB, body.WorkspaceID, focused.Path, worktrees, options, true, false,
		); syncErr != nil {
			jsonError(w, syncErr.Error(), http.StatusInternalServerError)
			return
		}
	}
	s.resyncWorktrees(body.WorkspaceID)
	s.hub.Broadcast("checkouts:changed", map[string]any{"workspaceId": body.WorkspaceID})

	branch := strings.TrimSpace(body.Branch)
	if checkout, locateErr := gitworktree.Locate(focused.Path); locateErr == nil {
		if head, headErr := checkout.ReadHead(); headErr == nil && head.Branch != "" {
			branch = head.Branch
		}
	}
	jsonOK(w, map[string]any{"branch": branch, "headState": headUnborn})
}

// POST /api/checkouts/remotes {workspaceId, repository?, action: "add"|"set-url"|"remove", name, url?}
//
// Adds, updates, or removes a Git remote in the selected repository.
func (s *Server) handleManageRemotes(w http.ResponseWriter, r *http.Request) {
	var body struct {
		WorkspaceID string `json:"workspaceId"`
		Repository  string `json:"repository"`
		Action      string `json:"action"`
		Name        string `json:"name"`
		URL         string `json:"url"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	switch body.Action {
	case "add", "set-url", "remove":
	default:
		jsonError(w, `action must be "add", "set-url" or "remove"`, http.StatusBadRequest)
		return
	}
	name := strings.TrimSpace(body.Name)
	url := strings.TrimSpace(body.URL)
	if name == "" {
		jsonError(w, "Remote name is required.", http.StatusBadRequest)
		return
	}
	if (body.Action == "add" || body.Action == "set-url") && url == "" {
		jsonError(w, "Remote URL is required.", http.StatusBadRequest)
		return
	}

	sqlDB, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	key := indexLock(body.WorkspaceID, body.Repository)
	if !s.beginSync(key) {
		jsonError(w, "Ambio is already changing this checkout. Try again when it finishes.", http.StatusConflict)
		return
	}
	defer s.endSync(key)

	focused, _, err := s.sourceControlCheckout(sqlDB, body.WorkspaceID, body.Repository, true)
	if err != nil {
		jsonError(w, err.Error(), http.StatusConflict)
		return
	}
	if headStateOf(focused) == headNone {
		jsonError(w, "Initialize Git in this folder before linking a remote.", http.StatusConflict)
		return
	}

	switch body.Action {
	case "add":
		if !gitworktree.ValidRemoteName(focused.Path, name) {
			jsonError(w, fmt.Sprintf("%q is not a name Git allows for a remote.", name), http.StatusBadRequest)
			return
		}
		if !gitworktree.ValidRemoteURL(url) {
			jsonError(w, "Enter a valid remote URL.", http.StatusBadRequest)
			return
		}
		err = gitworktree.AddRemote(r.Context(), focused.Path, name, url)
	case "set-url":
		if !gitworktree.ValidRemoteName(focused.Path, name) {
			jsonError(w, fmt.Sprintf("%q is not a name Git allows for a remote.", name), http.StatusBadRequest)
			return
		}
		if !gitworktree.ValidRemoteURL(url) {
			jsonError(w, "Enter a valid remote URL.", http.StatusBadRequest)
			return
		}
		err = gitworktree.SetRemoteURL(r.Context(), focused.Path, name, url)
	case "remove":
		if !gitworktree.ValidRemoteName(focused.Path, name) {
			jsonError(w, fmt.Sprintf("%q is not a name Git allows for a remote.", name), http.StatusBadRequest)
			return
		}
		err = gitworktree.RemoveRemote(r.Context(), focused.Path, name)
	}
	if err != nil {
		jsonError(w, remoteRefusal(err), http.StatusConflict)
		return
	}

	s.resyncWorktrees(body.WorkspaceID)
	s.hub.Broadcast("checkouts:changed", map[string]any{"workspaceId": body.WorkspaceID})
	remotes, listErr := gitworktree.ListRemotes(focused.Path)
	if listErr != nil {
		remotes = []gitworktree.Remote{}
	}
	jsonOK(w, map[string]any{"remotes": remotes})
}

func remoteRefusal(err error) string {
	var refusal *gitworktree.SyncError
	output := err.Error()
	if errors.As(err, &refusal) {
		output = refusal.Output + "\n" + refusal.Err.Error()
	}
	lower := strings.ToLower(output)
	switch {
	case strings.Contains(lower, "already exists"):
		return "A remote with that name already exists."
	case strings.Contains(lower, "no such remote"):
		return "There is no remote with that name."
	}
	return firstLine(output)
}
