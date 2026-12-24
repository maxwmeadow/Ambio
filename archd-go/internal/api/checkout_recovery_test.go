//go:build gitreadiness

package api

import (
	"bytes"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"ambio.local/archd/internal/db"
)

// This child runs the real daemon handlers and SQLite database in its own
// process. The parent kills only its own child, at a hook/filter barrier.
func TestGitRecoveryChild(t *testing.T) {
	dir := os.Getenv("AMBIO_TEST_RECOVERY_DIR")
	if dir == "" {
		t.Skip("subprocess only")
	}
	s := openCheckoutServer(t, os.Getenv("AMBIO_TEST_RECOVERY_HOME"), dir)
	defer s.closeDB("ws")
	settleCheckout(s)
	request := map[string]any{"workspaceId": "ws", "revision": reviewedRevision(t, s, "")}
	if os.Getenv("AMBIO_TEST_RECOVERY_ACTION") == "discard" {
		request["paths"] = []string{"api.go"}
		postBranchJSON(t, s.handleDiscardChanges, "/api/checkouts/discard", request)
	} else {
		request["all"] = true
		request["message"] = "exactly once"
		postBranchJSON(t, s.handleCommit, "/api/checkouts/commit", request)
	}
	t.Fatal("child escaped the barrier")
}

func TestGitRecoveryAfterProcessExit(t *testing.T) {
	t.Parallel()
	for _, action := range []string{"discard", "commit"} {
		t.Run(action, func(t *testing.T) {
			dir := newCheckoutRepo(t)
			original := runWorktreeGit(t, dir, "rev-parse", "HEAD")
			s := auditOpen(t, dir)
			editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "service", Name: "Service", FileIDs: []string{nestedFile(t, s, "api.go")}})
			s.closeDB("ws")
			const draft = "package sample\nfunc Pending() {}\n"
			writeCheckoutFile(t, dir, "api.go", draft)
			git := filepath.Join(dir, ".git")
			script := `#!/bin/sh
: > .git/at-barrier
i=0
while test "$i" -lt 300; do
  i=$((i+1))
  if test -f .git/resume; then break; fi
  sleep 0.1
done
: > .git/released
exit 1
`
			if action == "commit" {
				runWorktreeGit(t, dir, "config", "core.hooksPath", ".git/hooks")
				if err := os.WriteFile(filepath.Join(git, "hooks", "post-commit"), []byte(script), 0755); err != nil {
					t.Fatal(err)
				}
			} else {
				writeGitFileForRecovery(t, git, "smudge", script)
				writeGitFileForRecovery(t, git, "info/attributes", "api.go filter=pause\n")
				runWorktreeGit(t, dir, "config", "filter.pause.smudge", "sh .git/smudge")
				runWorktreeGit(t, dir, "config", "filter.pause.clean", "cat")
				runWorktreeGit(t, dir, "config", "filter.pause.required", "true")
			}
			child := exec.Command(os.Args[0], "-test.run=^TestGitRecoveryChild$")
			child.Env = append(os.Environ(), "AMBIO_TEST_RECOVERY_DIR="+dir, "AMBIO_TEST_RECOVERY_HOME="+s.dataDir, "AMBIO_TEST_RECOVERY_ACTION="+action)
			var output bytes.Buffer
			child.Stdout = &output
			child.Stderr = &output
			if err := child.Start(); err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() { done <- child.Wait() }()
			defer func() {
				if !releasedFixture(git, "resume") {
					os.WriteFile(filepath.Join(git, "resume"), nil, 0600)
				}
				child.Process.Kill()
			}()
			waitForWorktreeTest(t, "Git reached "+action+" barrier", func() bool {
				select {
				case err := <-done:
					t.Fatalf("unexpected exit %v: %s", err, output.String())
				default:
				}
				return releasedFixture(git, "at-barrier")
			})
			if err := child.Process.Kill(); err != nil {
				t.Fatal(err)
			}
			if err := <-done; err == nil {
				t.Fatal("expected abrupt exit")
			}
			writeGitFileForRecovery(t, git, "resume", "")
			waitForWorktreeTest(t, "release orphan Git command", func() bool { return releasedFixture(git, "released") })

			reopened := openCheckoutServer(t, s.dataDir, dir)
			t.Cleanup(func() { reopened.closeDB("ws") })
			snapshot := getCheckouts(t, reopened)
			report := snapshot.Recovery
			if report == nil || report.Action != action || report.Before != original || len(report.Locks) == 0 {
				t.Fatalf("missing recovery: %+v", report)
			}
			request := map[string]any{"workspaceId": "ws", "revision": report.Revision}
			postRun(t, reopened.handleReviewInterruptedWrite, "/api/checkouts/recovery", request, http.StatusConflict)
			if !releasedFixture(git, "index.lock") {
				t.Fatal("cleared another process's lock")
			}
			if action == "discard" {
				saved := filepath.Join(report.Originals, "api.go")
				data, err := os.ReadFile(saved)
				if err != nil || string(data) != draft || report.Current != original {
					t.Fatalf("missing original: %v %q", err, data)
				}
				if err := os.Link(saved, filepath.Join(dir, "api.go")); err != nil {
					t.Fatal(err)
				}
			} else if report.Current == original || runWorktreeGit(t, dir, "rev-parse", "HEAD^") != original {
				t.Fatal("unexpected commit count")
			}
			// Simulate a person resolving only this dead fixture's own locks.
			for _, name := range []string{"HEAD.lock", "index.lock"} {
				if err := os.Remove(filepath.Join(git, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
					t.Fatal(err)
				}
			}
			assertPortableMapPaused(t, reopened, dir)
			postRun(t, reopened.handleReviewInterruptedWrite, "/api/checkouts/recovery", map[string]any{"workspaceId": "ws", "revision": "stale"}, http.StatusConflict)
			postRun(t, reopened.handleReviewInterruptedWrite, "/api/checkouts/recovery", request, http.StatusOK)
			settleCheckout(reopened)
			if getCheckouts(t, reopened).Recovery != nil || liveSystemName(t, reopened, "service") != "Service" {
				t.Fatal("map did not recover")
			}
			if got := runWorktreeGit(t, dir, "rev-parse", "HEAD"); got != report.Current {
				t.Fatal("review changed history")
			}
			if action == "discard" && !releasedFixture(report.Originals, "api.go") {
				t.Fatal("review deleted backup")
			}
		})
	}
}

func releasedFixture(dir, name string) bool {
	_, err := os.Stat(filepath.Join(dir, name))
	return err == nil
}

func writeGitFileForRecovery(t *testing.T, dir, name, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
}
