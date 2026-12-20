package api

import (
	"encoding/json"
	"io"
	"net/http"
	"path/filepath"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

// The caller handles the file. archd only exchanges JSON and never follows
// paths from a committed document or opens a repository file on its own.
func (s *Server) handlePortableMap(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var req struct {
		Op          string          `json:"op"`
		WorkspaceID string          `json:"workspaceId"`
		RootPath    string          `json:"rootPath"`
		Actor       db.MeaningActor `json:"actor"`
		Map         db.PortableMap  `json:"map"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil || decoder.Decode(new(any)) != io.EOF {
		jsonError(w, "expected one map request with known fields (maximum 16 MiB)", http.StatusBadRequest)
		return
	}
	if req.WorkspaceID == "" || !filepath.IsAbs(req.RootPath) || (req.Op != "export" && req.Op != "preview" && req.Op != "import") {
		jsonError(w, "provide workspaceId, rootPath and op (export, preview or import)", http.StatusBadRequest)
		return
	}
	sqlDB, err := s.dbFor(req.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	unlock := s.branchLock(req.WorkspaceID)
	defer unlock()
	root, _, err := s.focusedRoot(sqlDB, req.WorkspaceID)
	if err != nil || !sameRootPath(root.Path, req.RootPath) {
		jsonError(w, "open this checkout in Ambio first", http.StatusConflict)
		return
	}
	if root.IndexedAt == nil || *root.IndexedAt == 0 {
		jsonError(w, "wait for the branch map and its files to finish loading", http.StatusConflict)
		return
	}
	if key := branchKey(root); key != "" {
		state, err := db.GetBranchMapState(sqlDB, req.WorkspaceID)
		if err != nil {
			jsonError(w, err.Error(), http.StatusInternalServerError)
			return
		}
		// Git can switch branches before the watcher has caught up.
		checkout, locateErr := gitworktree.Locate(root.Path)
		if locateErr != nil || state == nil || state.LiveBranch != key {
			jsonError(w, "wait for the checkout and its branch map to match", http.StatusConflict)
			return
		}
		head, err := checkout.ReadHead()
		if err != nil || head.Branch != root.Branch || (head.Branch == gitworktree.DetachedBranch && head.Commit != root.HeadCommit) {
			jsonError(w, "wait for the checkout and its branch map to match", http.StatusConflict)
			return
		}
	}
	if req.Op == "export" {
		doc, err := db.ExportPortableMap(sqlDB, root)
		if err != nil {
			jsonError(w, err.Error(), meaningStatus(err))
			return
		}
		jsonOK(w, doc)
		return
	}
	apply := req.Op == "import"
	plan, result, err := db.ImportPortableMap(sqlDB, root, req.Actor, req.Map, apply)
	if err != nil {
		jsonError(w, err.Error(), meaningStatus(err))
		return
	}
	if apply && plan.Blocked() {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		jsonOK(w, plan)
		return
	}
	if len(result.Changes) != 0 {
		s.broadcastMeaning(sqlDB, req.WorkspaceID, result)
	}
	jsonOK(w, plan)
}
