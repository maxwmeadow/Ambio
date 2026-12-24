package api

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSwitchRefusesDifferentReviewedHead(t *testing.T) {
	t.Parallel()
	dir := newCheckoutRepo(t)
	s := auditOpen(t, dir)
	commit := runWorktreeGit(t, dir, "rev-parse", "HEAD")
	for _, expected := range []map[string]string{{"branch": "other", "commit": commit}, {"branch": "main", "commit": "old"}} {
		postRun(t, s.handleSwitchBranch, "/api/checkouts/switch", map[string]any{"workspaceId": "ws", "branch": "feature", "expected": expected}, http.StatusConflict)
		if got := runWorktreeGit(t, dir, "branch", "--show-current"); got != "main" {
			t.Fatal(got)
		}
	}
}

func TestSubmoduleWritesStayWithTheParent(t *testing.T) {
	t.Parallel()
	dir, child := newCheckoutRepo(t), newCheckoutRepo(t)
	runWorktreeGit(t, dir, "-c", "protocol.file.allow=always", "submodule", "add", filepath.ToSlash(child), "lib")
	runWorktreeGit(t, dir, "commit", "-m", "pin")
	s := auditOpen(t, dir)
	path := filepath.Join(dir, "lib")
	writeCheckoutFile(t, path, "draft.txt", "keep me")
	revision := reviewedRevision(t, s, "lib")
	refusal := postRun(t, s.handleStageChanges, "/api/checkouts/stage", map[string]any{
		"workspaceId": "ws", "repository": "lib", "revision": revision, "paths": []string{"draft.txt"}, "stage": true,
	}, http.StatusConflict)
	if !strings.Contains(refusal["error"].(string), "submodule") {
		t.Fatal(refusal)
	}
	postRun(t, s.handleDiscardChanges, "/api/checkouts/discard", map[string]any{
		"workspaceId": "ws", "revision": reviewedRevision(t, s, ""), "paths": []string{"lib"},
	}, http.StatusConflict)
	if data, _ := os.ReadFile(filepath.Join(path, "draft.txt")); string(data) != "keep me" {
		t.Fatal("lost submodule work")
	}
}

func TestCommitAllRefusalAfterHeadMoved(t *testing.T) {
	t.Parallel()
	dir := newCheckoutRepo(t)
	s := auditOpen(t, dir)
	writeCheckoutFile(t, dir, "draft.go", "package sample\n")
	hooks := t.TempDir()
	// Simulate losing the private index after Git has committed. Move
	// only the request's private file, never the checkout's own index.
	script := `#!/bin/sh
case "$GIT_INDEX_FILE" in
  *ambio-index-*) mv "$GIT_INDEX_FILE" "$GIT_INDEX_FILE.held" ;;
esac
`
	if err := os.WriteFile(filepath.Join(hooks, "post-commit"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	runWorktreeGit(t, dir, "config", "core.hooksPath", filepath.ToSlash(hooks))
	before := runWorktreeGit(t, dir, "rev-parse", "HEAD")
	result := postRun(t, s.handleCommit, "/api/checkouts/commit", map[string]any{
		"workspaceId": "ws", "message": "once", "all": true, "revision": reviewedRevision(t, s, ""),
	}, http.StatusConflict)
	if !strings.HasPrefix(result["error"].(string), "Commit paused. Git may already have committed.") {
		t.Fatal(result)
	}
	if runWorktreeGit(t, dir, "rev-parse", "HEAD^") != before || runWorktreeGit(t, dir, "log", "-1", "--format=%s") != "once" {
		t.Fatal("expected exactly one new commit")
	}
}

func TestCommitAllRefusalPreservesIndex(t *testing.T) {
	t.Parallel()
	dir := newCheckoutRepo(t)
	s := auditOpen(t, dir)
	writeCheckoutFile(t, dir, "api.go", "package sample\n// already staged\n")
	runWorktreeGit(t, dir, "add", "api.go")
	writeCheckoutFile(t, dir, "api.go", "package sample\n// edited after staging\n")
	writeCheckoutFile(t, dir, "draft.go", "package sample\n")
	before := runWorktreeGit(t, dir, "write-tree")
	hooks := filepath.Join(t.TempDir(), "hooks")
	if err := os.Mkdir(hooks, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(hooks, "pre-commit"), []byte("#!/bin/sh\necho 'test refusal' >&2\nexit 1\n"), 0755); err != nil {
		t.Fatal(err)
	}
	runWorktreeGit(t, dir, "config", "core.hooksPath", hooks)
	postRun(t, s.handleCommit, "/api/checkouts/commit", map[string]any{"workspaceId": "ws", "message": "refused", "all": true, "revision": reviewedRevision(t, s, "")}, http.StatusConflict)
	if got := runWorktreeGit(t, dir, "write-tree"); got != before {
		t.Fatal("failed commit changed the real index")
	}
}

func TestDiscardRefusesStagedOnlyAndInterruptedMerge(t *testing.T) {
	t.Parallel()
	dir := newCheckoutRepo(t)
	s := auditOpen(t, dir)
	writeCheckoutFile(t, dir, "api.go", "package sample\n// staged only\n")
	runWorktreeGit(t, dir, "add", "api.go")
	postRun(t, s.handleDiscardChanges, "/api/checkouts/discard", map[string]any{"workspaceId": "ws", "paths": []string{"api.go"}, "revision": reviewedRevision(t, s, "")}, http.StatusConflict)
	original := runWorktreeGit(t, dir, "rev-parse", "HEAD")
	writeCheckoutFile(t, dir, ".git/MERGE_HEAD", runWorktreeGit(t, dir, "rev-parse", "feature")+"\n")
	postRun(t, s.handleCommit, "/api/checkouts/commit", map[string]any{"workspaceId": "ws", "message": "ordinary commit", "revision": reviewedRevision(t, s, "")}, http.StatusConflict)
	if got := runWorktreeGit(t, dir, "rev-parse", "HEAD"); got != original {
		t.Fatal("completed a pending merge")
	}
}
