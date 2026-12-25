package gitworktree

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func memoGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	command := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"}, args...)...)
	out, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v %s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func TestOnlyFullCommitsAndRealAnswersAreRemembered(t *testing.T) {
	commit := strings.Repeat("a", 40)
	asked := 0
	ask := func(err error) func() (int, error) {
		return func() (int, error) { asked++; return asked, err }
	}
	if _, err := remembered("memo-test", "p", []string{commit}, ask(errors.New("busy"))); err == nil {
		t.Fatal("the failure was lost")
	}
	for range 2 {
		if got, _ := remembered("memo-test", "p", []string{commit}, ask(nil)); got != 2 {
			t.Fatalf("answer = %d, want the first real one", got)
		}
	}
	remembered("memo-test", "p", []string{"main"}, ask(nil)) //nolint:errcheck
	remembered("memo-test", "p", []string{"main"}, ask(nil)) //nolint:errcheck
	if asked != 4 {
		t.Fatalf("asked %d times: a branch name must be asked every time", asked)
	}
}

func TestLocateNoticesAFolderBecomingAnotherCheckout(t *testing.T) {
	base := t.TempDir()
	if resolved, err := filepath.EvalSymlinks(base); err == nil {
		base = resolved
	}
	repo, tree := filepath.Join(base, "repo"), filepath.Join(base, "tree")
	if err := os.Mkdir(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	memoGit(t, repo, "init", "-b", "main")
	memoGit(t, repo, "commit", "--allow-empty", "-m", "one")
	memoGit(t, repo, "worktree", "add", "-b", "side", tree)
	linked, err := Locate(tree)
	if err != nil || linked.GitDir == linked.CommonDir {
		t.Fatalf("linked worktree: %+v %v", linked, err)
	}
	memoGit(t, repo, "worktree", "remove", tree)
	if _, err := Locate(tree); err == nil {
		t.Fatal("a removed worktree was still located")
	}
	if err := os.Mkdir(tree, 0o755); err != nil {
		t.Fatal(err)
	}
	memoGit(t, tree, "init", "-b", "main")
	own, err := Locate(tree)
	if err != nil || own.CommonDir == linked.CommonDir {
		t.Fatalf("the folder's own repository: %+v %v", own, err)
	}
}
