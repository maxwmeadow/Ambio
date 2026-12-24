//go:build gitreadiness

package api

import (
	"net/http"
	"testing"

	"ambio.local/archd/internal/db"
)

// Acceptance checks for automatic map sync. Run separately until the gaps
// in docs/testing/GIT_MAP_READINESS.md are closed. Only use temporary repos.
func TestGitReadinessSwitchWhileClosed(t *testing.T) {
	t.Parallel()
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

func TestGitReadinessPulledRename(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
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
