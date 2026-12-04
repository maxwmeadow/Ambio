package indexer

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
)

// An agent can place a new file in a system while the watcher is still
// rebuilding dependencies for it. The watcher's broadcast must carry that
// assignment: the renderer adds the file from this patch, and a stale null
// system put both files of the original report in Unsorted until a reload.
func TestReindexFileBroadcastsAssignmentMadeDuringRebuild(t *testing.T) {
	sqlDB, err := db.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	projectDir := t.TempDir()
	writeLivingFixture(t, filepath.Join(projectDir, "main.go"), "package rules\n\nfunc Main() {}\n")
	root := db.Root{ID: "root", WorkspaceID: "ws", Path: projectDir}
	if err := db.UpsertWorkspace(sqlDB, db.Workspace{ID: "ws", Name: "race"}); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertRoot(sqlDB, root); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertSystem(sqlDB, db.System{ID: "sys-rules", WorkspaceID: "ws", Name: "Rules Engine", Source: "agent"}); err != nil {
		t.Fatal(err)
	}
	eventHub := hub.New()
	if err := IndexRoot(sqlDB, eventHub, root, nil); err != nil {
		t.Fatal(err)
	}

	var sent []*string
	eventHub.SetTap(func(msgType string, raw json.RawMessage) {
		var patch struct {
			Type    string `json:"type"`
			Payload struct {
				File struct {
					RelPath  string  `json:"relPath"`
					SystemID *string `json:"systemId"`
				} `json:"file"`
			} `json:"payload"`
		}
		if msgType == "graph:patch" && json.Unmarshal(raw, &patch) == nil &&
			patch.Type == "file:updated" && patch.Payload.File.RelPath == "engine.go" {
			sent = append(sent, patch.Payload.File.SystemID)
		}
	})
	duringReindex = func(fileID string) {
		if err := db.AssignFileToSystem(sqlDB, fileID, "sys-rules"); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { duringReindex = nil })

	enginePath := filepath.Join(projectDir, "engine.go")
	writeLivingFixture(t, enginePath, "package rules\n\nfunc Check() bool { return true }\n")
	if err := ReindexFile(sqlDB, eventHub, root, enginePath); err != nil {
		t.Fatal(err)
	}

	if len(sent) != 1 {
		t.Fatalf("file:updated broadcasts for engine.go = %d, want 1", len(sent))
	}
	if sent[0] == nil || *sent[0] != "sys-rules" {
		t.Fatalf("file:updated carried system %v, want the assignment saved during the rebuild", sent[0])
	}
}
