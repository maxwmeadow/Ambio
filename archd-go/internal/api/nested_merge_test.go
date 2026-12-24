package api

import (
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"ambio.local/archd/internal/db"
)

func nestedFixture(t *testing.T) (*Server, string) {
	t.Helper()
	parent := t.TempDir()
	for _, folder := range []string{"web", "api"} {
		repo := filepath.Join(parent, folder)
		writeRepoFile(t, repo, "shared.go", "package sample\nfunc Run() {}\n")
		runWorktreeGit(t, repo, "init", "-b", "main")
		runWorktreeGit(t, repo, "config", "user.email", "ambio-test@example.com")
		runWorktreeGit(t, repo, "config", "user.name", "Ambio Test")
		runWorktreeGit(t, repo, "add", ".")
		runWorktreeGit(t, repo, "commit", "-m", "base")
	}
	s := auditOpen(t, parent)
	for _, folder := range []string{"web", "api"} {
		id := nestedFile(t, s, folder+"/shared.go")
		editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: folder, Name: folder + " system", FileIDs: []string{id}})
	}
	return s, filepath.Join(parent, "web")
}

func nestedFile(t *testing.T, s *Server, path string) string {
	t.Helper()
	rows := branchQuery(t, s, "", "SELECT id FROM files WHERE rel_path=? OR rel_path=?", path, filepath.FromSlash(path))
	if len(rows) != 1 {
		t.Fatalf("missing %s: %v", path, rows)
	}
	return rows[0]["id"].(string)
}

func nestedSwitch(t *testing.T, s *Server, web string, args ...string) {
	t.Helper()
	runWorktreeGit(t, web, args...)
	s.resyncWorktrees("ws")
	settleCheckout(s)
}

func TestNestedMergeRequiresCodeAndJournalsTheReceivingEdit(t *testing.T) {
	t.Parallel()
	s, web := nestedFixture(t)
	nestedSwitch(t, s, web, "switch", "-c", "feature")
	commitFile(t, web, "cart.go", "package sample\nfunc Cart() {}\n", "cart")
	writeCheckoutFile(t, web, "draft.go", "package sample\nfunc Draft() {}\n")
	s.resyncWorktrees("ws")
	settleCheckout(s)
	editMap(t, s, web, auditAgent,
		db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: "Web checkout"},
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "cart", Name: "Cart", FileIDs: []string{nestedFile(t, s, "web/cart.go")}},
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "draft", Name: "Draft", FileIDs: []string{nestedFile(t, s, "web/draft.go")}})
	runWorktreeGit(t, web, "stash", "push", "-u")
	nestedSwitch(t, s, web, "switch", "main")
	if liveSystemName(t, s, "cart") != "" || liveSystemName(t, s, "web") != "web system" {
		t.Fatal("branch changes leaked before merge")
	}
	nestedSwitch(t, s, web, "merge", "--ff-only", "feature")
	if liveSystemName(t, s, "cart") != "Cart" || liveSystemName(t, s, "draft") != "" || liveSystemName(t, s, "web") != "Web checkout" || liveSystemName(t, s, "api") != "api system" {
		t.Fatalf("unexpected merge: %v %v", branchQuery(t, s, "", "SELECT id,name FROM systems"), branchMapsView(t, s))
	}
	if rows := branchQuery(t, s, "", "SELECT id FROM files WHERE system_id='cart'"); len(rows) != 1 {
		t.Fatalf("cart assignment: %v", rows)
	}
	rows := branchQuery(t, s, "", "SELECT id FROM structural_events WHERE subject_id='web' AND kind=? ORDER BY id DESC", db.EventSystemRenamed)
	if len(rows) != 2 {
		t.Fatalf("missing target journal row: %v", rows)
	}
	response := postBranchJSON(t, s.handleArchitectureUndo, "/api/architecture/undo", map[string]any{"workspaceId": "ws", "actor": auditHuman, "eventIds": []any{rows[0]["id"]}})
	if response.Code != 200 || liveSystemName(t, s, "web") != "web system" {
		t.Fatalf("merged undo: %s", response.Body.String())
	}
	nestedSwitch(t, s, web, "switch", "feature")
	runWorktreeGit(t, web, "stash", "pop")
	runWorktreeGit(t, web, "add", "draft.go")
	runWorktreeGit(t, web, "commit", "-m", "draft")
	nestedSwitch(t, s, web, "switch", "main")
	nestedSwitch(t, s, web, "merge", "--ff-only", "feature")
	if liveSystemName(t, s, "draft") != "Draft" || liveSystemName(t, s, "web") != "web system" || len(branchQuery(t, s, "", "SELECT id FROM files WHERE system_id='draft'")) != 1 {
		t.Fatalf("retry lost the draft or reapplied undo: %v", branchMapsView(t, s))
	}
}

func TestNestedBranchRenameRetainsMapAndUndo(t *testing.T) {
	t.Parallel()
	s, web := nestedFixture(t)
	nestedSwitch(t, s, web, "switch", "-c", "old")
	change := editMap(t, s, web, auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: "New name"})
	nestedSwitch(t, s, web, "branch", "-m", "renamed")
	if liveSystemName(t, s, "web") != "New name" {
		t.Fatal("branch rename lost system")
	}
	if response := undoEdits(t, s, change); response.Code != 200 || liveSystemName(t, s, "web") != "web system" {
		t.Fatalf("renamed undo: %s", response.Body.String())
	}
}

func TestNestedAgentEditsWaitForTheNewCheckout(t *testing.T) {
	t.Parallel()
	s, web := nestedFixture(t)
	s.mu.RLock()
	monitor := s.worktreeMonitors["ws"]
	s.mu.RUnlock()
	monitor.cancel()
	<-monitor.done
	database, err := s.dbFor("ws")
	if err != nil {
		t.Fatal(err)
	}
	root, _, err := s.focusedRoot(database, "ws")
	if err != nil {
		t.Fatal(err)
	}
	// Simulate the interval after Git switches but before the monitor
	// can update the Floor. Both branches initially point at the same tip.
	runWorktreeGit(t, web, "switch", "-c", "unindexed")
	response := postBranchJSON(t, s.handleArchitectureEdits, "/api/architecture/edits", map[string]any{
		"workspaceId": "ws", "cwd": web, "actor": auditAgent,
		"edits": []db.MeaningEdit{{Op: db.MeaningRename, SystemID: "web", Name: "Too early"}},
	})
	if response.Code != http.StatusConflict || liveSystemName(t, s, "web") != "web system" {
		t.Fatalf("agent reached the wrong map: %d %s", response.Code, response.Body.String())
	}
	s.launchRootSync(database, root, false)
	settleCheckout(s)
	editMap(t, s, web, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: "After switch"})
	runWorktreeGit(t, web, "switch", "main")
	s.launchRootSync(database, root, false)
	settleCheckout(s)
	if liveSystemName(t, s, "web") != "web system" || liveSystemName(t, s, "api") != "api system" {
		t.Fatal("the retried edit leaked into another map")
	}
}

func TestNestedMergeFailureRollsBackAndRetries(t *testing.T) {
	t.Parallel()
	s, web := nestedFixture(t)
	nestedSwitch(t, s, web, "switch", "-c", "retry")
	commitFile(t, web, "retry.go", "package sample\n", "retry")
	editMap(t, s, web, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: "Retry"})
	nestedSwitch(t, s, web, "switch", "main")
	database, err := s.dbFor("ws")
	if err != nil {
		t.Fatal(err)
	}
	// Fail after the receiving edit and its journal row were written.
	if _, err := database.Exec(`CREATE TRIGGER fail_nested BEFORE UPDATE ON nested_branch_maps
		WHEN EXISTS (SELECT 1 FROM systems WHERE id='web' AND name='Retry')
		BEGIN SELECT RAISE(ABORT, 'injected nested failure'); END`); err != nil {
		t.Fatal(err)
	}
	nestedSwitch(t, s, web, "merge", "--ff-only", "retry")
	view := branchMapsView(t, s)
	rows := view["branches"].([]any)
	if len(rows) != 1 || !strings.Contains(rows[0].(map[string]any)["mergeError"].(string), "injected nested failure") {
		t.Fatalf("missing retry notice: %v", view)
	}
	renameCount := func() int {
		return len(branchQuery(t, s, "", "SELECT id FROM structural_events WHERE subject_id='web' AND kind=?", db.EventSystemRenamed))
	}
	if liveSystemName(t, s, "web") != "web system" || renameCount() != 1 {
		t.Fatal("failed merge left a partial edit or journal entry")
	}
	if _, err := database.Exec("DROP TRIGGER fail_nested"); err != nil {
		t.Fatal(err)
	}
	root, _, err := s.focusedRoot(database, "ws")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		unlock := s.branchLock("ws")
		err := s.mergeNestedLocked(database, root)
		unlock()
		if err != nil {
			t.Fatal(err)
		}
	}
	if liveSystemName(t, s, "web") != "Retry" || renameCount() != 2 || len(branchMapsView(t, s)["branches"].([]any)) != 0 {
		t.Fatal("retry must apply once and clear the failure")
	}
}

func TestNestedMergeFileChoiceIncludesItsNewDestination(t *testing.T) {
	t.Parallel()
	s, web := nestedFixture(t)
	nestedSwitch(t, s, web, "switch", "-c", "checkout")
	commitFile(t, web, "work.go", "package sample\n", "work")
	group := "store"
	editMap(t, s, web, auditAgent,
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: group, Name: "Store"},
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "cart", Name: "Cart", ParentID: &group, FileIDs: []string{nestedFile(t, s, "web/shared.go")}})
	nestedSwitch(t, s, web, "switch", "main")
	editMap(t, s, web, auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "basket", Name: "Basket", FileIDs: []string{nestedFile(t, s, "web/shared.go")}})
	nestedSwitch(t, s, web, "merge", "--ff-only", "checkout")
	conflicts := branchMapsView(t, s)["conflicts"].([]any)
	if len(conflicts) != 1 {
		t.Fatalf("expected one placement choice, got %v", conflicts)
	}
	c := conflicts[0].(map[string]any)
	postRun(t, s.handleBranchMapResolve, "/api/branch-maps/resolve", map[string]any{
		"workspaceId": "ws", "choice": "theirs", "keys": c["keys"], "into": c["into"], "revision": c["revision"],
	}, http.StatusOK)
	rows := branchQuery(t, s, "", "SELECT id FROM files WHERE system_id='cart'")
	if len(rows) != 1 || liveSystemName(t, s, group) != "Store" || liveSystemName(t, s, "cart") != "Cart" || liveSystemName(t, s, "api") != "api system" {
		t.Fatal("the selected placement and its parent systems must arrive together")
	}
}

func TestNestedMergeRechecksChoicesAndRecoversDeletedBranch(t *testing.T) {
	t.Parallel()
	s, web := nestedFixture(t)
	rename := func(name string) {
		editMap(t, s, web, auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: name})
	}
	nestedSwitch(t, s, web, "switch", "-c", "feature")
	commitFile(t, web, "work.go", "package sample\n", "work")
	rename("Feature name")
	nestedSwitch(t, s, web, "switch", "main")
	rename("Main name")
	nestedSwitch(t, s, web, "merge", "--ff-only", "feature")
	choice := func() map[string]any {
		view := branchMapsView(t, s)
		conflicts := view["conflicts"].([]any)
		if len(conflicts) != 1 {
			t.Fatalf("wanted one choice: %v", view)
		}
		c := conflicts[0].(map[string]any)
		return map[string]any{"workspaceId": "ws", "choice": "theirs", "keys": c["keys"], "into": c["into"], "revision": c["revision"]}
	}
	old := choice()
	rename("Revised")
	postRun(t, s.handleBranchMapResolve, "/api/branch-maps/resolve", old, http.StatusConflict)
	postRun(t, s.handleBranchMapResolve, "/api/branch-maps/resolve", choice(), http.StatusOK)
	if liveSystemName(t, s, "web") != "Feature name" {
		t.Fatal("choice not applied")
	}
	nestedSwitch(t, s, web, "switch", "-c", "temporary")
	rename("Recovered")
	nestedSwitch(t, s, web, "switch", "main")
	runWorktreeGit(t, web, "branch", "-D", "temporary")
	view := branchMapsView(t, s)
	rows := view["branches"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["gone"] != true {
		t.Fatalf("missing recovery: %v", view)
	}
	row := rows[0].(map[string]any)
	body := map[string]any{"workspaceId": "ws", "branch": row["branch"], "revision": "stale"}
	postRun(t, s.handleBranchMapMerge, "/api/branch-maps/merge", body, http.StatusConflict)
	body["revision"] = row["revision"]
	postRun(t, s.handleBranchMapMerge, "/api/branch-maps/merge", body, http.StatusOK)
	if liveSystemName(t, s, "web") != "Recovered" || liveSystemName(t, s, "api") != "api system" {
		t.Fatal("recovery changed the wrong map")
	}
}
