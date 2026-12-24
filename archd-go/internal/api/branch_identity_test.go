package api

import (
	"net/http"
	"strings"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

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
	if branch == gitworktree.DetachedBranch {
		branch = detachedPrefix + s.focusedRootID(t) + ":" + runWorktreeGit(t, repo, "rev-parse", "HEAD")
	}
	if live := branchMapsView(t, s)["live"]; live != branch {
		t.Fatalf("wanted %s on the Floor, got %v", branch, live)
	}
}

func TestGitReadinessExternalChild(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
	repo := newCheckoutRepo(t)
	s := auditOpen(t, repo)
	auditSwitch(t, s, repo, "(detached)", "--detach", "feature")
	edit := editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "only", Name: "New revision"})
	branchMapsView(t, s)
	auditSwitch(t, s, repo, "(detached)", "--detach", "main")
	if name := liveSystemName(t, s, "only"); name != "" {
		t.Fatalf("older detached revision inherited %q from the newer revision", name)
	}
	if res := undoEdits(t, s, edit); res.Code == http.StatusOK || !strings.Contains(res.Body.String(), "no checkout") {
		t.Fatalf("undo targeted the wrong revision: %d %s", res.Code, res.Body.String())
	}
	auditSwitch(t, s, repo, "(detached)", "--detach", "feature")
	if liveSystemName(t, s, "only") != "New revision" {
		t.Fatal("returning to the same revision lost its edit")
	}
	if res := undoEdits(t, s, edit); res.Code != http.StatusOK || liveSystemName(t, s, "only") != "" {
		t.Fatalf("undo on the original revision failed: %d %s", res.Code, res.Body.String())
	}
}

func TestGitReadinessBranchNameReuse(t *testing.T) {
	t.Parallel()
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
	for _, raw := range branchMapsView(t, s)["branches"].([]any) {
		row := raw.(map[string]any)
		key := row["branch"].(string)
		if row["gone"] == true && strings.HasSuffix(key, ":spike") {
			if _, err := s.mergeBranchMap(mustDB(t, s), "ws", key, "spike"); err != nil || liveSystemName(t, s, "only") != "Old spike" {
				t.Fatalf("manual recovery failed: %v", err)
			}
			return
		}
	}
	t.Fatal("old map was not offered for recovery")
}

func TestBranchIdentitySameCommitAndExplicitStart(t *testing.T) {
	t.Parallel()
	repo := newCheckoutRepo(t)
	s := auditOpen(t, repo)
	auditSwitch(t, s, repo, "design", "-b", "design", "main")
	editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "design", Name: "Design"})
	branchMapsView(t, s)
	auditSwitch(t, s, repo, "implicit", "-b", "implicit")
	if liveSystemName(t, s, "design") != "Design" {
		t.Fatal("tied tips hid the branch actually checked out")
	}
	auditSwitch(t, s, repo, "explicit", "-b", "explicit", "main")
	if liveSystemName(t, s, "design") != "" {
		t.Fatal("previous checkout overrode an explicit starting branch")
	}
	auditSwitch(t, s, repo, "named", "-b", "named", "design")
	if liveSystemName(t, s, "design") != "Design" {
		t.Fatal("explicit parent was lost among identical commit IDs")
	}
}

func TestBranchIdentityRecreatedWhileClosed(t *testing.T) {
	t.Parallel()
	repo, data := newCheckoutRepo(t), t.TempDir()
	first := openCheckoutServer(t, data, repo)
	settleCheckout(first)
	auditSwitch(t, first, repo, "spike", "-b", "spike", "feature")
	edit := editMap(t, first, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "old", Name: "Old spike"})
	branchMapsView(t, first)
	first.closeDB("ws")
	runWorktreeGit(t, repo, "checkout", "main")
	runWorktreeGit(t, repo, "branch", "-D", "spike")
	runWorktreeGit(t, repo, "checkout", "-b", "spike", "main")
	s := openCheckoutServer(t, data, repo)
	t.Cleanup(func() { s.closeDB("ws") })
	settleCheckout(s)
	if liveSystemName(t, s, "old") != "" {
		t.Fatal("recreated branch inherited an edit while closed")
	}
	if res := undoEdits(t, s, edit); res.Code == http.StatusOK || !strings.Contains(res.Body.String(), "previous map") {
		t.Fatalf("an old undo targeted the new branch: %d %s", res.Code, res.Body.String())
	}
}

func TestBranchIdentityObservedDeletionWithoutReflogs(t *testing.T) {
	t.Parallel()
	repo := newCheckoutRepo(t)
	runWorktreeGit(t, repo, "config", "core.logAllRefUpdates", "false")
	s := auditOpen(t, repo)
	auditSwitch(t, s, repo, "scratch", "-b", "scratch")
	editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "old", Name: "Scratch"})
	branchMapsView(t, s)
	auditSwitch(t, s, repo, "main", "main")
	runWorktreeGit(t, repo, "branch", "-D", "scratch")
	branchMapsView(t, s)
	auditSwitch(t, s, repo, "scratch", "-b", "scratch")
	if liveSystemName(t, s, "old") != "" {
		t.Fatal("reused an observed deleted branch without reflogs")
	}
}
