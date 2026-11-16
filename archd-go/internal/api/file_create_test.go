package api

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"ambio.local/archd/internal/db"
)

// createFileServer is an open project: its root is the Floor's checkout.
func createFileServer(t *testing.T) (*Server, *http.ServeMux, string) {
	t.Helper()
	s, mux, root := inboxServer(t)
	s.mu.Lock()
	s.watchers["root"] = nil
	s.mu.Unlock()
	d, _ := s.dbFor("ws")
	if err := db.UpsertSystem(d, db.System{ID: "sys_ui", WorkspaceID: "ws", Name: "UI", Source: "user"}); err != nil {
		t.Fatal(err)
	}
	return s, mux, root
}

func TestCreateFileMakesItsFoldersIndexesItAndAssignsItsSystem(t *testing.T) {
	_, mux, root := createFileServer(t)
	created := inboxHTTP(t, mux, "POST", "/api/files", map[string]any{
		"workspaceId": "ws", "relPath": "ui/widgets/button.py", "systemId": "sys_ui", "actor": map[string]any{"kind": "human"},
	})
	if created.Code != 200 {
		t.Fatal(created.Code, created.Body.String())
	}
	var file db.File
	_ = json.Unmarshal(created.Body.Bytes(), &file)
	if file.ID == "" || file.RelPath != "ui/widgets/button.py" || file.SystemID == nil || *file.SystemID != "sys_ui" {
		t.Fatalf("file = %+v", file)
	}
	if content, err := os.ReadFile(filepath.Join(root, "ui", "widgets", "button.py")); err != nil || len(content) != 0 {
		t.Fatalf("disk = %q, %v", content, err)
	}
	// The map holds the assignment, not only the answer.
	source := readSource(t, mux, file.ID)
	if source.RelPath != "ui/widgets/button.py" {
		t.Fatalf("source = %+v", source)
	}

	again := inboxHTTP(t, mux, "POST", "/api/files", map[string]any{"workspaceId": "ws", "relPath": "ui/widgets/button.py"})
	if again.Code != http.StatusConflict {
		t.Fatal(again.Code, again.Body.String())
	}
}

func TestCreateFileRefusesWhatTheMapWouldNotShowOrThePathCannotHold(t *testing.T) {
	_, mux, root := createFileServer(t)
	for relPath, want := range map[string]int{
		"../outside.py":       http.StatusBadRequest,
		"ui/":                 http.StatusBadRequest,
		"/etc/passwd.py":      http.StatusBadRequest,
		"ui/logo.png":         http.StatusUnsupportedMediaType,
		"ui/Makefile":         http.StatusUnsupportedMediaType,
		".hidden/secret.py":   http.StatusBadRequest,
		"node_modules/pkg.js": http.StatusBadRequest,
	} {
		r := inboxHTTP(t, mux, "POST", "/api/files", map[string]any{"workspaceId": "ws", "relPath": relPath})
		if r.Code != want {
			t.Errorf("%s: %d, want %d: %s", relPath, r.Code, want, r.Body.String())
		}
	}
	entries, _ := os.ReadDir(root)
	if len(entries) != 0 {
		t.Fatalf("refused paths left %d entries in the project", len(entries))
	}
	// A system needs someone to attribute the assignment to, before anything is written.
	if r := inboxHTTP(t, mux, "POST", "/api/files", map[string]any{"workspaceId": "ws", "relPath": "ui/a.py", "systemId": "sys_ui"}); r.Code != http.StatusBadRequest {
		t.Fatal(r.Code, r.Body.String())
	}
	if _, err := os.Stat(filepath.Join(root, "ui")); !os.IsNotExist(err) {
		t.Fatal("a refused request made a folder")
	}
}
