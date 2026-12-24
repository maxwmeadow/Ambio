//go:build gitreadiness

package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

func TestGitFailurePushScope(t *testing.T) {
	t.Parallel()
	remote, repo, _ := newSyncedCheckout(t)
	other := t.TempDir()
	runWorktreeGit(t, other, "init", "--bare", "-b", "main")
	runWorktreeGit(t, repo, "remote", "add", "second", other)
	runWorktreeGit(t, repo, "config", "remote.origin.push", "refs/heads/feature:refs/heads/extra")
	runWorktreeGit(t, repo, "config", "branch.main.pushRemote", "second")
	runWorktreeGit(t, repo, "config", "push.followTags", "true")
	commitFile(t, repo, "local.go", "package sample\n", "local")
	runWorktreeGit(t, repo, "tag", "-a", "private", "-m", "private")
	head := runWorktreeGit(t, repo, "rev-parse", "main")
	server := auditOpen(t, repo)
	postRun(t, server.handleCheckoutSync, "/api/checkouts/sync", map[string]string{"workspaceId": "ws", "action": "push", "expectedUpstream": "second/main"}, http.StatusConflict)
	syncAction(t, server, "push", http.StatusConflict)
	runWorktreeGit(t, repo, "config", "--unset", "branch.main.pushRemote")
	review := focusedStatus(t, server).RemoteRevision
	if review == "" {
		t.Fatal("missing remote review")
	}
	runWorktreeGit(t, repo, "remote", "set-url", "origin", other)
	postRun(t, server.handleCheckoutSync, "/api/checkouts/sync", map[string]string{"workspaceId": "ws", "action": "push", "remoteRevision": review}, http.StatusConflict)
	runWorktreeGit(t, repo, "remote", "set-url", "origin", remote)
	runWorktreeGit(t, repo, "remote", "set-url", "--add", "--push", "origin", remote)
	runWorktreeGit(t, repo, "remote", "set-url", "--add", "--push", "origin", other)
	syncAction(t, server, "push", http.StatusConflict)
	if runWorktreeGit(t, remote, "rev-parse", "main") == head {
		t.Fatal("ambiguous destination got the push")
	}
	runWorktreeGit(t, repo, "config", "--unset-all", "remote.origin.pushurl")
	syncAction(t, server, "push", http.StatusOK)
	if got := runWorktreeGit(t, remote, "for-each-ref", "--format=%(objectname) %(refname)"); got != head+" refs/heads/main" {
		t.Fatalf("unexpected remote refs: %s", got)
	}
	if got := runWorktreeGit(t, other, "for-each-ref"); got != "" {
		t.Fatalf("pushed elsewhere: %s", got)
	}
}

// Serve real Git smart HTTP on loopback. Drop the reply AFTER the server
// has processed the pack, or change the local checkout before sending it.
func gitTransfer(t *testing.T, remote, service string, beforeReply func() error) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		args := []string{service, "--stateless-rpc"}
		advertise := r.URL.Path == "/info/refs"
		if advertise {
			args = append(args, "--advertise-refs")
		} else if r.URL.Path != "/git-"+service || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		cmd := exec.Command("git", append(args, remote)...)
		cmd.Stdin = r.Body
		out, err := cmd.Output()
		if err != nil {
			t.Errorf("git %s: %v", service, err)
			http.Error(w, "failure", 500)
			return
		}
		if advertise {
			w.Header().Set("Content-Type", "application/x-git-"+service+"-advertisement")
			header := "# service=git-" + service + "\n"
			fmt.Fprintf(w, "%04x%s0000", len(header)+4, header)
		} else if beforeReply == nil {
			panic(http.ErrAbortHandler)
		} else {
			if err := beforeReply(); err != nil {
				t.Errorf("during transfer: %v", err)
			}
			w.Header().Set("Content-Type", "application/x-git-"+service+"-result")
		}
		w.Write(out)
	}))
	t.Cleanup(server.Close)
	return server.URL
}

func TestGitFailureRemote(t *testing.T) {
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("NO_PROXY", "127.0.0.1")
	remote, repo, peer := newSyncedCheckout(t)
	server := auditOpen(t, repo)
	point := func(url string) { runWorktreeGit(t, repo, "remote", "set-url", "origin", url) }
	denied := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("WWW-Authenticate", "Basic realm=\"fixture\"")
		http.Error(w, "sign in", http.StatusUnauthorized)
	}))
	defer denied.Close()
	point(denied.URL)
	refusal := syncAction(t, server, "fetch", http.StatusConflict)
	if !strings.Contains(fmt.Sprint(refusal["error"]), "sign in") {
		t.Fatal(refusal)
	}
	commitFile(t, repo, "local.go", "package sample\n", "local")
	head := runWorktreeGit(t, repo, "rev-parse", "HEAD")
	point(gitTransfer(t, remote, "receive-pack", nil))
	refused := syncAction(t, server, "push", http.StatusConflict)
	if !strings.Contains(fmt.Sprint(refused["error"]), "before retrying") || !focusedStatus(t, server).RemoteUnverified || runWorktreeGit(t, remote, "rev-parse", "HEAD") != head {
		t.Fatalf("expected accepted push with lost response: %v", refused)
	}
	point(remote)
	syncAction(t, server, "fetch", http.StatusOK)
	if status := focusedStatus(t, server); status.RemoteUnverified || status.Ahead != 0 {
		t.Fatalf("fresh check: %+v", status)
	}
	runWorktreeGit(t, peer, "pull", "--ff-only")
	commitFile(t, peer, "incoming.go", "package sample\n", "incoming")
	runWorktreeGit(t, peer, "push")
	point(gitTransfer(t, remote, "upload-pack", nil))
	syncAction(t, server, "pull", http.StatusConflict)
	if !focusedStatus(t, server).RemoteUnverified || runWorktreeGit(t, repo, "rev-parse", "HEAD") != head {
		t.Fatal("lost pull updated local branch")
	}
	feature := runWorktreeGit(t, repo, "rev-parse", "feature")
	point(gitTransfer(t, remote, "upload-pack", func() error {
		return exec.Command("git", "-C", repo, "switch", "feature").Run()
	}))
	refusal = syncAction(t, server, "pull", http.StatusConflict)
	if runWorktreeGit(t, repo, "rev-parse", "HEAD") != feature || runWorktreeGit(t, repo, "rev-parse", "main") != head || !strings.Contains(fmt.Sprint(refusal["error"]), gitworktree.ErrReviewChanged.Error()) {
		t.Fatalf("branch changed during pull: %v", refusal)
	}
	runWorktreeGit(t, repo, "switch", "main")
	point(remote)
	syncAction(t, server, "pull", http.StatusOK)
	if runWorktreeGit(t, repo, "rev-parse", "HEAD") != runWorktreeGit(t, peer, "rev-parse", "HEAD") {
		t.Fatal("retry missed incoming commit")
	}
	settleCheckout(server)
}

func TestGitFailureShallow(t *testing.T) {
	t.Parallel()
	repo := newCheckoutRepo(t)
	shallow := filepath.Join(t.TempDir(), "shallow")
	runWorktreeGit(t, repo, "clone", "--no-local", "--depth=1", "--branch", "feature", repo, shallow)
	base := runWorktreeGit(t, repo, "rev-parse", "main")
	tip := runWorktreeGit(t, shallow, "rev-parse", "HEAD")
	if _, err := gitworktree.MergeBase(shallow, base, tip); err == nil || gitworktree.IsAncestor(shallow, base, tip) {
		t.Fatal("missing history supplied branch ancestry")
	}
	s := auditOpen(t, shallow)
	editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "shallow", Name: "Shallow"})
	branchMapsView(t, s)
	runWorktreeGit(t, shallow, "fetch", "--unshallow")
	if got, err := gitworktree.MergeBase(shallow, base, tip); err != nil || got != base || !gitworktree.IsAncestor(shallow, base, tip) {
		t.Fatalf("missing base after unshallow: %s %v", got, err)
	}
	if liveSystemName(t, s, "shallow") != "Shallow" {
		t.Fatal("lost local map when history arrived")
	}
}

func TestGitFailureSwitchBurst(t *testing.T) {
	t.Parallel()
	repo := newCheckoutRepo(t)
	for i := 0; i < 1000; i++ {
		writeCheckoutFile(t, repo, fmt.Sprintf("sample%04d.go", i), fmt.Sprintf("package sample\nfunc F%d() {}\n", i))
	}
	runWorktreeGit(t, repo, "add", ".")
	runWorktreeGit(t, repo, "commit", "-m", "large tree")
	runWorktreeGit(t, repo, "switch", "-c", "burst")
	commitFile(t, repo, "burst.go", "package sample\nfunc Burst() {}\n", "extra")
	runWorktreeGit(t, repo, "switch", "main")
	s := openIndexedProjectWithin(t, t.TempDir(), "ws", repo, repo, 2*time.Minute)
	t.Cleanup(func() { s.closeDB("ws") })
	settleCheckout(s)
	auditSwitch(t, s, repo, "burst", "burst")
	editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "burst", Name: "Burst", FileIDs: []string{nestedFile(t, s, "burst.go")}})
	branchMapsView(t, s)
	for i := 0; i < 15; i++ {
		runWorktreeGit(t, repo, "switch", []string{"main", "burst"}[i%2])
	}
	settleCheckout(s)
	if live := branchMapsView(t, s)["live"]; live != "main" || liveSystemName(t, s, "burst") != "" {
		t.Fatalf("stale branch after rapid switches: %v", live)
	}
	auditSwitch(t, s, repo, "burst", "burst")
	if liveSystemName(t, s, "burst") != "Burst" {
		t.Fatal("lost branch map after rapid switches")
	}
}
