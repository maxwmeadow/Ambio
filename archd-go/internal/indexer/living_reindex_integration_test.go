package indexer

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
)

func TestReindexFileBroadcastsImportsAndJournalsCalls(t *testing.T) {
	sqlDB, err := db.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	projectDir := t.TempDir()
	callerPath := filepath.Join(projectDir, "caller.py")
	calleePath := filepath.Join(projectDir, "worker.py")
	writeLivingFixture(t, callerPath, `from worker import transform

def run(value):
    return transform(value)
`)
	writeLivingFixture(t, calleePath, `def transform(value):
    return value + 1
`)

	root := db.Root{ID: "root", WorkspaceID: "ws", Path: projectDir}
	if err := db.UpsertWorkspace(sqlDB, db.Workspace{ID: "ws", Name: "living"}); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertRoot(sqlDB, root); err != nil {
		t.Fatal(err)
	}
	eventHub := hub.New()
	if err := IndexRoot(sqlDB, eventHub, root, nil); err != nil {
		t.Fatal(err)
	}

	caller := requiredLivingFile(t, sqlDB, root.ID, "caller.py")
	callee := requiredLivingFile(t, sqlDB, root.ID, "worker.py")
	assertLivingCallGraph(t, sqlDB, root.ID, caller.ID, callee.ID, true)

	var relationships []RelationshipChange
	eventHub.SetTap(func(msgType string, raw json.RawMessage) {
		if msgType != "graph:patch" {
			return
		}
		var patch struct {
			Type    string          `json:"type"`
			Payload json.RawMessage `json:"payload"`
		}
		if err := json.Unmarshal(raw, &patch); err != nil || patch.Type != "relationship:changed" {
			return
		}
		var relationship RelationshipChange
		if err := json.Unmarshal(patch.Payload, &relationship); err == nil {
			relationships = append(relationships, relationship)
		}
	})

	save := func(path, content string) {
		t.Helper()
		relationships = nil
		writeLivingFixture(t, path, content)
		if err := ReindexFile(sqlDB, eventHub, root, path); err != nil {
			t.Fatal(err)
		}
	}
	callEvents := func() int {
		t.Helper()
		var count int
		if err := sqlDB.QueryRow(`SELECT COUNT(*) FROM structural_events WHERE kind IN (?, ?) AND detail LIKE '%"relationship":"CALLS"%'`,
			db.EventEdgeAdded, db.EventEdgeRemoved).Scan(&count); err != nil {
			t.Fatal(err)
		}
		return count
	}

	// Editing a function others call changes no connection.
	save(calleePath, "def transform(value):\n    return value + 2\n")
	if len(relationships) != 0 || callEvents() != 0 {
		t.Fatalf("a body edit reported relationship changes: %#v", relationships)
	}

	// Removing and restoring the callee symbol must re-resolve callers across
	// the project, even though caller.py itself never received a watcher event.
	// The calls are journaled, not broadcast.
	save(calleePath, "VALUE = 2\n")
	assertLivingCallGraph(t, sqlDB, root.ID, caller.ID, callee.ID, false)
	save(calleePath, "def transform(value):\n    return value + 3\n")
	assertLivingCallGraph(t, sqlDB, root.ID, caller.ID, callee.ID, true)
	if len(relationships) != 0 || callEvents() != 2 {
		t.Fatalf("calls: broadcast %#v, journaled %d, want none and 2", relationships, callEvents())
	}

	// An import that goes and comes back reaches the renderer both times.
	save(callerPath, "def run(value):\n    return value\n")
	if len(relationships) != 1 || relationships[0].Change != "removed" || relationships[0].DependencyID == "" || relationships[0].OriginID != caller.ID {
		t.Fatalf("removed import = %#v", relationships)
	}
	save(callerPath, "from worker import transform\n\ndef run(value):\n    return transform(value)\n")
	if len(relationships) != 1 || relationships[0].Change != "added" || relationships[0].Dependency == nil || relationships[0].Dst != callee.ID {
		t.Fatalf("added import = %#v", relationships)
	}
}

func TestTaskStorePopTypoAnimatesOnlyTheFile(t *testing.T) {
	sqlDB, err := db.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	projectDir := t.TempDir()
	taskStorePath := filepath.Join(projectDir, "storage", "task_store.py")
	if err := os.MkdirAll(filepath.Dir(taskStorePath), 0o755); err != nil {
		t.Fatal(err)
	}
	const prefix = `class TaskStore:
    def __init__(self) -> None:
        self._tasks = {}

    def delete(self, task_id: str) -> bool:
        return self._tasks.`
	const suffix = `(task_id, None) is not None
`
	writeLivingFixture(t, taskStorePath, prefix+"pop"+suffix)

	root := db.Root{ID: "root", WorkspaceID: "ws", Path: projectDir}
	if err := db.UpsertWorkspace(sqlDB, db.Workspace{ID: "ws", Name: "task-store"}); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertRoot(sqlDB, root); err != nil {
		t.Fatal(err)
	}
	eventHub := hub.New()
	if err := IndexRoot(sqlDB, eventHub, root, nil); err != nil {
		t.Fatal(err)
	}

	var filePatches []FileUpdatePatch
	var relationships []RelationshipChange
	eventHub.SetTap(func(msgType string, raw json.RawMessage) {
		if msgType != "graph:patch" {
			return
		}
		var patch struct {
			Type    string          `json:"type"`
			Payload json.RawMessage `json:"payload"`
		}
		if json.Unmarshal(raw, &patch) != nil {
			return
		}
		switch patch.Type {
		case "file:updated":
			var payload FileUpdatePatch
			if json.Unmarshal(patch.Payload, &payload) == nil {
				filePatches = append(filePatches, payload)
			}
		case "relationship:changed":
			var payload RelationshipChange
			if json.Unmarshal(patch.Payload, &payload) == nil {
				relationships = append(relationships, payload)
			}
		}
	})

	traceIDs := make([]string, 0, 2)
	for _, method := range []string{"pp", "pop"} {
		filePatches = nil
		relationships = nil
		writeLivingFixture(t, taskStorePath, prefix+method+suffix)
		if err := ReindexFile(sqlDB, eventHub, root, taskStorePath); err != nil {
			t.Fatal(err)
		}
		if len(filePatches) != 1 {
			t.Fatalf("%s save emitted %d file patches, want 1", method, len(filePatches))
		}
		if !filePatches[0].Animate || filePatches[0].Change != "updated" {
			t.Fatalf("%s file patch = %#v, want animated update", method, filePatches[0])
		}
		if filePatches[0].TraceID == "" {
			t.Fatalf("%s save has no living trace id", method)
		}
		if len(relationships) != 0 {
			t.Fatalf("%s save emitted relationships without a project call: %#v", method, relationships)
		}
		traceIDs = append(traceIDs, filePatches[0].TraceID)
	}
	if traceIDs[0] == traceIDs[1] {
		t.Fatalf("distinct saves reused trace id %q", traceIDs[0])
	}
}

func writeLivingFixture(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func requiredLivingFile(t *testing.T, sqlDB *sql.DB, rootID, relPath string) db.File {
	t.Helper()
	file, err := db.GetFileByRelPath(sqlDB, rootID, relPath)
	if err != nil {
		t.Fatal(err)
	}
	if file == nil {
		t.Fatalf("%s was not indexed", relPath)
	}
	return *file
}

func assertLivingCallGraph(
	t *testing.T,
	sqlDB *sql.DB,
	rootID, src, dst string,
	want bool,
) {
	t.Helper()
	edges, err := db.GetCallEdgesByRoot(sqlDB, rootID)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, edge := range edges {
		if edge.CallerFile == src && edge.CalleeFile == dst && edge.CalleeSymbol == "transform" {
			found = true
		}
	}
	if found != want {
		t.Fatalf("call graph has %s -> %s = %v, want %v; edges=%#v", src, dst, found, want, edges)
	}
}
