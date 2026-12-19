//go:build gitreadiness

package api

import (
	"net/http"
	"path/filepath"
	"testing"

	"ambio.local/archd/internal/db"
)

// Acceptance checks for automatic map sync. Run separately until the gaps
// in docs/testing/GIT_MAP_READINESS.md are closed. Only use temporary repos.
var auditHuman = db.MeaningActor{Kind: "human"}
var auditAgent = db.MeaningActor{Kind: "agent", Agent: "audit"}

func auditOpen(t *testing.T, repo string) *Server {
	t.Helper()
	s := openCheckoutServer(t, t.TempDir(), repo)
	t.Cleanup(func() { s.closeDB("ws") })
	settleCheckout(s)
	return s
}

func auditSwitch(t *testing.T, s *Server, repo, branch string, args ...string) {
	t.Helper()
	checkoutAndSettle(t, s, repo, append([]string{"checkout"}, args...)...)
	if live := branchMapsView(t, s)["live"]; live != branch {
		t.Fatalf("wanted %s on the Floor, got %v", branch, live)
	}
}

func TestGitReadinessExternalChild(t *testing.T) {
	repo := newCheckoutRepo(t)
	s := auditOpen(t, repo)
	auditSwitch(t, s, repo, "feature", "feature")
	editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "only", Name: "Feature only"})
	branchMapsView(t, s) // persist the edit before the external checkout
	auditSwitch(t, s, repo, "child", "-b", "child")
	if liveSystemName(t, s, "only") != "Feature only" {
		t.Fatalf("child made from feature lost the parent system: %v", branchMapsView(t, s)["branches"])
	}
}

func TestGitReadinessDetachedCommits(t *testing.T) {
	repo := newCheckoutRepo(t)
	s := auditOpen(t, repo)
	auditSwitch(t, s, repo, "(detached)", "--detach", "feature")
	editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "only", Name: "New revision"})
	branchMapsView(t, s)
	auditSwitch(t, s, repo, "(detached)", "--detach", "main")
	if name := liveSystemName(t, s, "only"); name != "" {
		t.Fatalf("older detached revision inherited %q from the newer revision", name)
	}
}

func TestGitReadinessBranchNameReuse(t *testing.T) {
	repo := newCheckoutRepo(t)
	s := auditOpen(t, repo)
	auditSwitch(t, s, repo, "spike", "-b", "spike", "feature")
	editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "only", Name: "Old spike"})
	branchMapsView(t, s)
	auditSwitch(t, s, repo, "main", "main")
	runWorktreeGit(t, repo, "branch", "-D", "spike")
	branchMapsView(t, s)
	auditSwitch(t, s, repo, "spike", "-b", "spike", "main")
	if name := liveSystemName(t, s, "only"); name != "" {
		t.Fatalf("new spike from main inherited %q from deleted spike", name)
	}
}

func TestGitReadinessSwitchWhileClosed(t *testing.T) {
	repo, data := newCheckoutRepo(t), t.TempDir()
	first := openCheckoutServer(t, data, repo)
	settleCheckout(first)
	editMap(t, first, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "base", Name: "Main"})
	branchMapsView(t, first)
	auditSwitch(t, first, repo, "feature", "feature")
	editMap(t, first, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: "base", Name: "Feature"})
	branchMapsView(t, first)
	first.closeDB("ws")
	runWorktreeGit(t, repo, "checkout", "main")
	second := openCheckoutServer(t, data, repo)
	t.Cleanup(func() { second.closeDB("ws") })
	settleCheckout(second)
	if name := liveSystemName(t, second, "base"); name != "Main" {
		t.Fatalf("reopened main as %q", name)
	}
	auditSwitch(t, second, repo, "feature", "feature")
	if name := liveSystemName(t, second, "base"); name != "Feature" {
		t.Fatalf("reopened feature as %q", name)
	}
}

func TestGitReadinessNestedBranch(t *testing.T) {
	parent := t.TempDir()
	web := filepath.Join(parent, "web")
	for _, repo := range []string{web, filepath.Join(parent, "api")} {
		writeRepoFile(t, repo, "shared.go", "package demo\nfunc Run() {}\n")
		runWorktreeGit(t, repo, "init", "-b", "main")
		runWorktreeGit(t, repo, "config", "user.email", "ambio-test@example.com")
		runWorktreeGit(t, repo, "config", "user.name", "Ambio Test")
		runWorktreeGit(t, repo, "add", ".")
		runWorktreeGit(t, repo, "commit", "-m", "base")
	}
	runWorktreeGit(t, web, "checkout", "-b", "feature")
	writeCheckoutFile(t, web, "cart.go", "package demo\nfunc Cart() {}\n")
	runWorktreeGit(t, web, "add", "cart.go")
	runWorktreeGit(t, web, "commit", "-m", "cart")
	s := auditOpen(t, parent)
	rows := branchQuery(t, s, web, "SELECT id FROM files WHERE rel_path = ? OR rel_path = ?", "web/cart.go", filepath.Join("web", "cart.go"))
	if len(rows) != 1 {
		t.Fatalf("expected one cart file, got %v", rows)
	}
	editMap(t, s, web, auditAgent, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "cart", Name: "Cart", FileIDs: []string{rows[0]["id"].(string)}})
	postRun(t, s.handleSwitchBranch, "/api/checkouts/switch", map[string]any{"workspaceId": "ws", "repository": "web", "branch": "main"}, http.StatusOK)
	settleCheckout(s)
	if rows := branchQuery(t, s, "", "SELECT id FROM files WHERE rel_path LIKE '%cart.go'"); len(rows) != 0 {
		t.Fatal("cart.go still indexed on main")
	}
	if name := liveSystemName(t, s, "cart"); name != "" {
		t.Fatalf("cart.go disappeared but %q remained on web/main, map state %v", name, branchMapsView(t, s))
	}
}

func TestGitReadinessFailedMerge(t *testing.T) {
	f := newBranchMapFixture(t)
	editMap(t, f.server, f.agent, auditAgent,
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "from-agent", Name: "Billing"},
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "independent", Name: "Independent"})
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "from-main", Name: "Billing"})
	d := mustDB(t, f.server)
	result, err := f.server.mergeBranchMap(d, "ws", "agent", "main")
	if err != nil {
		t.Logf("merge refused: %v", err)
		return
	}
	maps, err := db.GetBranchMaps(d, "ws")
	if err != nil {
		t.Fatal(err)
	}
	if maps["agent"].MergedInto == "main" && result.Conflicts == 0 && liveSystemName(t, f.server, "from-agent") == "" {
		t.Fatalf("marked merged without resolving same-name systems, independent system = %q, result = %+v", liveSystemName(t, f.server, "independent"), result)
	}
}

func auditRenameClash(t *testing.T) branchMapFixture {
	t.Helper()
	f := newBranchMapFixture(t)
	editMap(t, f.server, f.agent, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Core"})
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Base"})
	result, err := f.server.mergeBranchMap(mustDB(t, f.server), "ws", "agent", "main")
	if err != nil || result.Conflicts != 1 {
		t.Fatalf("expected rename conflict, got %+v %v", result, err)
	}
	return f
}

func TestGitReadinessFailedResolution(t *testing.T) {
	f := auditRenameClash(t)
	group := branchMapsView(t, f.server)["conflicts"].([]any)[0].(map[string]any)
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "another", Name: "Core"})
	response := postBranchJSON(t, f.server.handleBranchMapResolve, "/api/branch-maps/resolve", map[string]any{
		"workspaceId": "ws", "into": "main", "keys": group["keys"], "choice": "theirs",
	})
	if liveSystemName(t, f.server, f.platform) != "Core" && len(branchMapsView(t, f.server)["conflicts"].([]any)) == 0 {
		t.Fatalf("resolution failed and the conflict vanished: HTTP %d %s", response.Code, response.Body.String())
	}
}

func TestGitReadinessStaleResolution(t *testing.T) {
	f := auditRenameClash(t)
	group := branchMapsView(t, f.server)["conflicts"].([]any)[0].(map[string]any)
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Newer decision"})
	response := postBranchJSON(t, f.server.handleBranchMapResolve, "/api/branch-maps/resolve", map[string]any{
		"workspaceId": "ws", "into": "main", "keys": group["keys"], "choice": "theirs",
	})
	if name := liveSystemName(t, f.server, f.platform); name != "Newer decision" {
		t.Fatalf("old choice overwrote a newer decision with %q: HTTP %d %s", name, response.Code, response.Body.String())
	}
}

func TestGitReadinessUncommittedFiles(t *testing.T) {
	f := newBranchMapFixture(t)
	writeCheckoutFile(t, f.agent, "local.go", "package sample\nfunc Unfinished() {}\n")
	waitForWorktreeTest(t, "local.go in the agent checkout", func() bool {
		f.server.invalidateCollisionCache("ws")
		for _, checkout := range getCheckouts(t, f.server).Checkouts {
			if checkout.RootID == f.agentRoot {
				for _, file := range checkout.Overlay {
					if file.Path == "local.go" && file.Change == overlayAdded {
						return true
					}
				}
			}
		}
		return false
	})
	files := branchQuery(t, f.server, f.agent, "SELECT id FROM files WHERE rel_path='local.go'")
	if len(files) != 1 {
		t.Fatalf("agent could not see its own untracked file: %v", files)
	}
	editMap(t, f.server, f.agent, auditAgent, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "unfinished", Name: "Unfinished", FileIDs: []string{files[0]["id"].(string)}})
	runWorktreeGit(t, f.repo, "merge", "--ff-only", "agent")
	if got := runWorktreeGit(t, f.repo, "ls-files", "--", "local.go"); got != "" {
		t.Fatalf("fixture unexpectedly committed %s", got)
	}
	d := mustDB(t, f.server)
	f.server.branchMaps.mu.Lock()
	delete(f.server.branchMaps.lastDetect, "ws")
	f.server.branchMaps.mu.Unlock()
	f.server.detectBranchMerges(d, "ws")
	settleCheckout(f.server)
	if name := liveSystemName(t, f.server, "unfinished"); name != "" {
		state, err := db.GetBranchMapState(d, "ws")
		if err != nil {
			t.Fatal(err)
		}
		t.Fatalf("merged %q although local.go was never committed, pending %v", name, state.Pending)
	}
}

func TestGitReadinessRemovedWorktree(t *testing.T) {
	f := newBranchMapFixture(t)
	runWorktreeGit(t, f.repo, "worktree", "remove", f.agent)
	d := mustDB(t, f.server)
	f.server.resyncWorktrees("ws")
	waitForWorktreeTest(t, "agent checkout deactivated", func() bool {
		_, found, err := resolveWorkspaceRootForCwd(d, "ws", f.agent)
		return err == nil && !found
	})
	response := postBranchJSON(t, f.server.handleArchitectureEdits, "/api/architecture/edits", map[string]any{
		"workspaceId": "ws", "cwd": f.agent, "actor": auditAgent,
		"edits": []db.MeaningEdit{{Op: db.MeaningRename, SystemID: f.platform, Name: "Late edit"}},
	})
	if name := liveSystemName(t, f.server, f.platform); name != "Platform" {
		t.Fatalf("edit addressed to a removed worktree changed main to %q, HTTP %d", name, response.Code)
	}
}

func TestGitReadinessTwoConflicts(t *testing.T) {
	f := newBranchMapFixture(t)
	other := filepath.Join(t.TempDir(), "other")
	runWorktreeGit(t, f.repo, "worktree", "add", "-b", "other", other, "main")
	d := mustDB(t, f.server)
	f.server.resyncWorktrees("ws")
	waitForWorktreeTest(t, "two independent branch maps", func() bool {
		maps, err := db.GetBranchMaps(d, "ws")
		return err == nil && maps["other"].Parent == "main" && maps["agent"].Parent == "main"
	})
	editMap(t, f.server, f.agent, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "First"})
	editMap(t, f.server, other, db.MeaningActor{Kind: "agent", Agent: "other"}, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Second"})
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Base"})
	for _, branch := range []string{"agent", "other"} {
		result, err := f.server.mergeBranchMap(d, "ws", branch, "main")
		if err != nil {
			if branch == "other" {
				break
			} // Refusing a second merge while the first awaits review is safe.
			t.Fatal(err)
		}
		if result.Conflicts != 1 {
			t.Fatalf("expected competing rename from %s, got %+v", branch, result)
		}
	}
	conflicts, err := db.GetBranchMapConflicts(d, "ws", "main")
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range conflicts {
		if c.From == "agent" && c.Theirs == "First" {
			return
		}
	}
	t.Fatalf("lost the first unresolved rename, remaining conflicts: %+v", conflicts)
}

func TestGitReadinessPulledRename(t *testing.T) {
	_, repo, teammate := newSyncedCheckout(t)
	s := auditOpen(t, repo)
	files := branchQuery(t, s, "", "SELECT id FROM files WHERE rel_path='api.go'")
	if len(files) != 1 {
		t.Fatalf("expected api.go: %v", files)
	}
	editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "api", Name: "API",
		FileIDs: []string{files[0]["id"].(string)}})
	branchMapsView(t, s)
	runWorktreeGit(t, teammate, "mv", "api.go", "renamed.go")
	runWorktreeGit(t, teammate, "commit", "-m", "rename with no content changes")
	runWorktreeGit(t, teammate, "push")
	syncAction(t, s, "pull", http.StatusOK)
	if change := runWorktreeGit(t, repo, "diff", "--name-status", "-M", "HEAD~1", "HEAD"); change != "R100\tapi.go\trenamed.go" {
		t.Fatalf("expected an exact Git rename, got %q", change)
	}
	settleCheckout(s)
	rows := branchQuery(t, s, "", "SELECT rel_path, system_id FROM files ORDER BY rel_path")
	if len(rows) != 1 || rows[0]["rel_path"] != "renamed.go" || rows[0]["system_id"] != "api" {
		t.Fatalf("after a teammate's exact rename and a fast-forward pull, expected renamed.go in API, got %v", rows)
	}
}

func TestGitReadinessSquashReview(t *testing.T) {
	f := newBranchMapFixture(t)
	editMap(t, f.server, f.agent, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Squashed"})
	runWorktreeGit(t, f.repo, "merge", "--squash", "agent")
	runWorktreeGit(t, f.repo, "commit", "-m", "squash the work")
	runWorktreeGit(t, f.repo, "worktree", "remove", f.agent)
	runWorktreeGit(t, f.repo, "branch", "-D", "agent")
	f.server.resyncWorktrees("ws")
	waitForWorktreeTest(t, "deleted branch available for manual review", func() bool {
		for _, raw := range branchMapsView(t, f.server)["branches"].([]any) {
			row := raw.(map[string]any)
			if row["branch"] == "agent" && row["gone"] == true {
				return true
			}
		}
		return false
	})
	if name := liveSystemName(t, f.server, f.platform); name != "Platform" {
		t.Fatalf("unexpected automatic decision after squash: %q", name)
	}
	response := postBranchJSON(t, f.server.handleBranchMapMerge, "/api/branch-maps/merge",
		map[string]any{"workspaceId": "ws", "branch": "agent", "into": "main"})
	if response.Code != http.StatusOK || liveSystemName(t, f.server, f.platform) != "Squashed" {
		t.Fatalf("could not bring in the reviewed map: %d %s", response.Code, response.Body.String())
	}
}
