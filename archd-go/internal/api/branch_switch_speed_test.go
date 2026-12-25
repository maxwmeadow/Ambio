package api

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"ambio.local/archd/internal/db"
)

// Reading every checkout is slow with many worktrees. Showing another branch
// must not wait for a read that is under way.
func TestABranchSwitchDoesNotWaitForTheCheckoutsRead(t *testing.T) {
	f := newBranchMapFixture(t)
	d := mustDB(t, f.server)
	reading := f.server.buildLock("checkouts", "ws")
	defer reading()
	// Long enough for the poll to start and be held up.
	time.Sleep(f.server.checkoutPoll + 500*time.Millisecond)

	response := postBranchJSON(t, f.server.handleCheckoutFocus, "/api/checkouts/focus",
		map[string]any{"workspaceId": "ws", "rootId": f.agentRoot})
	if response.Code != http.StatusOK {
		t.Fatal(response.Body.String())
	}
	waitForWorktreeTest(t, "the agent's map while the checkouts are still being read", func() bool {
		state, err := db.GetBranchMapState(d, "ws")
		return err == nil && state != nil && state.LiveBranch == "agent"
	})
}

// The poll runs every two seconds, and each Git process costs tens of
// milliseconds. What it starts grows with the checkouts, never with the pairs
// of them, and history between commits is not asked twice.
func TestReadingCheckoutsAgainStartsFewGitProcesses(t *testing.T) {
	repo := newCheckoutRepo(t)
	const trees = 5
	for index := range trees {
		tree := filepath.Join(t.TempDir(), "tree")
		runWorktreeGit(t, repo, "worktree", "add", "-b", fmt.Sprintf("branch-%d", index), tree)
		writeCheckoutFile(t, tree, fmt.Sprintf("added%d.go", index), "package sample\n")
		runWorktreeGit(t, tree, "add", ".")
		runWorktreeGit(t, tree, "commit", "-m", "add a file")
	}
	server := openCheckoutServer(t, t.TempDir(), repo)
	d := mustDB(t, server)
	settleCheckout(server)
	if got := len(getCheckouts(t, server).Checkouts); got != trees+1 {
		t.Fatalf("checkouts = %d", got)
	}
	// Stop the project's own poll so only this read is counted.
	server.mu.RLock()
	monitor := server.worktreeMonitors["ws"]
	server.mu.RUnlock()
	monitor.cancel()
	<-monitor.done
	t.Cleanup(func() { server.closeDB("ws") })

	trace := t.TempDir() // Git writes one file here per process
	t.Setenv("GIT_TRACE2_EVENT", trace)
	server.invalidateCollisionCache("ws")
	snapshot, err := server.shareCheckouts(d, "ws", time.Now().UnixMilli(), true)
	if err != nil {
		t.Fatal(err)
	}
	for _, checkout := range snapshot.Checkouts {
		if !checkout.IsFocused && len(checkout.Overlay) != 1 {
			t.Fatalf("%s's change is missing: %#v", checkout.Branch, checkout)
		}
	}
	started, err := os.ReadDir(trace)
	if err != nil {
		t.Fatal(err)
	}
	// Status, uncommitted and untracked files for each checkout, and the
	// Floor's remotes.
	if limit := 3*(trees+1) + 2; len(started) == 0 || len(started) > limit {
		t.Fatalf("reading %d checkouts started %d Git processes, want 1 to %d", trees+1, len(started), limit)
	}
}
