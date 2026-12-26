package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ambio.local/archd/internal/db"
)

// Each branch has its own map: an agent on its own branch edits that map,
// the Floor shows the map of the branch it is on, and merging brings a
// branch's map back.

func postBranchJSON(t *testing.T, handler http.HandlerFunc, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	payload, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	handler(response, httptest.NewRequest(http.MethodPost, path, bytes.NewReader(payload)))
	return response
}

func branchQuery(t *testing.T, server *Server, cwd, query string, params ...any) []map[string]any {
	t.Helper()
	response := postBranchJSON(t, server.handleQuery, "/api/query", map[string]any{
		"workspaceId": "ws", "sql": query, "params": params, "cwd": cwd,
	})
	if response.Code != http.StatusOK {
		t.Fatalf("query status = %d: %s", response.Code, response.Body.String())
	}
	var rows []map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &rows); err != nil {
		t.Fatal(err)
	}
	return rows
}

func editMap(t *testing.T, server *Server, cwd string, actor db.MeaningActor, edits ...db.MeaningEdit) db.MeaningResult {
	t.Helper()
	response := postBranchJSON(t, server.handleArchitectureEdits, "/api/architecture/edits", map[string]any{
		"workspaceId": "ws", "actor": actor, "edits": edits, "cwd": cwd,
	})
	if response.Code != http.StatusOK {
		t.Fatalf("edit status = %d: %s", response.Code, response.Body.String())
	}
	var result db.MeaningResult
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	return result
}

func liveSystemName(t *testing.T, server *Server, id string) string {
	t.Helper()
	rows := branchQuery(t, server, "", `SELECT name FROM systems WHERE id = ?`, id)
	if len(rows) == 0 {
		return ""
	}
	return rows[0]["name"].(string)
}

func branchMapsView(t *testing.T, server *Server) map[string]any {
	t.Helper()
	response := httptest.NewRecorder()
	server.handleBranchMaps(response, httptest.NewRequest(http.MethodGet, "/api/branch-maps?workspace=ws", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("branch maps status = %d: %s", response.Code, response.Body.String())
	}
	var view map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &view); err != nil {
		t.Fatal(err)
	}
	return view
}

type branchMapFixture struct {
	server              *Server
	repo, agent         string
	mainRoot, agentRoot string
	platform            string
}

func newBranchMapFixture(t *testing.T) branchMapFixture {
	t.Helper()
	repo := newCheckoutRepo(t)
	agent := filepath.Join(t.TempDir(), "agent")
	runWorktreeGit(t, repo, "worktree", "add", "-b", "agent", agent, "feature")
	server := openCheckoutServer(t, t.TempDir(), repo)
	t.Cleanup(func() { server.closeDB("ws") })
	settleCheckout(server)
	f := branchMapFixture{server: server, repo: repo, agent: agent, mainRoot: server.focusedRootID(t)}
	for _, checkout := range getCheckouts(t, server).Checkouts {
		if checkout.Branch == "agent" {
			f.agentRoot = checkout.RootID
		}
	}
	waitForWorktreeTest(t, "branch maps for both checkouts", func() bool {
		view := branchMapsView(t, server)
		branches, _ := view["branches"].([]any)
		return view["enabled"] == true && view["live"] == "main" && len(branches) == 2
	})
	api := branchQuery(t, server, "", `SELECT id FROM files WHERE rel_path = 'api.go'`)[0]["id"].(string)
	result := editMap(t, server, "", db.MeaningActor{Kind: "human"},
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "platform", Name: "Platform", FileIDs: []string{api}})
	f.platform = result.Changes[0].SystemID
	return f
}

func TestAnAgentOnItsOwnBranchEditsThatBranchsMap(t *testing.T) {
	f := newBranchMapFixture(t)
	claude := db.MeaningActor{Kind: "agent", Agent: "claude"}

	// The agent sees and edits its branch's map, files of its branch included.
	storage := branchQuery(t, f.server, f.agent, `SELECT id FROM files WHERE rel_path = 'storage.go'`)
	if len(storage) != 1 {
		t.Fatalf("the agent's branch adds storage.go: %#v", storage)
	}
	editMap(t, f.server, f.agent, claude,
		db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Core"},
		db.MeaningEdit{Op: db.MeaningAssign, SystemID: f.platform, FileIDs: []string{storage[0]["id"].(string)}})
	if name := liveSystemName(t, f.server, f.platform); name != "Platform" {
		t.Fatalf("the Floor's map changed to %q", name)
	}
	if rows := branchQuery(t, f.server, f.agent, `SELECT name FROM systems WHERE id = ?`, f.platform); rows[0]["name"] != "Core" {
		t.Fatalf("the agent reads %#v", rows)
	}
	view := branchMapsView(t, f.server)
	for _, raw := range view["branches"].([]any) {
		branch := raw.(map[string]any)
		if branch["branch"] == "agent" && (len(branch["systems"].([]any)) != 1 || branch["renamed"].(map[string]any)[f.platform] != "Core") {
			t.Fatalf("agent's summary: %#v", branch)
		}
	}

	// Main's map changes after the branch was cut: the branch receives it.
	editMap(t, f.server, "", db.MeaningActor{Kind: "human"},
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "docs", Name: "Docs"})
	if rows := branchQuery(t, f.server, f.agent, `SELECT name FROM systems WHERE id = 'docs'`); len(rows) != 1 {
		t.Fatal("the branch did not receive main's new system")
	}

	// The Floor on the agent's checkout shows the agent's map.
	sqlDB, _ := f.server.dbFor("ws")
	focusCheckout(t, f.server, f.agentRoot)
	waitForWorktreeTest(t, "the agent's map on the Floor", func() bool {
		files, _ := db.GetFilesByRoot(sqlDB, f.agentRoot)
		for _, file := range files {
			if file.RelPath == "storage.go" && file.SystemID != nil && *file.SystemID == f.platform {
				return liveSystemName(t, f.server, f.platform) == "Core"
			}
		}
		return false
	})
	settleCheckout(f.server)

	// And back.
	focusCheckout(t, f.server, f.mainRoot)
	waitForWorktreeTest(t, "main's map back on the Floor", func() bool {
		return liveSystemName(t, f.server, f.platform) == "Platform" &&
			branchMapsView(t, f.server)["live"] == "main"
	})
	settleCheckout(f.server)
	if name := liveSystemName(t, f.server, "docs"); name != "Docs" {
		t.Fatalf("main lost its own system: %q", name)
	}

	// Merging brings the agent's map in as reviewable edits.
	since := time.Now().UnixMilli() - 1 // the journal reads strictly after
	response := postBranchJSON(t, f.server.handleBranchMapMerge, "/api/branch-maps/merge",
		map[string]any{"workspaceId": "ws", "branch": "agent", "into": "main"})
	if response.Code != http.StatusOK {
		t.Fatalf("merge: %d %s", response.Code, response.Body.String())
	}
	if name := liveSystemName(t, f.server, f.platform); name != "Core" {
		t.Fatalf("after the merge main's map says %q", name)
	}
	renamed := false
	for _, event := range journalSince(t, f.server, since) {
		if event.Kind == db.EventSystemRenamed && event.Branch == "main" {
			renamed = true
		}
	}
	if !renamed {
		t.Fatal("the merged rename is not in main's history")
	}
}

func undoEdits(t *testing.T, server *Server, results ...db.MeaningResult) *httptest.ResponseRecorder {
	t.Helper()
	ids := []int64{}
	for _, result := range results {
		for _, change := range result.Changes {
			ids = append(ids, change.EventIDs...)
		}
	}
	return postBranchJSON(t, server.handleArchitectureUndo, "/api/architecture/undo", map[string]any{
		"workspaceId": "ws", "actor": db.MeaningActor{Kind: "human"}, "eventIds": ids,
	})
}

func TestUndoingAnEditPutsBackTheMapItWasMadeOn(t *testing.T) {
	f := newBranchMapFixture(t)
	codex := db.MeaningActor{Kind: "agent", Agent: "codex"}
	onBranch := editMap(t, f.server, f.agent, codex, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Core"})

	// Undone from the Review Changes the person reads on main: the rename
	// comes off the agent's map, and main's map is left as it is.
	if response := undoEdits(t, f.server, onBranch); response.Code != http.StatusOK {
		t.Fatalf("undo status = %d: %s", response.Code, response.Body.String())
	}
	if rows := branchQuery(t, f.server, f.agent, `SELECT name FROM systems WHERE id = ?`, f.platform); rows[0]["name"] != "Platform" {
		t.Fatalf("the agent's map still reads %#v", rows)
	}
	if name := liveSystemName(t, f.server, f.platform); name != "Platform" {
		t.Fatalf("main's map changed: %q", name)
	}
	for _, raw := range branchMapsView(t, f.server)["branches"].([]any) {
		if branch := raw.(map[string]any); branch["branch"] == "agent" && len(branch["systems"].([]any)) != 0 {
			t.Fatalf("the agent's map still changes something: %#v", branch)
		}
	}

	// Edits on both maps undone together: each on its own.
	onMain := editMap(t, f.server, "", db.MeaningActor{Kind: "human"}, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "docs", Name: "Docs"})
	again := editMap(t, f.server, f.agent, codex, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Core"})
	if response := undoEdits(t, f.server, again, onMain); response.Code != http.StatusOK {
		t.Fatalf("undo both status = %d: %s", response.Code, response.Body.String())
	}
	if rows := branchQuery(t, f.server, f.agent, `SELECT name FROM systems WHERE id = ?`, f.platform); rows[0]["name"] != "Platform" {
		t.Fatalf("the agent's map reads %#v", rows)
	}
	if rows := branchQuery(t, f.server, "", `SELECT id FROM systems WHERE name = 'Docs'`); len(rows) != 0 {
		t.Fatalf("main's new system was not undone: %#v", rows)
	}
}

func TestClashingMapEditsWaitForAChoice(t *testing.T) {
	f := newBranchMapFixture(t)
	editMap(t, f.server, f.agent, db.MeaningActor{Kind: "agent", Agent: "codex"},
		db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Core"})
	editMap(t, f.server, "", db.MeaningActor{Kind: "human"},
		db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Base"})
	time.Sleep(600 * time.Millisecond) // the live capture settles

	response := postBranchJSON(t, f.server.handleBranchMapMerge, "/api/branch-maps/merge",
		map[string]any{"workspaceId": "ws", "branch": "agent"})
	if response.Code != http.StatusOK {
		t.Fatalf("merge: %d %s", response.Code, response.Body.String())
	}
	if name := liveSystemName(t, f.server, f.platform); name != "Base" {
		t.Fatalf("a clash was settled without asking: %q", name)
	}
	conflicts := branchMapsView(t, f.server)["conflicts"].([]any)
	if len(conflicts) != 1 {
		t.Fatalf("conflicts = %#v", conflicts)
	}
	group := conflicts[0].(map[string]any)
	if group["ours"] != "named Base" || group["theirs"] != "named Core" || group["from"] != "agent" || group["into"] != "main" {
		t.Fatalf("the clash reads %#v", group)
	}
	keys := group["keys"].([]any)
	response = postBranchJSON(t, f.server.handleBranchMapResolve, "/api/branch-maps/resolve",
		map[string]any{"workspaceId": "ws", "into": "main", "keys": keys, "revision": group["revision"], "choice": "theirs"})
	if response.Code != http.StatusOK {
		t.Fatalf("resolve: %d %s", response.Code, response.Body.String())
	}
	if name := liveSystemName(t, f.server, f.platform); name != "Core" {
		t.Fatalf("taking the branch's side left %q", name)
	}
	if left := branchMapsView(t, f.server)["conflicts"].([]any); len(left) != 0 {
		t.Fatalf("resolved clashes remain: %#v", left)
	}
}

func TestMergingTheCodeInGitMergesTheMap(t *testing.T) {
	f := newBranchMapFixture(t)
	editMap(t, f.server, f.agent, db.MeaningActor{Kind: "agent", Agent: "claude"},
		db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Core"})
	writeCheckoutFile(t, f.agent, "api.go", "package sample\n\nfunc Api() { Store() }\n\nfunc More() {}\n")
	runWorktreeGit(t, f.agent, "commit", "-qam", "agent work")
	runWorktreeGit(t, f.repo, "merge", "-q", "--no-edit", "agent")

	sqlDB, _ := f.server.dbFor("ws")
	waitForWorktreeTest(t, "the merge noticed", func() bool {
		f.server.branchMaps.mu.Lock()
		f.server.branchMaps.lastDetect["ws"] = time.Time{}
		f.server.branchMaps.mu.Unlock()
		f.server.detectBranchMerges(sqlDB, "ws")
		return liveSystemName(t, f.server, f.platform) == "Core"
	})
	for _, raw := range branchMapsView(t, f.server)["branches"].([]any) {
		branch := raw.(map[string]any)
		if branch["branch"] == "agent" && branch["mergedInto"] != "main" {
			t.Fatalf("agent's map is not marked merged: %#v", branch)
		}
	}

	// The branch goes on after the merge: it has work of its own again.
	writeCheckoutFile(t, f.agent, "api.go", "package sample\n\nfunc Api() { Store() }\n\nfunc More() {}\n\nfunc Again() {}\n")
	runWorktreeGit(t, f.agent, "commit", "-qam", "more agent work")
	waitForWorktreeTest(t, "the branch open again", func() bool {
		if _, err := f.server.ensureBranchMaps(sqlDB, "ws"); err != nil {
			t.Fatal(err)
		}
		for _, raw := range branchMapsView(t, f.server)["branches"].([]any) {
			branch := raw.(map[string]any)
			if branch["branch"] == "agent" {
				return branch["mergedInto"] == nil
			}
		}
		return false
	})
}

func TestABranchMadeHereStartsFromTheMapItWasMadeOn(t *testing.T) {
	f := newBranchMapFixture(t)
	response := postBranchJSON(t, f.server.handleSwitchBranch, "/api/checkouts/switch",
		map[string]any{"workspaceId": "ws", "branch": "spike", "create": true})
	if response.Code != http.StatusOK {
		t.Fatalf("create branch: %d %s", response.Code, response.Body.String())
	}
	waitForWorktreeTest(t, "spike on the Floor", func() bool { return branchMapsView(t, f.server)["live"] == "spike" })
	editMap(t, f.server, "", db.MeaningActor{Kind: "human"},
		db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Spike"})
	time.Sleep(600 * time.Millisecond)
	response = postBranchJSON(t, f.server.handleSwitchBranch, "/api/checkouts/switch",
		map[string]any{"workspaceId": "ws", "branch": "main"})
	if response.Code != http.StatusOK {
		t.Fatalf("switch back: %d %s", response.Code, response.Body.String())
	}
	waitForWorktreeTest(t, "main's map back", func() bool {
		return branchMapsView(t, f.server)["live"] == "main" && liveSystemName(t, f.server, f.platform) == "Platform"
	})
	for _, raw := range branchMapsView(t, f.server)["branches"].([]any) {
		branch := raw.(map[string]any)
		if branch["branch"] == "spike" && branch["parent"] != "main" {
			t.Fatalf("spike's map is built on %v", branch["parent"])
		}
	}
}

func TestAnAgentsReadsReuseItsBranchMapUntilAMapChanges(t *testing.T) {
	f := newBranchMapFixture(t)
	read := func() string {
		return branchQuery(t, f.server, f.agent, `SELECT name FROM systems WHERE id = ?`, f.platform)[0]["name"].(string)
	}
	kept := func() *db.ShadowMap {
		f.server.branchMaps.mu.Lock()
		defer f.server.branchMaps.mu.Unlock()
		for _, entry := range f.server.branchMaps.shadows {
			return entry.shadow
		}
		return nil
	}
	if name := read(); name != "Platform" {
		t.Fatalf("first read = %q", name)
	}
	// Settle what the first read itself announced.
	read()
	first := kept()
	read()
	if first == nil || kept() != first {
		t.Fatal("a read with nothing changed opened the map again")
	}
	// A change on main, which the agent's branch is built on, is read at once.
	editMap(t, f.server, "", db.MeaningActor{Kind: "human"}, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Base"})
	if name := read(); name != "Base" {
		t.Fatalf("the branch read %q after main renamed it", name)
	}
	// And the agent's own edit too.
	editMap(t, f.server, f.agent, db.MeaningActor{Kind: "agent", Agent: "codex"}, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Core"})
	if name := read(); name != "Core" {
		t.Fatalf("the agent read %q after its own rename", name)
	}
	f.server.branchMaps.dropShadows("ws")
	if kept() != nil {
		t.Fatal("closing the project left a branch map open")
	}
}

func TestABranchsMapIsReadByNameAndNeverAnother(t *testing.T) {
	f := newBranchMapFixture(t)
	named := func(branch string) (int, string) {
		response := postBranchJSON(t, f.server.handleQuery, "/api/query", map[string]any{
			"workspaceId": "ws", "sql": `SELECT name FROM systems WHERE id = ?`, "params": []any{f.platform},
			// The reader's own folder does not matter once it names a branch.
			"cwd": f.agent, "branch": branch,
		})
		return response.Code, response.Body.String()
	}
	reads := func(branch, name string) {
		t.Helper()
		if code, body := named(branch); code != http.StatusOK || !strings.Contains(body, `"`+name+`"`) {
			t.Fatalf("%s's map = %d %s, want %s", branch, code, body, name)
		}
	}
	editMap(t, f.server, f.agent, db.MeaningActor{Kind: "agent", Agent: "claude"},
		db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Core"})
	reads("agent", "Core")
	reads("main", "Platform")

	if code, body := named("gone"); code != http.StatusConflict || !strings.Contains(body, "agent, main") {
		t.Fatalf("an unknown branch = %d %s", code, body)
	}
	// A folder that has just moved to another branch no longer speaks for the
	// one it left, whichever of the two Ambio has recorded.
	runWorktreeGit(t, f.agent, "checkout", "-b", "elsewhere")
	if code, body := named("agent"); code != http.StatusConflict {
		t.Fatalf("a branch its folder left = %d %s", code, body)
	}
}
