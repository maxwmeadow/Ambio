package gitworktree

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Exercise the filesystem the runner actually provided. macOS and Windows
// can both use case-sensitive volumes.
func TestGitPlatformPaths(t *testing.T) {
	dir, _, _ := gitChangeFixture(t)
	const name = "shared/模型 [1].go"
	writeGitFile(t, dir, ".gitattributes", "*.go text eol=crlf\n")
	writeGitFile(t, dir, name, "package model\r\n")
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "base with CRLF")
	writeGitFile(t, dir, name, "package edited\r\n")
	ctx := context.Background()
	if err := prepareReview(t, dir).Discard(ctx, []string{name}); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(data) != "package model\r\n" {
		t.Fatalf("restored %q: %v", data, err)
	}
	const lower, upper = "shared/base.go", "shared/Base.go"
	writeGitFile(t, dir, lower, "package changed\r\n")
	_, err := os.Stat(filepath.Join(dir, upper))
	switch {
	case os.IsNotExist(err):
		t.Log("case-sensitive checkout")
		writeGitFile(t, dir, upper, "package second\r\n")
	case err == nil:
		t.Log("case-insensitive checkout")
		if err := prepareReview(t, dir).Stage(ctx, []string{upper}, true); !errors.Is(err, ErrReviewChanged) {
			t.Fatalf("unexpected alias accepted: %v", err)
		}
	default:
		t.Fatal(err)
	}
	if err := prepareReview(t, dir).Stage(ctx, []string{lower}, true); err != nil {
		t.Fatal(err)
	}
	if got := runGit(t, dir, "diff", "--cached", "--name-only", "-z"); got != lower+"\x00" {
		t.Fatalf("staged wrong paths: %q", got)
	}
	if got := runGit(t, dir, "show", ":"+lower); got != "package changed\n" {
		t.Fatalf("index bytes: %q", got)
	}
}

func TestGitPlatformLinksAndModes(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX symlinks and executable bits")
	}
	dir, _, _ := gitChangeFixture(t)
	target := filepath.Join(t.TempDir(), "outside")
	if err := os.WriteFile(target, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := prepareReview(t, dir).Discard(ctx, []string{"link"}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(link); !os.IsNotExist(err) {
		t.Fatalf("link remains: %v", err)
	}
	if data, err := os.ReadFile(target); err != nil || string(data) != "untouched" {
		t.Fatalf("followed the link: %q %v", data, err)
	}
	runGit(t, dir, "config", "core.filemode", "true")
	const path = "shared/base.go"
	if err := os.Chmod(filepath.Join(dir, path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := prepareReview(t, dir).Stage(ctx, []string{path}, true); err != nil {
		t.Fatal(err)
	}
	if got := runGit(t, dir, "ls-files", "--stage", path); !strings.HasPrefix(got, "100755 ") {
		t.Fatalf("executable mode: %s", got)
	}
}
