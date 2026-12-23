package gitworktree

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func prepareReview(t *testing.T, dir string) *ReviewedWrite {
	t.Helper()
	review, err := ReviewedChanges(dir)
	if err != nil {
		t.Fatal(err)
	}
	checkout, err := Locate(dir)
	if err != nil {
		t.Fatal(err)
	}
	head, err := checkout.ReadHead()
	if err != nil {
		t.Fatal(err)
	}
	write, err := PrepareWrite(dir, head.Branch, review.Revision)
	if err != nil {
		t.Fatal(err)
	}
	return write
}

func TestWriteAfterReview(t *testing.T) {
	ctx := context.Background()
	const name = "shared/base.go"
	for _, action := range []string{"stage", "unstage", "discard", "commit", "commit-all", "switch", "cancel", "locked"} {
		t.Run(action, func(t *testing.T) {
			dir, _, base := gitChangeFixture(t)
			writeGitFile(t, dir, name, "package reviewed\n")
			if action == "unstage" || action == "commit" {
				runGit(t, dir, "add", name)
			}
			write := prepareReview(t, dir)
			paths := []string{name}
			var err error
			switch action {
			case "stage", "discard", "commit-all":
				writeGitFile(t, dir, name, "package external\n")
				if action == "stage" {
					err = write.Stage(ctx, paths, true)
				}
				if action == "discard" {
					err = write.Discard(ctx, paths)
				}
				if action == "commit-all" {
					_, _, err = write.Commit(ctx, "stale", true)
				}
				data, _ := os.ReadFile(filepath.Join(dir, name))
				if string(data) != "package external\n" {
					t.Fatalf("overwrote external edit: %q", data)
				}
			case "unstage", "commit":
				writeGitFile(t, dir, "extra.go", "package other\n")
				runGit(t, dir, "add", "extra.go")
				if action == "unstage" {
					err = write.Stage(ctx, paths, false)
				} else {
					_, _, err = write.Commit(ctx, "stale", false)
				}
				if got := runGit(t, dir, "diff", "--cached", "--name-only"); !strings.Contains(got, name) || !strings.Contains(got, "extra.go") {
					t.Fatalf("changed staging: %s", got)
				}
			case "switch":
				runGit(t, dir, "switch", "-c", "same-tip")
				_, _, err = write.Commit(ctx, "stale", true)
			case "cancel":
				cancelled, cancel := context.WithCancel(ctx)
				cancel()
				_, _, err = write.Commit(cancelled, "cancelled", true)
			case "locked":
				lock := filepath.Join(write.checkout.GitDir, "index.lock")
				writeGitFile(t, dir, ".git/index.lock", "external Git lock")
				err = write.Stage(ctx, paths, true)
				if data, _ := os.ReadFile(lock); string(data) != "external Git lock" {
					t.Fatal("touched another Git command's lock")
				}
			}
			if err == nil {
				t.Fatal("accepted stale request")
			}
			if action != "cancel" && action != "locked" && !errors.Is(err, ErrReviewChanged) {
				t.Fatal(err)
			}
			if got := runGit(t, dir, "rev-parse", "HEAD"); got != base {
				t.Fatalf("unexpected commit: %s", got)
			}
			if action != "unstage" && action != "commit" && runGit(t, dir, "diff", "--cached", "--name-only") != "" {
				t.Fatal("unexpected staging")
			}
		})
	}
}

func TestWriteAfterReviewForeignHeadLock(t *testing.T) {
	dir, _, _ := gitChangeFixture(t)
	writeGitFile(t, dir, "shared/base.go", "package reviewed\n")
	write := prepareReview(t, dir)
	writeGitFile(t, dir, ".git/HEAD.lock", "another command")
	if err := write.Discard(context.Background(), []string{"shared/base.go"}); err == nil {
		t.Fatal("discard bypassed HEAD.lock")
	}
	if data, _ := os.ReadFile(filepath.Join(dir, ".git", "HEAD.lock")); string(data) != "another command" {
		t.Fatal("changed a foreign lock")
	}
	if _, err := os.Stat(filepath.Join(dir, ".git", "index.lock")); !os.IsNotExist(err) {
		t.Fatal("left index locked")
	}
}

func TestWriteAfterReviewDuringCommit(t *testing.T) {
	dir, _, _ := gitChangeFixture(t)
	const name = "shared/base.go"
	writeGitFile(t, dir, name, "package reviewed\n")
	hooks := t.TempDir()
	runGit(t, dir, "config", "core.hooksPath", filepath.ToSlash(hooks))
	// Simulate ordinary external Git commands against the real index while
	// the hook runs. An editor can still save a newer file at this point.
	script := `#!/bin/sh
unset GIT_INDEX_FILE
printf 'outside\n' > external.txt
if git add external.txt 2>/dev/null; then echo 'external stage succeeded' >&2; exit 1; fi
printf 'later\n' > shared/base.go
`
	if err := os.WriteFile(filepath.Join(hooks, "pre-commit"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	if _, _, err := prepareReview(t, dir).Commit(context.Background(), "reviewed", true); err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSpace(runGit(t, dir, "show", "HEAD:"+name)); got != "package reviewed" {
		t.Fatalf("wrong commit content: %q", got)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, name)); strings.TrimSpace(string(data)) != "later" {
		t.Fatalf("lost later edit: %q", data)
	}
	if got := runGit(t, dir, "status", "--porcelain"); !strings.Contains(got, "?? external.txt") || runGit(t, dir, "diff", "--cached", "--name-only") != "" {
		t.Fatalf("unexpected staging: %s", got)
	}
}

func TestWriteAfterReviewSwitchDuringCommit(t *testing.T) {
	dir, _, base := gitChangeFixture(t)
	writeGitFile(t, dir, "shared/base.go", "package reviewed\n")
	hooks := t.TempDir()
	runGit(t, dir, "config", "core.hooksPath", filepath.ToSlash(hooks))
	// A switch at the same tip can bypass the index lock. If a different
	// Git release blocks it, the hook itself refuses the commit.
	script := "#!/bin/sh\nunset GIT_INDEX_FILE\ngit switch -c other || exit 1\n"
	if err := os.WriteFile(filepath.Join(hooks, "pre-commit"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	_, _, err := prepareReview(t, dir).Commit(context.Background(), "reviewed", true)
	if err == nil {
		t.Fatal("committed across a branch switch")
	}
	if got := runGit(t, dir, "rev-parse", "HEAD"); got != base || runGit(t, dir, "rev-parse", "main") != base {
		t.Fatalf("moved history: %s", got)
	}
	if got := strings.TrimSpace(runGit(t, dir, "branch", "--show-current")); got == "other" && !errors.Is(err, ErrReviewChanged) {
		t.Fatalf("switch was not detected: %v", err)
	}
}

func TestWriteAfterReviewExistingTransactionHook(t *testing.T) {
	dir, _, base := gitChangeFixture(t)
	writeGitFile(t, dir, "shared/base.go", "package reviewed\n")
	hooks := filepath.Join(dir, ".git", "custom hooks")
	if err := os.Mkdir(hooks, 0700); err != nil {
		t.Fatal(err)
	}
	runGit(t, dir, "config", "core.hooksPath", ".git/custom hooks")
	script := `#!/bin/sh
if test "$1" = prepared; then
  cat > .git/checked-refs
  exit 1
fi
`
	if err := os.WriteFile(filepath.Join(hooks, "reference-transaction"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	if _, _, err := prepareReview(t, dir).Commit(context.Background(), "reviewed", true); err == nil {
		t.Fatal("ignored repository's hook")
	}
	input, _ := os.ReadFile(filepath.Join(dir, ".git", "checked-refs"))
	if !strings.Contains(string(input), "refs/heads/main") || runGit(t, dir, "rev-parse", "HEAD") != base {
		t.Fatalf("original transaction input: %q", input)
	}
}

func TestWriteAfterReviewGitTransitions(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	runGit(t, dir, "init", "-b", "main")
	runGit(t, dir, "config", "user.name", "Ambio Test")
	runGit(t, dir, "config", "user.email", "ambio@example.test")
	writeGitFile(t, dir, "one.txt", "one\n")
	for _, stage := range []bool{true, false} {
		if err := prepareReview(t, dir).Stage(ctx, []string{"one.txt"}, stage); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := prepareReview(t, dir).Commit(ctx, "initial", true); err != nil {
		t.Fatal(err)
	}
	runGit(t, dir, "mv", "one.txt", "two.txt")
	if err := prepareReview(t, dir).Stage(ctx, []string{"two.txt"}, false); err != nil {
		t.Fatal(err)
	}
	if got := runGit(t, dir, "diff", "--cached", "--name-only"); got != "" {
		t.Fatalf("left half a rename staged: %s", got)
	}
	runGit(t, dir, "add", "-A")
	beforeStash := prepareReview(t, dir)
	runGit(t, dir, "stash", "push", "-u")
	if _, _, err := beforeStash.Commit(ctx, "stale", false); !errors.Is(err, ErrReviewChanged) {
		t.Fatalf("stash: %v", err)
	}
	runGit(t, dir, "stash", "pop")
	runGit(t, dir, "add", "-A")
	beforeReset := prepareReview(t, dir)
	runGit(t, dir, "reset", "--mixed", "HEAD")
	if _, _, err := beforeReset.Commit(ctx, "stale", false); !errors.Is(err, ErrReviewChanged) {
		t.Fatalf("reset: %v", err)
	}
	runGit(t, dir, "switch", "--detach")
	if _, _, err := prepareReview(t, dir).Commit(ctx, "detached", true); err == nil {
		t.Fatal("committed on detached HEAD")
	}
}

func TestWriteAfterReviewRebaseAndAbort(t *testing.T) {
	dir, feature, _ := gitChangeFixture(t)
	for _, repo := range []string{dir, feature} {
		writeGitFile(t, repo, "shared/base.go", "package "+filepath.Base(repo)+"\n")
		runGit(t, repo, "commit", "-am", "diverge")
	}
	if err := exec.Command("git", "-C", feature, "rebase", "main").Run(); err == nil {
		t.Fatal("expected a rebase conflict")
	}
	writeGitFile(t, feature, "shared/base.go", "package resolved\n")
	runGit(t, feature, "add", "shared/base.go")
	review, err := ReviewedChanges(feature)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := PrepareWrite(feature, review.Branch, review.Revision); err == nil || !strings.Contains(err.Error(), "unfinished operation") {
		t.Fatalf("resolved but unfinished rebase: %v", err)
	}
	runGit(t, feature, "rebase", "--abort")
	prepareReview(t, feature)
}

func TestDiscardAndCommitConcurrentSave(t *testing.T) {
	dir, _, _ := gitChangeFixture(t)
	// Run a second writer after Ambio has moved the original, while
	// checkout-index prepares the filtered bytes. Neither copy can be lost.
	writeGitFile(t, dir, ".git/info/attributes", "shared/base.go filter=concurrent\n")
	runGit(t, dir, "config", "filter.concurrent.smudge", "printf 'later\\n' > shared/base.go; cat")
	writeGitFile(t, dir, "shared/base.go", "package reviewed\n")
	write := prepareReview(t, dir)
	err := write.Discard(context.Background(), []string{"shared/base.go"})
	after, _ := os.ReadFile(filepath.Join(dir, "shared/base.go"))
	if err == nil || strings.TrimSpace(string(after)) != "later" {
		t.Fatalf("competing save: %q, %v", after, err)
	}
	saved, _ := filepath.Glob(filepath.Join(write.checkout.GitDir, "ambio-discard-*", "original", "shared", "base.go"))
	if len(saved) != 1 || !strings.Contains(err.Error(), filepath.Dir(filepath.Dir(saved[0]))) {
		t.Fatalf("missing recovery path: %v %v", saved, err)
	}
	if data, _ := os.ReadFile(saved[0]); string(data) != "package reviewed\n" {
		t.Fatalf("lost original: %q", data)
	}
}

func TestDiscardAndCommitThroughLinkedSubfolder(t *testing.T) {
	_, branch, _ := gitChangeFixture(t)
	dir := filepath.Join(branch, "shared")
	ctx := context.Background()
	writeGitFile(t, dir, "base.go", "package staged\n")
	runGit(t, dir, "add", "base.go")
	writeGitFile(t, dir, "base.go", "package unstaged\n")
	writeGitFile(t, dir, "draft.go", "package draft\n")
	if err := prepareReview(t, dir).Discard(ctx, []string{"base.go", "draft.go"}); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "base.go")); strings.TrimSpace(string(data)) != "package staged" {
		t.Fatalf("lost staged work: %q", data)
	}
	if err := os.Remove(filepath.Join(dir, "base.go")); err != nil {
		t.Fatal(err)
	}
	if err := prepareReview(t, dir).Discard(ctx, []string{"base.go"}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := prepareReview(t, dir).Commit(ctx, "staged", false); err != nil {
		t.Fatal(err)
	}
	if got := runGit(t, dir, "status", "--porcelain"); got != "" {
		t.Fatalf("unexpected changes: %s", got)
	}
}
