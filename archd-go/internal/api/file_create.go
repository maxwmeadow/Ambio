package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
	"ambio.local/archd/internal/indexer"
)

// handleCreateFile makes an empty file in the Floor's checkout and puts it on
// the map.
//
//	POST /api/files  {"workspaceId", "relPath", "systemId", "actor"}
//
// relPath is relative to the project folder; missing folders are made. Only a
// file the map would show is made (a source or document type, outside hidden
// and excluded folders), never one that exists, and never through a link that
// leaves the project. The file is indexed before the answer, and with a
// systemId it is assigned in the same step, so it does not pass through
// Unsorted. The answer is the file as the map holds it.
func (s *Server) handleCreateFile(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var body struct {
		WorkspaceID string           `json:"workspaceId"`
		RelPath     string           `json:"relPath"`
		SystemID    string           `json:"systemId"`
		Actor       *db.MeaningActor `json:"actor"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil {
		jsonError(w, "bad request", http.StatusBadRequest)
		return
	}
	if body.SystemID != "" && body.Actor == nil {
		jsonError(w, "actor is required: {kind: human} or {kind: agent, agent: <name>}", http.StatusBadRequest)
		return
	}
	sqlDB, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	root, _, err := s.focusedRoot(sqlDB, body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusConflict)
		return
	}
	if !gitworktree.SafePath(body.RelPath) || strings.HasSuffix(body.RelPath, "/") {
		jsonError(w, fmt.Sprintf("%q is not a file path in this project.", body.RelPath), http.StatusBadRequest)
		return
	}
	relPath := path.Clean(body.RelPath)
	if !indexer.IsSupportedSourceFile(relPath) {
		jsonError(w, fmt.Sprintf("Ambio does not show %s files, so %s would not appear here.", fileTypeName(relPath), path.Base(relPath)), http.StatusUnsupportedMediaType)
		return
	}
	if !indexer.InScope(root, relPath) {
		jsonError(w, fmt.Sprintf("%s is in a folder Ambio leaves out of the map.", relPath), http.StatusBadRequest)
		return
	}
	absPath := filepath.Join(root.Path, filepath.FromSlash(relPath))
	if err := folderInsideRoot(root.Path, filepath.Dir(absPath)); err != nil {
		jsonError(w, err.Error(), http.StatusForbidden)
		return
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		jsonError(w, fmt.Sprintf("create %s: %v", path.Dir(relPath), err), http.StatusInternalServerError)
		return
	}
	created, err := os.OpenFile(absPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if errors.Is(err, os.ErrExist) {
		jsonError(w, fmt.Sprintf("%s already exists.", relPath), http.StatusConflict)
		return
	}
	if err != nil {
		jsonError(w, fmt.Sprintf("create %s: %v", relPath, err), http.StatusInternalServerError)
		return
	}
	_ = created.Close()

	// The watcher will see the file too; indexing it here is what lets the
	// answer name it and the assignment follow at once.
	if err := indexer.ReindexFile(sqlDB, s.hub, root, absPath); err != nil {
		jsonError(w, fmt.Sprintf("%s was created but could not be read into the map: %v", relPath, err), http.StatusInternalServerError)
		return
	}
	file, err := indexedFile(sqlDB, root.ID, relPath)
	if err != nil {
		jsonError(w, fmt.Sprintf("%s was created but is not on the map yet: %v", relPath, err), http.StatusInternalServerError)
		return
	}
	if body.SystemID != "" {
		if _, ok := s.applyMeaning(w, body.WorkspaceID, body.Actor, []db.MeaningEdit{{
			Op: db.MeaningAssign, FileIDs: []string{file.ID}, SystemID: body.SystemID,
		}}); !ok {
			return
		}
		file.SystemID = &body.SystemID
	}
	jsonOK(w, file)
}

func fileTypeName(relPath string) string {
	if ext := path.Ext(relPath); ext != "" {
		return ext
	}
	return "extensionless"
}

func indexedFile(sqlDB *sql.DB, rootID, relPath string) (db.File, error) {
	files, err := db.GetFilesByRoot(sqlDB, rootID)
	if err != nil {
		return db.File{}, err
	}
	for _, file := range files {
		if filepath.ToSlash(file.RelPath) == relPath {
			return file, nil
		}
	}
	return db.File{}, errors.New("not indexed")
}

// folderInsideRoot refuses a folder that a link takes outside the project.
// The folder may not exist yet, so its nearest existing ancestor is resolved.
func folderInsideRoot(rootPath, folder string) error {
	resolvedRoot, err := filepath.EvalSymlinks(rootPath)
	if err != nil {
		return fmt.Errorf("project folder unavailable: %v", err)
	}
	existing := folder
	for {
		if _, err := os.Lstat(existing); err == nil {
			break
		}
		parent := filepath.Dir(existing)
		if parent == existing {
			return fmt.Errorf("%s is unavailable", folder)
		}
		existing = parent
	}
	resolved, err := filepath.EvalSymlinks(existing)
	if err != nil {
		return fmt.Errorf("%s is unavailable: %v", existing, err)
	}
	rel, err := filepath.Rel(resolvedRoot, resolved)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return fmt.Errorf("%s resolves outside the project, so Ambio will not create files there", folder)
	}
	return nil
}
