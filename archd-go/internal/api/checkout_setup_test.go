package api

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInitGitAndManageRemotesEndToEnd(t *testing.T) {
	t.Parallel()
	folder := t.TempDir()
	writeCheckoutFile(t, folder, "main.go", "package main\n\nfunc main() {}\n")

	server := openCheckoutServer(t, t.TempDir(), folder)
	t.Cleanup(func() { server.closeDB("ws") })
	settleCheckout(server)

	before := getCheckouts(t, server)
	if before.VCS != "none" || len(before.Checkouts) != 1 || before.Checkouts[0].HeadState != headNone {
		t.Fatalf("before init = %+v", before)
	}

	// Linking a remote before Git is initialized is refused cleanly.
	noGit := postRun(t, server.handleManageRemotes, "/api/checkouts/remotes", map[string]any{
		"workspaceId": "ws", "action": "add", "name": "origin", "url": "https://example.com/repo.git",
	}, http.StatusConflict)
	if !strings.Contains(noGit["error"].(string), "Initialize Git") {
		t.Fatalf("add remote before init = %v", noGit)
	}

	// Initialize Git in the open plain folder.
	inited := postRun(t, server.handleInitGit, "/api/checkouts/init", map[string]any{
		"workspaceId": "ws", "branch": "main",
	}, http.StatusOK)
	if inited["branch"] != "main" || inited["headState"] != headUnborn {
		t.Fatalf("init result = %v", inited)
	}
	if _, err := os.Stat(filepath.Join(folder, ".git")); err != nil {
		t.Fatalf(".git not created: %v", err)
	}
	// CI runners have no global Git identity.
	runWorktreeGit(t, folder, "config", "user.name", "Ambio Test")
	runWorktreeGit(t, folder, "config", "user.email", "ambio-test@example.com")

	afterInit := getCheckouts(t, server)
	if afterInit.VCS != "git" || afterInit.Checkouts[0].HeadState != headUnborn || afterInit.Checkouts[0].Branch != "main" {
		t.Fatalf("after init snapshot = %+v", afterInit)
	}

	// Initializing again is refused.
	postRun(t, server.handleInitGit, "/api/checkouts/init", map[string]any{"workspaceId": "ws"}, http.StatusConflict)

	// Link a bare remote, commit the initial file, and publish to it.
	remote := filepath.Join(t.TempDir(), "remote.git")
	runWorktreeGit(t, filepath.Dir(remote), "init", "--bare", "-b", "main", remote)

	added := postRun(t, server.handleManageRemotes, "/api/checkouts/remotes", map[string]any{
		"workspaceId": "ws", "action": "add", "name": "origin", "url": "https://example.com/wrong.git",
	}, http.StatusOK)
	if len(added["remotes"].([]any)) != 1 {
		t.Fatalf("added remotes = %v", added)
	}

	updated := postRun(t, server.handleManageRemotes, "/api/checkouts/remotes", map[string]any{
		"workspaceId": "ws", "action": "set-url", "name": "origin", "url": remote,
	}, http.StatusOK)
	firstRemote := updated["remotes"].([]any)[0].(map[string]any)
	if firstRemote["url"] != remote {
		t.Fatalf("updated remote = %v, want %q", firstRemote, remote)
	}

	status := focusedStatus(t, server)
	if status.PublishRemote != "origin" || len(status.Remotes) != 1 || status.Remotes[0].URL != remote {
		t.Fatalf("status with remote = %+v", status)
	}

	postRun(t, server.handleCommit, "/api/checkouts/commit", map[string]any{"revision": reviewedRevision(t, server, ""),
		"workspaceId": "ws", "message": "Initial commit", "all": true,
	}, http.StatusOK)
	syncAction(t, server, "publish", http.StatusOK)

	if upstream := runWorktreeGit(t, folder, "rev-parse", "--abbrev-ref", "main@{upstream}"); upstream != "origin/main" {
		t.Fatalf("upstream after publish = %q", upstream)
	}

	// Add a second remote, verify explicit remote publish & removal.
	altRemote := filepath.Join(t.TempDir(), "alt.git")
	runWorktreeGit(t, filepath.Dir(altRemote), "init", "--bare", "-b", "main", altRemote)
	postRun(t, server.handleManageRemotes, "/api/checkouts/remotes", map[string]any{
		"workspaceId": "ws", "action": "add", "name": "mirror", "url": altRemote,
	}, http.StatusOK)
	postRun(t, server.handleManageRemotes, "/api/checkouts/remotes", map[string]any{
		"workspaceId": "ws", "action": "remove", "name": "mirror",
	}, http.StatusOK)

	afterRemove := focusedStatus(t, server)
	if len(afterRemove.Remotes) != 1 || afterRemove.Remotes[0].Name != "origin" {
		t.Fatalf("remotes after remove = %+v", afterRemove.Remotes)
	}
}
