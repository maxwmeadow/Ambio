package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/delta"
)

func TestHistoryMapTellsEachWindowItsOwnChanges(t *testing.T) {
	server, _ := branchDeltaServer(t)
	sqlDB, err := server.dbFor("ws")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	for _, event := range []db.StructuralEvent{
		{WorkspaceID: "ws", RootID: "primary", Branch: "main", TS: now - 300, Kind: db.EventFileCreated, SubjectID: "before.go", SubjectLabel: "before.go"},
		{WorkspaceID: "ws", RootID: "primary", Branch: "main", TS: now - 200, Kind: db.EventFileCreated, SubjectID: "turn.go", SubjectLabel: "turn.go"},
		{WorkspaceID: "ws", RootID: "primary", Branch: "main", TS: now - 100, Kind: db.EventFileCreated, SubjectID: "after.go", SubjectLabel: "after.go"},
		{WorkspaceID: "ws", RootID: "branch", Branch: "feature/agents", TS: now - 150, Kind: db.EventFileCreated, SubjectID: "elsewhere.go", SubjectLabel: "elsewhere.go"},
	} {
		if err := db.RecordStructuralEvent(sqlDB, event); err != nil {
			t.Fatal(err)
		}
	}
	turn := [2]int64{now - 250, now - 150}
	body, _ := json.Marshal(map[string]any{
		"workspaceId": "ws", "rootId": "primary",
		"windows": []map[string]any{
			{"id": "turn", "since": turn[0], "until": turn[1]},
			// Uncommitted work spans the turn, which keeps its own changes.
			{"id": "working", "since": now - 400, "until": now, "exclude": [][2]int64{turn}},
		},
	})
	response := httptest.NewRecorder()
	server.handleHistoryMap(response, httptest.NewRequest(http.MethodPost, "/api/history/map", bytes.NewReader(body)))
	if response.Code != http.StatusOK {
		t.Fatalf("status %d: %s", response.Code, response.Body.String())
	}
	var result struct {
		Windows map[string]delta.Summary `json:"windows"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	files := func(id string) []string {
		var ids []string
		for _, file := range result.Windows[id].Files {
			ids = append(ids, file.ID)
		}
		return ids
	}
	if got := files("turn"); len(got) != 1 || got[0] != "turn.go" {
		t.Fatalf("turn window files = %v", got)
	}
	if got := files("working"); len(got) != 2 || got[0] == "turn.go" || got[1] == "turn.go" {
		t.Fatalf("working window files = %v, want before.go and after.go only", got)
	}
}

func TestHistoryMarkSavesTheMapAtThatMoment(t *testing.T) {
	server, _ := branchDeltaServer(t)
	sqlDB, err := server.dbFor("ws")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertRoot(sqlDB, db.Root{ID: "branch", WorkspaceID: "ws", Path: "C:/branch", Branch: "feature/agents", IsActive: true}); err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]any{"workspaceId": "ws", "path": "C:/branch"})
	response := httptest.NewRecorder()
	server.handleHistoryMark(response, httptest.NewRequest(http.MethodPost, "/api/history/mark", bytes.NewReader(body)))
	if response.Code != http.StatusOK {
		t.Fatalf("status %d: %s", response.Code, response.Body.String())
	}
	var marked struct {
		At     int64  `json:"at"`
		RootID string `json:"rootId"`
		Saved  bool   `json:"saved"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &marked); err != nil {
		t.Fatal(err)
	}
	if marked.RootID != "branch" || !marked.Saved || marked.At == 0 {
		t.Fatalf("mark = %#v", marked)
	}
	saved, err := db.GetDeltaSnapshotForRoot(sqlDB, "ws", "branch", "feature/agents", marked.At)
	if err != nil || saved == "" {
		t.Fatalf("no map saved at %d: %v", marked.At, err)
	}
}
