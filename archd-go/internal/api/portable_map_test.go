package api

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"ambio.local/archd/internal/db"
)

func TestPortableMapUsesOnlyTheFocusedBranch(t *testing.T) {
	t.Parallel()
	f := newBranchMapFixture(t)
	editMap(t, f.server, f.agent, db.MeaningActor{Kind: "agent", Agent: "other"},
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "private", Name: "Other branch"})
	request := map[string]any{"workspaceId": "ws", "rootPath": f.repo, "op": "export"}
	out := send(t, f.server, http.MethodPost, "/api/architecture/map", request)
	if out.Code != 200 || !strings.Contains(out.Body.String(), "Platform") || strings.Contains(out.Body.String(), "Other branch") {
		t.Fatalf("main map: %d %s", out.Code, out.Body.String())
	}
	request["rootPath"] = f.agent
	if got := send(t, f.server, http.MethodPost, "/api/architecture/map", request); got.Code != 409 {
		t.Fatalf("unfocused checkout: %d %s", got.Code, got.Body.String())
	}
}

func assertPortableMapPaused(t *testing.T, s *Server, root string) {
	t.Helper()
	for _, op := range []string{"export", "preview", "import"} {
		got := send(t, s, http.MethodPost, "/api/architecture/map", map[string]any{
			"op": op, "workspaceId": "ws", "rootPath": root, "actor": auditHuman,
			"map": db.PortableMap{Version: 1, Systems: []db.PortableSystem{{ID: "foreign", Name: "Foreign", Files: []string{}}}},
		})
		if got.Code != http.StatusConflict {
			t.Errorf("%s accepted a stale checkout: %d %s", op, got.Code, got.Body.String())
		}
	}
	if liveSystemName(t, s, "foreign") != "" {
		t.Fatal("wrote an unreviewed system")
	}
}

func TestPortableMapWaitsForNestedCheckout(t *testing.T) {
	t.Parallel()
	s, web := nestedFixture(t)
	runWorktreeGit(t, web, "switch", "-c", "same-tip")
	assertPortableMapPaused(t, s, filepath.Dir(web))
}

func TestPortableMapRefusesReusedNestedBranch(t *testing.T) {
	t.Parallel()
	s, web := nestedFixture(t)
	runWorktreeGit(t, web, "switch", "--detach")
	runWorktreeGit(t, web, "branch", "-D", "main")
	runWorktreeGit(t, web, "switch", "-c", "main")
	assertPortableMapPaused(t, s, filepath.Dir(web))
}

func TestPortableMapAPI(t *testing.T) {
	t.Parallel()
	const endpoint = "/api/architecture/map"
	open := func() (*Server, string) {
		root := t.TempDir()
		writeCheckoutFile(t, root, "api.go", "package shop\nfunc IndexOnly() {}\n")
		s := openCheckoutServer(t, t.TempDir(), root)
		t.Cleanup(func() { s.closeDB("ws") })
		waitForWorktreeTest(t, "portable map ready", func() bool {
			return send(t, s, http.MethodPost, endpoint, map[string]any{"workspaceId": "ws", "rootPath": root, "op": "export"}).Code == http.StatusOK
		})
		return s, root
	}
	source, from := open()
	target, to := open()
	files, err := db.GetFilesByRoot(mustDB(t, source), source.focusedRootID(t))
	if err != nil || len(files) != 1 {
		t.Fatalf("index: %+v %v", files, err)
	}
	actor := db.MeaningActor{Kind: "human"}
	editMap(t, source, "", actor, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "shop", Name: "Shop", FileIDs: []string{files[0].ID}})
	request := map[string]any{"workspaceId": "ws", "rootPath": from, "op": "export"}
	out := send(t, source, http.MethodPost, endpoint, request)
	if out.Code != 200 || strings.Contains(out.Body.String(), "IndexOnly") {
		t.Fatalf("export: %d %s", out.Code, out.Body.String())
	}
	var doc db.PortableMap
	if err := json.Unmarshal(out.Body.Bytes(), &doc); err != nil || len(doc.Systems) != 1 {
		t.Fatalf("map: %s", out.Body.String())
	}
	request["op"], request["map"], request["actor"] = "import", doc, actor
	if got := send(t, target, http.MethodPost, endpoint, request); got.Code != 409 {
		t.Fatalf("wrong checkout: %d %s", got.Code, got.Body.String())
	}
	request["rootPath"] = to
	request["op"] = "preview"
	before := len(eventsIn(t, target))
	preview := send(t, target, http.MethodPost, endpoint, request)
	if preview.Code != 200 || !strings.Contains(preview.Body.String(), `"assign":1`) || len(eventsIn(t, target)) != before {
		t.Fatalf("preview: %d %s", preview.Code, preview.Body.String())
	}
	request["op"] = "import"
	delete(request, "actor")
	if got := send(t, target, http.MethodPost, endpoint, request); got.Code != 400 {
		t.Fatalf("unattributed import: %d", got.Code)
	}
	request["actor"] = actor
	if got := send(t, target, http.MethodPost, endpoint, request); got.Code != 200 || got.Body.String() != preview.Body.String() {
		t.Fatalf("import: %d %s", got.Code, got.Body.String())
	}
	if got := send(t, target, http.MethodPost, endpoint, map[string]any{"workspaceId": "ws", "rootPath": to, "op": "export"}); got.Body.String() != out.Body.String() {
		t.Fatalf("round trip: %s", got.Body.String())
	}
	doc.Systems[0].Name = "Different"
	if got := send(t, target, http.MethodPost, endpoint, request); got.Code != 409 {
		t.Fatalf("conflict: %d %s", got.Code, got.Body.String())
	}
	request["map"] = map[string]any{"version": 1, "systems": []any{}, "symbols": []any{}}
	if got := send(t, target, http.MethodPost, endpoint, request); got.Code != 400 {
		t.Fatalf("unknown index fields: %d", got.Code)
	}
}
