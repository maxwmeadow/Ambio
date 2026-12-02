package api

import (
	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
	ambioruntime "ambio.local/archd/internal/runtime"
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestMappingCredentialOnlyMapsItsProjectAndDiesAtCommit(t *testing.T) {
	h := hub.New()
	s := NewServer(t.TempDir(), h, ambioruntime.NewManager(h))
	d, err := s.openDB("ws")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.closeDB("ws") })
	for _, err := range []error{db.UpsertWorkspace(d, db.Workspace{ID: "ws", Name: "mapping"}), db.UpsertRoot(d, db.Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir(), IsPrimary: true}), db.UpsertFile(d, db.File{ID: "a", RootID: "root", Path: "a.go", RelPath: "a.go", Language: "go"})} {
		if err != nil {
			t.Fatal(err)
		}
	}
	mux := http.NewServeMux()
	s.RegisterRoutes(mux)
	handler := s.RequireAPIToken("desktop-secret", mux)
	request := func(token, method, path string, body any) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(body)
		r := httptest.NewRequest(method, path, bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	create := request("desktop-secret", "POST", "/api/mapping-attempts", map[string]any{"workspaceId": "ws"})
	if create.Code != 200 {
		t.Fatal(create.Body.String())
	}
	var binding struct {
		Attempt db.MappingAttempt `json:"attempt"`
		Token   string            `json:"token"`
	}
	json.Unmarshal(create.Body.Bytes(), &binding)
	base := "/api/mapping-attempts/" + binding.Attempt.ID
	for _, path := range []string{"/api/architecture/edits", "/api/work/start", "/api/canvas/reply", "/api/architecture-proposals", "/api/sheets", "/api/infra"} {
		if w := request(binding.Token, "POST", path, map[string]any{"workspaceId": "ws"}); w.Code != 403 {
			t.Fatalf("mapping capability escaped to %s: %d %s", path, w.Code, w.Body.String())
		}
	}
	if w := request(binding.Token, "POST", "/api/query", map[string]any{"workspaceId": "other", "sql": "SELECT 1"}); w.Code != 403 {
		t.Fatal("cross-workspace read accepted")
	}
	if w := request(binding.Token, "POST", base+"/note", map[string]any{"workspaceId": "ws", "note": "Before commit"}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	// A misnamed key is refused when the chunk arrives, naming the key, rather
	// than stored as a system that owns nothing and failing only at submit.
	w := request(binding.Token, "POST", base+"/chunks", map[string]any{"workspaceId": "ws", "sessionId": binding.Attempt.ID, "chunkId": "one", "systems": []map[string]any{{"systemKey": "a", "name": "A", "filePaths": []string{"a.go"}}}})
	if w.Code != 400 || !bytes.Contains(w.Body.Bytes(), []byte(`filePaths`)) {
		t.Fatalf("unknown system key accepted: %d %s", w.Code, w.Body.String())
	}
	// A map the agent wants to redo starts over without leaving the attempt.
	w = request(binding.Token, "POST", base+"/chunks", map[string]any{"workspaceId": "ws", "sessionId": binding.Attempt.ID, "chunkId": "one", "systems": []db.DraftSystem{{SystemKey: "wrong", Name: "Wrong", Files: []string{"a.go"}}}})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w = request(binding.Token, "POST", base+"/reset", map[string]any{"workspaceId": "ws"}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	w = request(binding.Token, "POST", base+"/chunks", map[string]any{"workspaceId": "ws", "sessionId": binding.Attempt.ID, "chunkId": "one", "systems": []db.DraftSystem{{SystemKey: "a", Name: "A", Files: []string{"a.go"}}}})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	w = request(binding.Token, "POST", base+"/submit", map[string]any{"workspaceId": "ws"})
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var submitted db.ArchitectureProposal
	json.Unmarshal(w.Body.Bytes(), &submitted)
	if len(submitted.Round.Systems) != 1 || submitted.Round.Systems[0].SystemKey != "a" {
		t.Fatalf("reset left the earlier map behind: %#v", submitted.Round.Systems)
	}
	for _, call := range []struct{ method, path string }{{"GET", base + "?workspace=ws"}, {"POST", base + "/note"}, {"POST", "/api/query"}, {"POST", "/api/work/start"}} {
		if w := request(binding.Token, call.method, call.path, map[string]any{"workspaceId": "ws", "note": "Late"}); w.Code != 410 {
			t.Fatalf("late call succeeded: %s %s: %d", call.method, call.path, w.Code)
		}
	}
	if w := request(binding.Token, "POST", base+"/submit", map[string]any{"workspaceId": "ws"}); w.Code != 200 {
		t.Fatal("transport replay was not safe", w.Body.String())
	}
	if w := request("desktop-secret", "POST", base+"/settle", map[string]any{"workspaceId": "ws"}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
}

// A mapping attempt waits for the project's index and detection pass, so the
// agent never maps a half-read project or one with no hosts yet.
func TestMappingAttemptWaitsForRootSync(t *testing.T) {
	h := hub.New()
	s := NewServer(t.TempDir(), h, ambioruntime.NewManager(h))
	d, err := s.openDB("ws")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.closeDB("ws") })
	if err := db.UpsertWorkspace(d, db.Workspace{ID: "ws", Name: "mapping"}); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertRoot(d, db.Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir(), IsPrimary: true}); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	s.RegisterRoutes(mux)
	create := func() *httptest.ResponseRecorder {
		raw, _ := json.Marshal(map[string]any{"workspaceId": "ws"})
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/mapping-attempts", bytes.NewReader(raw)))
		return w
	}
	s.mu.Lock()
	s.rootSyncing["root"] = true
	s.mu.Unlock()
	previous := mappingSyncWait
	mappingSyncWait = 150 * time.Millisecond
	t.Cleanup(func() { mappingSyncWait = previous })
	if w := create(); w.Code != 409 {
		t.Fatalf("attempt started while the project was still being read: %d %s", w.Code, w.Body.String())
	}
	mappingSyncWait = 5 * time.Second
	go func() {
		time.Sleep(200 * time.Millisecond)
		s.mu.Lock()
		delete(s.rootSyncing, "root")
		s.mu.Unlock()
	}()
	started := time.Now()
	if w := create(); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if time.Since(started) < 150*time.Millisecond {
		t.Fatal("attempt did not wait for the sync")
	}
}

// Setup mapping is not a conversation and not work on the Floor: its turn is
// marked in the history the agent panel reads, and its actions are marked so
// the Floor draws no cursor for them (Max, 2026-11-29).
func TestMappingTurnsAndActionsSayTheyAreMapping(t *testing.T) {
	h := hub.New()
	s := NewServer(t.TempDir(), h, ambioruntime.NewManager(h))
	d, err := s.openDB("ws")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.closeDB("ws") })
	for _, err := range []error{db.UpsertWorkspace(d, db.Workspace{ID: "ws", Name: "mapping"}), db.UpsertRoot(d, db.Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir(), IsPrimary: true}), db.UpsertFile(d, db.File{ID: "a", RootID: "root", Path: "a.go", RelPath: "a.go", Language: "go"})} {
		if err != nil {
			t.Fatal(err)
		}
	}
	mux := http.NewServeMux()
	s.RegisterRoutes(mux)
	handler := s.RequireAPIToken("desktop-secret", mux)
	request := func(token, method, path string, body any) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(body)
		r := httptest.NewRequest(method, path, bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	for _, id := range []string{"map-turn", "chat-turn"} {
		if w := request("desktop-secret", "POST", "/api/canvas/send", map[string]any{"workspaceId": "ws", "id": id, "note": id, "mode": "propose", "threadId": id}); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	create := request("desktop-secret", "POST", "/api/mapping-attempts", map[string]any{"workspaceId": "ws", "messageId": "map-turn"})
	if create.Code != 200 {
		t.Fatal(create.Body.String())
	}
	var binding struct {
		Attempt db.MappingAttempt `json:"attempt"`
		Token   string            `json:"token"`
	}
	json.Unmarshal(create.Body.Bytes(), &binding)

	history := request("desktop-secret", "GET", "/api/canvas/history?workspace=ws", nil)
	var page struct {
		Messages []db.InboxItem `json:"messages"`
	}
	if err := json.Unmarshal(history.Body.Bytes(), &page); err != nil {
		t.Fatal(history.Body.String())
	}
	marked := map[string]bool{}
	for _, item := range page.Messages {
		marked[item.ID] = item.Mapping
	}
	if len(marked) != 2 || !marked["map-turn"] || marked["chat-turn"] {
		t.Fatalf("mapping marks = %#v", marked)
	}

	action := func(token string) db.AgentAction {
		t.Helper()
		w := request(token, "POST", "/api/agent/action", map[string]any{"workspaceId": "ws", "agent": "antigravity", "tool": "edit_systems", "kind": "plan", "summary": "chunk", "targets": []string{"a"}, "status": "ok"})
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		var recorded db.AgentAction
		json.Unmarshal(w.Body.Bytes(), &recorded)
		return recorded
	}
	if !action(binding.Token).Mapping {
		t.Fatal("a mapping run's action is not marked")
	}
	if action("desktop-secret").Mapping {
		t.Fatal("an ordinary agent's action is marked as mapping")
	}
}
