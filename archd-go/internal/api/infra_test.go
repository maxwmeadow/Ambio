package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
	ambioruntime "ambio.local/archd/internal/runtime"
)

func infraServer(t *testing.T) *Server {
	t.Helper()
	eventHub := hub.New()
	server := NewServer(t.TempDir(), eventHub, ambioruntime.NewManager(eventHub))
	sqlDB, err := server.openDB("ws")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { server.closeDB("ws") })
	if err := db.UpsertWorkspace(sqlDB, db.Workspace{ID: "ws", Name: "harbor"}); err != nil {
		t.Fatal(err)
	}
	root := db.Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir(), IsPrimary: true}
	if err := db.UpsertRoot(sqlDB, root); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"repo", "bus"} {
		if err := db.UpsertFile(sqlDB, db.File{ID: id, RootID: "root", Path: id + ".ts", RelPath: id + ".ts", Language: "typescript"}); err != nil {
			t.Fatal(err)
		}
	}
	return server
}

func call(t *testing.T, handler http.HandlerFunc, method, path string, body any) (int, map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(body)
	rec := httptest.NewRecorder()
	handler(rec, httptest.NewRequest(method, path, bytes.NewReader(raw)))
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestAnInProcessRoleIsRecordedWithItsContractAndUsers(t *testing.T) {
	server := infraServer(t)
	code, bus := call(t, server.handleInfra, "POST", "/api/infra", map[string]any{
		"workspaceId": "ws", "service": "generic/queue", "name": "Event bus",
	})
	if code != 200 {
		t.Fatalf("create: %d %v", code, bus)
	}
	id := bus["id"].(string)

	code, out := call(t, server.handleInfraByID, "PUT", "/api/infra/"+id, map[string]any{
		"workspaceId":     "ws",
		"implementations": []map[string]any{{"environment": "local", "kind": "in-process", "ref": "bus.ts"}},
		"policies":        map[string]any{"never_in_tests": false},
	})
	if code != 200 {
		t.Fatalf("implementations: %d %v", code, out)
	}
	if code, out = call(t, server.handleInfraByID, "PUT", "/api/infra/"+id, map[string]any{
		"workspaceId":     "ws",
		"implementations": []map[string]any{{"environment": "local", "kind": "magic", "ref": "bus.ts"}},
	}); code != 400 {
		t.Fatalf("an unknown implementation kind is refused: %d %v", code, out)
	}

	if code, out = call(t, server.handleInfraByID, "POST", "/api/infra/"+id+"/contents", map[string]any{
		"workspaceId": "ws", "source": "agent",
		"items": []map[string]any{{"kind": "topic", "name": "booking.confirmed", "evidence": "src/events/topics.ts:3"}},
	}); code != 200 {
		t.Fatalf("contents: %d %v", code, out)
	}
	if code, out = call(t, server.handleInfraByID, "POST", "/api/infra/"+id+"/contents", map[string]any{
		"workspaceId": "ws", "items": []map[string]any{{"kind": "column", "name": "x"}},
	}); code != 400 {
		t.Fatalf("an unknown contents kind is refused: %d %v", code, out)
	}

	for _, rel := range []map[string]any{
		{"srcId": "bus", "kind": "IMPLEMENTS"},
		{"srcId": "repo", "kind": "PUBLISHES", "targetItem": "booking.confirmed", "status": "proposed"},
	} {
		body := map[string]any{"workspaceId": "ws", "srcType": "file", "infraId": id}
		for k, v := range rel {
			body[k] = v
		}
		if code, out = call(t, server.handleInfraConnect, "POST", "/api/infra/connect", body); code != 200 {
			t.Fatalf("connect %v: %d %v", rel, code, out)
		}
	}
	if code, out = call(t, server.handleInfraConnect, "POST", "/api/infra/connect", map[string]any{
		"workspaceId": "ws", "srcId": "repo", "srcType": "file", "infraId": id, "kind": "READS",
	}); code != 400 {
		t.Fatalf("a queue has no readers: %d %v", code, out)
	}

	if code, out = call(t, server.handleInfraByID, "POST", "/api/infra/requirements", map[string]any{
		"workspaceId": "ws", "items": []map[string]any{{"kind": "env", "name": "REDIS_URL", "infraId": id}},
	}); code != 200 {
		t.Fatalf("requirements: %d %v", code, out)
	}

	rec := httptest.NewRecorder()
	server.handleInfra(rec, httptest.NewRequest("GET", "/api/infra?workspace=ws", nil))
	var listed struct {
		Nodes        []db.InfraNode        `json:"nodes"`
		Edges        []db.Dependency       `json:"edges"`
		Contents     []db.InfraContent     `json:"contents"`
		Requirements []db.InfraRequirement `json:"requirements"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed.Nodes) != 1 || len(listed.Nodes[0].Implementations) == 0 {
		t.Fatalf("the node carries its implementation: %+v", listed.Nodes)
	}
	if len(listed.Contents) != 1 || listed.Contents[0].Name != "booking.confirmed" {
		t.Fatalf("the contract: %+v", listed.Contents)
	}
	if len(listed.Requirements) != 1 || listed.Requirements[0].Name != "REDIS_URL" {
		t.Fatalf("requirements: %+v", listed.Requirements)
	}
	var publish db.Dependency
	for _, e := range listed.Edges {
		if e.DependencyType == "PUBLISHES" {
			publish = e
		}
	}
	if publish.TargetItem != "booking.confirmed" || publish.Status != "proposed" {
		t.Fatalf("the edge names its topic and is a proposal: %+v", publish)
	}

	if code, out = call(t, server.handleInfraEdge, "PUT", "/api/infra/edge/"+publish.ID, map[string]any{
		"workspaceId": "ws", "status": "confirmed",
	}); code != 200 {
		t.Fatalf("confirm: %d %v", code, out)
	}
}

func TestInfrastructureRecordKeepsEnvironmentAndPriorEdits(t *testing.T) {
	server := infraServer(t)
	code, created := call(t, server.handleInfra, "POST", "/api/infra", map[string]any{
		"workspaceId": "ws", "service": "mongodb/mongodb",
	})
	if code != 200 {
		t.Fatalf("create: %d %v", code, created)
	}
	url := "/api/infra/" + created["id"].(string) + "/record?workspace=ws"
	code, initial := call(t, server.handleInfraByID, "GET", url, nil)
	if code != 200 {
		t.Fatalf("record: %d %v", code, initial)
	}
	fields := map[string]bool{}
	for _, item := range initial["fields"].([]any) {
		fields[item.(map[string]any)["key"].(string)] = true
	}
	for _, key := range []string{"database.migrations", "database.connection", "mongodb/mongodb.cluster"} {
		if !fields[key] {
			t.Errorf("record is missing %s", key)
		}
	}

	edit := func(actor, environment, field, state string, revision int, value any) (int, map[string]any) {
		return call(t, server.handleInfraByID, "POST", url, map[string]any{
			"actor": actor, "items": []map[string]any{{"environment": environment, "field": field, "revision": revision, "state": state, "value": value}},
		})
	}
	if code, out := edit("codex", "staging", "database.migrations", "planned", 0, "npm start"); code != 200 {
		t.Fatalf("agent plan: %d %v", code, out)
	}
	if code, out := edit("", "production", "database.migrations", "planned", 0, "npm run serve"); code != 200 {
		t.Fatalf("production plan: %d %v", code, out)
	}
	if code, out := edit("", "staging", "database.migrations", "confirmed", 1, "npm start"); code != 200 {
		t.Fatalf("confirmation: %d %v", code, out)
	}
	if code, out := edit("codex", "staging", "database.migrations", "planned", 1, "npm run old"); code != 409 {
		t.Fatalf("stale change: %d %v", code, out)
	}
	code, out := call(t, server.handleInfraByID, "POST", url, map[string]any{
		"actor": "codex", "items": []map[string]any{
			{"environment": "staging", "field": "database.connection", "revision": 0, "state": "planned", "value": []string{"MONGODB_URI"}},
			{"environment": "staging", "field": "database.migrations", "revision": 1, "state": "planned", "value": "stale"},
		},
	})
	if code != 409 {
		t.Fatalf("stale batch: %d %v", code, out)
	}
	if code, out := edit("", "staging", "database.connection", "confirmed", 0, []string{"MONGODB_URI=secret"}); code != 400 {
		t.Fatalf("env values must be names: %d %v", code, out)
	}
	_, listing := call(t, server.handleInfra, "GET", "/api/infra?workspace=ws", nil)
	if got := listing["recordEntries"].([]any); len(got) != 2 {
		t.Fatalf("current values: %v", got)
	}
	_, historical := call(t, server.handleInfraByID, "GET", url+"&history=1", nil)
	history := historical["entries"].([]any)
	if len(history) != 3 {
		t.Fatalf("history: %v", history)
	}
	prior := history[2].(map[string]any)
	if prior["state"] != "planned" || prior["author"] != "codex" {
		t.Errorf("prior plan lost its author: %v", prior)
	}
	if code, out := edit("", "staging", "database.migrations", "removed", 2, nil); code != 200 {
		t.Fatalf("remove: %d %v", code, out)
	}
	if code, out := edit("codex", "staging", "database.migrations", "planned", 3, "npm run start"); code != 200 {
		t.Fatalf("restore plan: %d %v", code, out)
	}
}
