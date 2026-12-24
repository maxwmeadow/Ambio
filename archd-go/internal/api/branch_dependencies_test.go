package api

import (
	"strings"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

func pollMapMerges(t *testing.T, s *Server) {
	t.Helper()
	s.branchMaps.mu.Lock()
	delete(s.branchMaps.lastDetect, "ws")
	s.branchMaps.mu.Unlock()
	s.detectBranchMerges(mustDB(t, s), "ws")
}

func TestGitReadinessUncommittedFiles(t *testing.T) {
	t.Parallel()
	f := newBranchMapFixture(t)
	const original = "package sample\nfunc Unfinished() {}\n"
	writeCheckoutFile(t, f.agent, "local.go", original)
	files := branchQuery(t, f.server, f.agent, "SELECT id FROM files WHERE rel_path='local.go'")
	if len(files) != 1 {
		t.Fatalf("agent could not see its own untracked file: %v", files)
	}
	editMap(t, f.server, f.agent, auditAgent,
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "unfinished", Name: "Unfinished", FileIDs: []string{files[0]["id"].(string)}},
		db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Ready"})
	runWorktreeGit(t, f.repo, "merge", "--ff-only", "agent")
	if got := runWorktreeGit(t, f.repo, "ls-files", "--", "local.go"); got != "" {
		t.Fatalf("fixture unexpectedly committed %s", got)
	}
	pollMapMerges(t, f.server)
	// The monitor may already own this poll. Wait for its independent
	// rename while checking that no poll brings over the untracked system.
	waitForWorktreeTest(t, "independent rename on main", func() bool {
		if liveSystemName(t, f.server, "unfinished") != "" {
			t.Fatal("untracked system reached main during the merge")
		}
		return liveSystemName(t, f.server, f.platform) == "Ready"
	})
	settleCheckout(f.server)
	assertWaiting := func(s *Server) {
		t.Helper()
		d := mustDB(t, s)
		state, err := db.GetBranchMapState(d, "ws")
		if err != nil || state == nil || state.Pending["local.go"] != "" || liveSystemName(t, s, "unfinished") != "" {
			t.Fatalf("unfinished work reached main: %+v %v", state, err)
		}
		maps, err := db.GetBranchMaps(d, "ws")
		if err != nil || maps["agent"].MergedInto != "" || maps["agent"].Layer["f/local.go"].Requires["local.go"] == "" {
			t.Fatalf("lost the decision or its dependency: %+v %v", maps["agent"], err)
		}
		if liveSystemName(t, s, f.platform) != "Ready" {
			t.Fatal("independent rename did not reach main")
		}
	}
	assertWaiting(f.server)
	// Reopening the project and reusing the same path for unrelated code
	// must not promote the original decision.
	f.server.closeDB("ws")
	s := openCheckoutServer(t, f.server.dataDir, f.repo)
	t.Cleanup(func() { s.closeDB("ws") })
	settleCheckout(s)
	mergeFile := func(contents, message string) {
		t.Helper()
		writeCheckoutFile(t, f.agent, "local.go", contents)
		runWorktreeGit(t, f.agent, "add", "local.go")
		runWorktreeGit(t, f.agent, "commit", "-qm", message)
		runWorktreeGit(t, f.repo, "merge", "--ff-only", "agent")
		settleCheckout(s)
		pollMapMerges(t, s)
	}
	mergeFile("package sample\nfunc Different() {}\n", "reuse the path")
	assertWaiting(s)
	mergeFile(original, "commit the mapped file")
	if view := branchMapsView(t, s); len(view["conflicts"].([]any)) != 0 || liveSystemName(t, s, "unfinished") == "" {
		maps, _ := db.GetBranchMaps(mustDB(t, s), "ws")
		t.Fatalf("retry did not apply the exact committed version: %v, agent %v, main %v", view, maps["agent"].Layer, maps["main"].Layer)
	}
	waitForWorktreeTest(t, "committed file assigned on main", func() bool {
		rows := branchQuery(t, s, "", "SELECT system_id FROM files WHERE rel_path='local.go'")
		return liveSystemName(t, s, "unfinished") == "Unfinished" && len(rows) == 1 && rows[0]["system_id"] == "unfinished"
	})
	pollMapMerges(t, s)
	maps, err := db.GetBranchMaps(mustDB(t, s), "ws")
	if err != nil || maps["agent"].MergedInto != "main" {
		t.Fatalf("merge did not finish: %+v %v", maps["agent"], err)
	}
	var renames int
	for _, event := range eventsIn(t, s) {
		if event.Branch == "main" && event.Kind == db.EventSystemRenamed && event.SubjectID == f.platform {
			renames++
		}
	}
	if renames != 1 {
		t.Fatalf("applied the independent rename %d times", renames)
	}
}

func TestBranchDependenciesTrackedMember(t *testing.T) {
	t.Parallel()
	f := newBranchMapFixture(t)
	writeCheckoutFile(t, f.agent, "api.go", "package sample\nfunc Pending() {}\n")
	runWorktreeGit(t, f.agent, "add", "api.go")
	editMap(t, f.server, f.agent, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: f.platform, Name: "Pending"})
	runWorktreeGit(t, f.repo, "merge", "--ff-only", "agent")
	pollMapMerges(t, f.server)
	if liveSystemName(t, f.server, f.platform) != "Platform" {
		t.Fatal("a rename based on a staged member leaked to main")
	}
	// A discard leaves identical clean tips. Only the evidence saved with
	// the rename can still tell this apart from a committed decision.
	runWorktreeGit(t, f.agent, "restore", "--staged", "--worktree", "--", "api.go")
	pollMapMerges(t, f.server)
	if liveSystemName(t, f.server, f.platform) != "Platform" {
		t.Fatal("discarding staged code released its rename")
	}
	for _, raw := range branchMapsView(t, f.server)["branches"].([]any) {
		row := raw.(map[string]any)
		if message, _ := row["mergeError"].(string); row["branch"] == "agent" && strings.Contains(message, "api.go") {
			return
		}
	}
	t.Fatal("no waiting notice for the staged member")
}

func TestBranchDependenciesCaptureBeforeReturning(t *testing.T) {
	t.Parallel()
	repo := newCheckoutRepo(t)
	s := auditOpen(t, repo)
	auditSwitch(t, s, repo, "feature", "feature")
	writeCheckoutFile(t, repo, "api.go", "package sample\nfunc ChangedLocally() {}\n")
	files := branchQuery(t, s, "", "SELECT id FROM files WHERE rel_path='api.go'")
	if len(files) != 1 {
		t.Fatalf("missing tracked file: %v", files)
	}
	editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "local", Name: "Local",
		FileIDs: []string{files[0]["id"].(string)}})
	// Do not poll or fetch the map. The edit response itself is the boundary.
	maps, err := db.GetBranchMaps(mustDB(t, s), "ws")
	if err != nil {
		t.Fatal(err)
	}
	blob := runWorktreeGit(t, repo, "hash-object", "--", "api.go")
	if got := maps["feature"].Layer["f/api.go"].Requires["api.go"]; got != blob {
		t.Fatalf("live file dependency = %q, want %q", got, blob)
	}
}

func TestBranchDependenciesReceivingFile(t *testing.T) {
	t.Parallel()
	repo := newCheckoutRepo(t)
	runWorktreeGit(t, repo, "merge", "--ff-only", "feature")
	checkout, err := gitworktree.Locate(repo)
	if err != nil {
		t.Fatal(err)
	}
	// Even a legacy assignment with no saved ID must respect the parent's
	// local work and any new commit it makes at the same path.
	main := db.BranchMap{Branch: "main"}
	feature := db.BranchMap{Branch: "feature", Parent: "main", Layer: db.MapLayer{"f/api.go": {To: "api"}}}
	roots := []db.Root{{Path: repo, Branch: "main"}}
	e := mapMergeEvidence{checkout: checkout, source: runWorktreeGit(t, repo, "rev-parse", "feature")}
	check := func(wantHeld bool) {
		t.Helper()
		e.target = runWorktreeGit(t, repo, "rev-parse", "main")
		ready, held, paths, err := e.split(roots, feature, main)
		if err != nil || len(ready)+len(held) != 1 || (len(held) == 1) != wantHeld ||
			(wantHeld && strings.Join(paths, ",") != "api.go") {
			t.Fatalf("want held=%v, got ready=%v held=%v paths=%v err=%v", wantHeld, ready, held, paths, err)
		}
	}
	check(false)
	writeCheckoutFile(t, repo, "api.go", "package sample\nfunc Different() {}\n")
	check(true)
	runWorktreeGit(t, repo, "commit", "-am", "change the receiving file")
	check(true)
	runWorktreeGit(t, repo, "restore", "--source=feature", "--", "api.go")
	runWorktreeGit(t, repo, "commit", "-am", "restore the matching version")
	check(false)
}

func TestBranchDependenciesVerifyTips(t *testing.T) {
	t.Parallel()
	repo := newCheckoutRepo(t)
	checkout, err := gitworktree.Locate(repo)
	if err != nil {
		t.Fatal(err)
	}
	main := db.BranchMap{Branch: "main"}
	feature := db.BranchMap{Branch: "feature", Parent: "main"}
	e := mapMergeEvidence{checkout: checkout, source: runWorktreeGit(t, repo, "rev-parse", "feature"), target: runWorktreeGit(t, repo, "rev-parse", "main")}
	if err := e.verify(feature, main); err != nil {
		t.Fatal(err)
	}
	runWorktreeGit(t, repo, "merge", "--ff-only", "feature")
	if err := e.verify(feature, main); err == nil {
		t.Fatal("accepted an obsolete target tip")
	}
}
