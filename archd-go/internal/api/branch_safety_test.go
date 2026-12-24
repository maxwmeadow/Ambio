package api

import (
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"ambio.local/archd/internal/db"
)

var auditHuman = db.MeaningActor{Kind: "human"}
var auditAgent = db.MeaningActor{Kind: "agent", Agent: "audit"}

func TestGitReadinessFailedMerge(t *testing.T) {
	t.Parallel()
	f := newBranchMapFixture(t)
	editMap(t, f.server, f.agent, auditAgent,
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "from-agent", Name: "Billing"},
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "independent", Name: "Independent"})
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "from-main", Name: "Billing"})
	d := mustDB(t, f.server)
	result, failure := f.server.mergeBranchMap(d, "ws", "agent", "main")
	if failure == nil || !strings.Contains(failure.Error(), "Billing") || result.Applied != 0 {
		t.Fatalf("expected a clear, atomic rejection: %+v %v", result, failure)
	}
	maps, err := db.GetBranchMaps(d, "ws")
	if err != nil {
		t.Fatal(err)
	}
	if maps["agent"].MergedInto != "" || liveSystemName(t, f.server, "independent") != "" {
		t.Fatal("failed merge partially applied or marked complete")
	}
	mergeError := func() string {
		t.Helper()
		for _, raw := range branchMapsView(t, f.server)["branches"].([]any) {
			branch := raw.(map[string]any)
			if branch["branch"] == "agent" {
				message, _ := branch["mergeError"].(string)
				return message
			}
		}
		t.Fatal("agent branch disappeared")
		return ""
	}
	f.server.reportMapMergeFailure("ws", "agent", failure)
	if !strings.Contains(mergeError(), "Billing") {
		t.Fatal("background failure was not visible")
	}
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: "from-main", Name: "Accounts"})
	if _, err := f.server.mergeBranchMap(d, "ws", "agent", "main"); err != nil {
		t.Fatal(err)
	}
	if liveSystemName(t, f.server, "independent") != "Independent" || liveSystemName(t, f.server, "from-agent") != "Billing" {
		t.Fatal("retry did not bring in both changes")
	}
	if mergeError() != "" {
		t.Fatal("failure notice remained after retry")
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
	t.Parallel()
	f := auditRenameClash(t)
	group := branchMapsView(t, f.server)["conflicts"].([]any)[0].(map[string]any)
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "another", Name: "Core"})
	response := postBranchJSON(t, f.server.handleBranchMapResolve, "/api/branch-maps/resolve", map[string]any{
		"workspaceId": "ws", "into": "main", "keys": group["keys"], "revision": group["revision"], "choice": "theirs",
	})
	if response.Code != http.StatusConflict || liveSystemName(t, f.server, f.platform) != "Base" || len(branchMapsView(t, f.server)["conflicts"].([]any)) != 1 {
		t.Fatalf("resolution failed and the conflict vanished: HTTP %d %s", response.Code, response.Body.String())
	}
}

func TestGitReadinessStaleResolution(t *testing.T) {
	t.Parallel()
	f := auditRenameClash(t)
	group := branchMapsView(t, f.server)["conflicts"].([]any)[0].(map[string]any)
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Newer decision"})
	response := postBranchJSON(t, f.server.handleBranchMapResolve, "/api/branch-maps/resolve", map[string]any{
		"workspaceId": "ws", "into": "main", "keys": group["keys"], "revision": group["revision"], "choice": "theirs",
	})
	if name := liveSystemName(t, f.server, f.platform); response.Code != http.StatusConflict || name != "Newer decision" {
		t.Fatalf("old choice overwrote a newer decision with %q: HTTP %d %s", name, response.Code, response.Body.String())
	}
}

func TestGitReadinessRemovedWorktree(t *testing.T) {
	t.Parallel()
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
	if name := liveSystemName(t, f.server, f.platform); response.Code != http.StatusConflict || name != "Platform" {
		t.Fatalf("edit addressed to a removed worktree changed main to %q, HTTP %d", name, response.Code)
	}
}

func TestGitReadinessTwoConflicts(t *testing.T) {
	t.Parallel()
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
	if result, err := f.server.mergeBranchMap(d, "ws", "agent", "main"); err != nil || result.Conflicts != 1 {
		t.Fatalf("expected first conflict, got %+v %v", result, err)
	}
	if _, err := f.server.mergeBranchMap(d, "ws", "other", "main"); err == nil || !strings.Contains(err.Error(), "pending") {
		t.Fatalf("expected a deferred second merge, got %v", err)
	}
	group := auditConflict(t, f.server)
	if group["from"] != "agent" || group["theirs"] != "named First" {
		t.Fatalf("lost the first choice: %v", group)
	}
	auditResolve(t, f.server, group, "ours", http.StatusOK)
	if result, err := f.server.mergeBranchMap(d, "ws", "other", "main"); err != nil || result.Conflicts != 1 {
		t.Fatalf("expected the second decision to remain available, got %+v %v", result, err)
	}
	if next := auditConflict(t, f.server); next["from"] != "other" || next["theirs"] != "named Second" {
		t.Fatalf("lost the second choice: %v", next)
	}
	// Both choices target the very same key. The first must not settle the second.
	auditResolve(t, f.server, group, "theirs", http.StatusConflict)
	if name := liveSystemName(t, f.server, f.platform); name != "Base" {
		t.Fatalf("old choice reached second conflict: %q", name)
	}
}

func auditConflict(t *testing.T, s *Server) map[string]any {
	t.Helper()
	groups := branchMapsView(t, s)["conflicts"].([]any)
	if len(groups) != 1 {
		t.Fatalf("expected one conflict, got %v", groups)
	}
	g := groups[0].(map[string]any)
	if g["revision"] == nil || g["revision"] == "" {
		t.Fatalf("missing revision: %v", g)
	}
	return g
}

func auditResolve(t *testing.T, s *Server, group map[string]any, choice string, status int) {
	t.Helper()
	response := postBranchJSON(t, s.handleBranchMapResolve, "/api/branch-maps/resolve", map[string]any{
		"workspaceId": "ws", "into": "main", "keys": group["keys"], "revision": group["revision"], "choice": choice,
	})
	if response.Code != status {
		t.Fatalf("resolve wanted %d, got %d %s", status, response.Code, response.Body.String())
	}
}

func TestBranchChoiceTracksBothSides(t *testing.T) {
	t.Parallel()
	f := auditRenameClash(t)
	first := auditConflict(t, f.server)
	description := "Added during review"
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningDescribe, SystemID: f.platform, Description: &description})
	auditResolve(t, f.server, first, "theirs", http.StatusConflict)
	first = auditConflict(t, f.server)
	editMap(t, f.server, f.agent, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Later"})
	auditResolve(t, f.server, first, "ours", http.StatusConflict)
	fresh := auditConflict(t, f.server)
	if fresh["theirs"] != "named Later" || fresh["revision"] == first["revision"] {
		t.Fatalf("stale incoming choice: %v", fresh)
	}
	auditResolve(t, f.server, fresh, "theirs", http.StatusOK)
	if name := liveSystemName(t, f.server, f.platform); name != "Later" {
		t.Fatalf("reviewed edit lost: %q", name)
	}
}

func TestBranchResolutionCannotSilentlyDropRename(t *testing.T) {
	t.Parallel()
	f := auditRenameClash(t)
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningUngroup, SystemID: f.platform})
	fresh := auditConflict(t, f.server)
	auditResolve(t, f.server, fresh, "theirs", http.StatusConflict)
	if next := auditConflict(t, f.server); next["theirs"] != "named Core" {
		t.Fatalf("lost incoming name: %v", next)
	}
	auditResolve(t, f.server, fresh, "ours", http.StatusOK)
}

func TestBranchMergeIntoBackgroundMap(t *testing.T) {
	t.Parallel()
	f := newBranchMapFixture(t)
	d := mustDB(t, f.server)
	editMap(t, f.server, f.agent, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Core"})
	focusCheckout(t, f.server, f.agentRoot)
	waitForWorktreeTest(t, "agent checkout on Floor", func() bool {
		return branchMapsView(t, f.server)["live"] == "agent" && liveSystemName(t, f.server, f.platform) == "Core"
	})
	settleCheckout(f.server)
	if _, err := d.Exec(`CREATE TRIGGER fail_shadow BEFORE UPDATE ON branch_maps WHEN NEW.merged_into='main'
		BEGIN SELECT RAISE(ABORT, 'injected shadow failure'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.server.mergeBranchMap(d, "ws", "agent", "main"); err == nil || !strings.Contains(err.Error(), "injected shadow failure") {
		t.Fatalf("unexpected error: %v", err)
	}
	checkName := func(want string) {
		t.Helper()
		maps, err := db.GetBranchMaps(d, "ws")
		if err != nil || db.ResolveBranchMap(maps, "main").Name(f.platform) != want {
			t.Fatalf("wanted main to have %q: %v %v", want, maps, err)
		}
	}
	checkName("Platform")
	if _, err := d.Exec("DROP TRIGGER fail_shadow"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.server.mergeBranchMap(d, "ws", "agent", "main"); err != nil {
		t.Fatal(err)
	}
	checkName("Core")
}

func TestBranchMergeWriteFailureRollsBack(t *testing.T) {
	t.Parallel()
	f := newBranchMapFixture(t)
	d := mustDB(t, f.server)
	editMap(t, f.server, f.agent, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Core"}, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "clean", Name: "Clean"})
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Base"})
	branchMapsView(t, f.server)
	// Fail the final write, after the edit, journal, layer and conflict insert.
	if _, err := d.Exec(`CREATE TRIGGER fail_finish BEFORE UPDATE ON branch_maps WHEN NEW.merged_into='main'
		BEGIN SELECT RAISE(ABORT, 'injected merge failure'); END`); err != nil {
		t.Fatal(err)
	}
	_, err := f.server.mergeBranchMap(d, "ws", "agent", "main")
	if err == nil || !strings.Contains(err.Error(), "injected merge failure") {
		t.Fatalf("unexpected error: %v", err)
	}
	if _, err := d.Exec("DROP TRIGGER fail_finish"); err != nil {
		t.Fatal(err)
	}
	if liveSystemName(t, f.server, "clean") != "" || len(branchMapsView(t, f.server)["conflicts"].([]any)) != 0 {
		t.Fatal("partial live state survived failed merge")
	}
	for _, e := range eventsIn(t, f.server) {
		if e.Branch == "main" && e.SubjectID == "clean" {
			t.Fatal("rolled-back merge leaked into journal")
		}
	}
	f.server.closeDB("ws")
	reopened := openCheckoutServer(t, f.server.dataDir, f.repo)
	t.Cleanup(func() { reopened.closeDB("ws") })
	settleCheckout(reopened)
	if liveSystemName(t, reopened, "clean") != "" {
		t.Fatal("rolled-back edit reappeared on restart")
	}
	r, err := reopened.mergeBranchMap(mustDB(t, reopened), "ws", "agent", "main")
	if err != nil || r.Conflicts != 1 || liveSystemName(t, reopened, "clean") != "Clean" {
		t.Fatalf("retry: %+v %v", r, err)
	}
}

func TestBranchResolutionWriteFailureSurvivesRestart(t *testing.T) {
	t.Parallel()
	f := auditRenameClash(t)
	d := mustDB(t, f.server)
	first := auditConflict(t, f.server)
	if _, err := d.Exec(`CREATE TRIGGER fail_resolve BEFORE DELETE ON branch_map_conflicts
		BEGIN SELECT RAISE(ABORT, 'injected conflict failure'); END`); err != nil {
		t.Fatal(err)
	}
	auditResolve(t, f.server, first, "theirs", http.StatusConflict)
	if _, err := d.Exec("DROP TRIGGER fail_resolve"); err != nil {
		t.Fatal(err)
	}
	f.server.closeDB("ws")
	reopened := openCheckoutServer(t, f.server.dataDir, f.repo)
	t.Cleanup(func() { reopened.closeDB("ws") })
	settleCheckout(reopened)
	if liveSystemName(t, reopened, f.platform) != "Base" {
		t.Fatal("failed resolution was applied")
	}
	fresh := auditConflict(t, reopened)
	auditResolve(t, reopened, fresh, "theirs", http.StatusOK)
	if liveSystemName(t, reopened, f.platform) != "Core" {
		t.Fatal("retry did not land")
	}
}

func TestBranchEditRejectsUnknownDirectory(t *testing.T) {
	t.Parallel()
	f := newBranchMapFixture(t)
	for _, cwd := range []string{t.TempDir(), filepath.Join(f.repo, "missing"), " "} {
		res := postBranchJSON(t, f.server.handleArchitectureEdits, "/api/architecture/edits", map[string]any{
			"workspaceId": "ws", "cwd": cwd, "actor": auditAgent,
			"edits": []db.MeaningEdit{{Op: db.MeaningRename, SystemID: f.platform, Name: "Wrong"}},
		})
		if res.Code != http.StatusConflict || liveSystemName(t, f.server, f.platform) != "Platform" {
			t.Fatalf("accepted %q: %s", cwd, res.Body.String())
		}
	}
	editMap(t, f.server, f.repo, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Right"})
	if liveSystemName(t, f.server, f.platform) != "Right" {
		t.Fatal("valid checkout could not edit")
	}
}
