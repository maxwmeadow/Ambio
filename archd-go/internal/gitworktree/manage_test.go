package gitworktree

import (
	"context"
	"strings"
	"testing"
)

func TestRemoteOnlyBranchesListsWhatHasNoLocalBranchAndSwitchesToIt(t *testing.T) {
	remote := t.TempDir()
	headGit(t, remote, "init", "--bare", "-b", "main")
	repo := t.TempDir()
	headGit(t, repo, "init", "-b", "main")
	headGit(t, repo, "config", "user.email", "ambio-test@example.com")
	headGit(t, repo, "config", "user.name", "Ambio Test")
	headGit(t, repo, "commit", "--allow-empty", "-m", "first")
	headGit(t, repo, "remote", "add", "origin", remote)
	headGit(t, repo, "push", "-u", "origin", "main")
	headGit(t, repo, "switch", "-c", "fix/retry")
	headGit(t, repo, "commit", "--allow-empty", "-m", "Fix the retry loop")
	headGit(t, repo, "push", "origin", "fix/retry")
	headGit(t, repo, "switch", "main")
	headGit(t, repo, "branch", "-D", "fix/retry")
	headGit(t, repo, "remote", "set-head", "origin", "main")

	locals, err := LocalBranches(repo)
	if err != nil {
		t.Fatal(err)
	}
	if len(locals) != 1 || locals[0].Name != "main" {
		t.Fatalf("locals = %#v, want only main", locals)
	}
	remoteOnly, err := RemoteOnlyBranches(repo, locals)
	if err != nil {
		t.Fatal(err)
	}
	if len(remoteOnly) != 1 || remoteOnly[0].Name != "fix/retry" || remoteOnly[0].Remote != "origin/fix/retry" || remoteOnly[0].Subject != "Fix the retry loop" {
		t.Fatalf("remote only = %#v, want fix/retry from origin alone", remoteOnly)
	}

	if err := SwitchToRemote(repo, "origin/fix/retry"); err != nil {
		t.Fatal(err)
	}
	if branch := strings.TrimSpace(headGit(t, repo, "branch", "--show-current")); branch != "fix/retry" {
		t.Fatalf("on %q, want fix/retry", branch)
	}
	locals, err = LocalBranches(repo)
	if err != nil {
		t.Fatal(err)
	}
	remoteOnly, err = RemoteOnlyBranches(repo, locals)
	if err != nil {
		t.Fatal(err)
	}
	if len(remoteOnly) != 0 {
		t.Fatalf("remote only after checkout = %#v, want none", remoteOnly)
	}
	if err := SwitchToRemote(repo, "origin/missing"); err == nil {
		t.Fatal("switching to a missing remote branch succeeded")
	}
}

func TestFetchDropsABranchDeletedOnTheRemote(t *testing.T) {
	remote := t.TempDir()
	headGit(t, remote, "init", "--bare", "-b", "main")
	repo := t.TempDir()
	headGit(t, repo, "init", "-b", "main")
	headGit(t, repo, "config", "user.email", "ambio-test@example.com")
	headGit(t, repo, "config", "user.name", "Ambio Test")
	headGit(t, repo, "commit", "--allow-empty", "-m", "first")
	headGit(t, repo, "remote", "add", "origin", remote)
	headGit(t, repo, "push", "-u", "origin", "main", "main:spike")
	headGit(t, remote, "branch", "-D", "spike")

	if err := Fetch(context.Background(), repo); err != nil {
		t.Fatal(err)
	}
	locals, err := LocalBranches(repo)
	if err != nil {
		t.Fatal(err)
	}
	remoteOnly, err := RemoteOnlyBranches(repo, locals)
	if err != nil {
		t.Fatal(err)
	}
	if len(remoteOnly) != 0 {
		t.Fatalf("remote only after the remote deleted spike = %#v, want none", remoteOnly)
	}
}

func TestBranchOnRemoteMatchesTheLongestRemoteName(t *testing.T) {
	remotes := []string{"origin", "origin/mirror"}
	if got := branchOnRemote("origin/mirror/fix", remotes); got != "fix" {
		t.Fatalf("got %q, want fix", got)
	}
	if got := branchOnRemote("origin/fix/retry", remotes); got != "fix/retry" {
		t.Fatalf("got %q, want fix/retry", got)
	}
	if got := branchOnRemote("upstream/main", remotes); got != "" {
		t.Fatalf("got %q, want nothing", got)
	}
}

func TestInitAndRemoteLifecycle(t *testing.T) {
	dir := t.TempDir()
	ctx := context.Background()
	if err := Init(ctx, dir, "main"); err != nil {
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
	if head.Branch != "main" || head.Commit != "" {
		t.Fatalf("head after init = %#v, want unborn main", head)
	}

	remotes, err := ListRemotes(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(remotes) != 0 {
		t.Fatalf("initial remotes = %#v, want none", remotes)
	}

	if err := AddRemote(ctx, dir, "origin", "https://example.com/one.git"); err != nil {
		t.Fatal(err)
	}
	if err := SetRemoteURL(ctx, dir, "origin", "https://example.com/two.git"); err != nil {
		t.Fatal(err)
	}
	if err := AddRemote(ctx, dir, "upstream", "https://example.com/upstream.git"); err != nil {
		t.Fatal(err)
	}
	remotes, err = ListRemotes(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(remotes) != 2 || remotes[0].Name != "origin" || remotes[0].URL != "https://example.com/two.git" || remotes[1].Name != "upstream" {
		t.Fatalf("remotes after add/set-url = %#v", remotes)
	}

	if err := RemoveRemote(ctx, dir, "upstream"); err != nil {
		t.Fatal(err)
	}
	remotes, err = ListRemotes(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(remotes) != 1 || remotes[0].Name != "origin" {
		t.Fatalf("remotes after remove = %#v", remotes)
	}

	if err := AddRemote(ctx, dir, "-bad", "https://example.com/x.git"); err == nil {
		t.Fatal("accepted remote name starting with -")
	}
	if err := AddRemote(ctx, dir, "bad", "--upload-pack=evil"); err == nil {
		t.Fatal("accepted remote URL starting with -")
	}
}
