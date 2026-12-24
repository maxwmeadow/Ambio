package gitworktree

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseChangesReadsEachKindOfChangeRelativeToTheFolder(t *testing.T) {
	output := strings.Join([]string{
		"1 M. N... 100644 100644 100644 aaaa bbbb app/staged.go",
		"1 .M N... 100644 100644 100644 aaaa bbbb app/edited.go",
		"1 MM N... 100644 100644 100644 aaaa bbbb app/both.go",
		"1 .D N... 100644 100644 000000 aaaa bbbb app/gone.go",
		"2 R. N... 100644 100644 100644 aaaa bbbb R100 app/new name.go", "app/old.go",
		"u UU N... 100644 100644 100644 100644 aaaa bbbb cccc app/conflict.go",
		"? app/fresh.go",
		"? other/outside.go",
		"",
	}, "\x00")
	changes := parseChanges([]byte(output), "app/")
	want := []Change{
		{Path: "staged.go", Staged: "M"},
		{Path: "edited.go", Unstaged: "M"},
		{Path: "both.go", Staged: "M", Unstaged: "M"},
		{Path: "gone.go", Unstaged: "D"},
		{Path: "new name.go", From: "old.go", Staged: "R"},
		{Path: "conflict.go", Unstaged: "U", Conflicted: true},
		{Path: "fresh.go", Unstaged: "U", Untracked: true},
	}
	if len(changes) != len(want) {
		t.Fatalf("changes = %#v", changes)
	}
	for index := range want {
		if changes[index] != want[index] {
			t.Errorf("change %d = %#v, want %#v", index, changes[index], want[index])
		}
	}
}

func TestSafePathRefusesOptionsAndPathsOutsideTheFolder(t *testing.T) {
	for _, name := range []string{"src/app.ts", "a b.txt", "x*y.go", ".env"} {
		if !SafePath(name) {
			t.Errorf("SafePath(%q) = false", name)
		}
	}
	for _, name := range []string{"", "-rf", "../up.txt", "a/../../up", "/etc/passwd", "C:/x", ":(top)x", "a\\b"} {
		if SafePath(name) {
			t.Errorf("SafePath(%q) = true", name)
		}
	}
}

func TestLongPathSelectionStaysLiteralAndExcludesOtherFiles(t *testing.T) {
	dir := t.TempDir()
	runGit(t, dir, "init", "-b", "main")
	var paths []string
	for i := 0; i < 350; i++ {
		path := fmt.Sprintf("group %03d/[file] %s.go", i, strings.Repeat("a", 84))
		writeGitFile(t, dir, path, "package sample\n")
		paths = append(paths, path)
	}
	writeGitFile(t, dir, "unseen.go", "package sample\n")
	if err := prepareReview(t, dir).Stage(context.Background(), paths, true); err != nil {
		t.Fatal(err)
	}
	changes, err := ReadChanges(dir)
	if err != nil || len(changes) != len(paths)+1 {
		t.Fatalf("changes: %d %v", len(changes), err)
	}
	for _, change := range changes {
		if (change.Staged != "") != (change.Path != "unseen.go") {
			t.Fatalf("wrong selection: %+v", change)
		}
	}
	if err := prepareReview(t, dir).Stage(context.Background(), paths, false); err != nil {
		t.Fatal(err)
	}
	if index, err := gitOutput(dir, "ls-files"); err != nil || len(index) > 0 {
		t.Fatalf("index: %v %v", len(index), err)
	}
}

func TestCommitScopeRefusesStagedFilesOutsideTheProject(t *testing.T) {
	dir := t.TempDir()
	runGit(t, dir, "init", "-b", "main")
	writeGitFile(t, dir, "app/main.go", "package app\n")
	writeGitFile(t, dir, "app-other/main.go", "package other\n")
	project := filepath.Join(dir, "app")
	runGit(t, dir, "add", "app")
	if err := CheckCommitScope(project); err != nil {
		t.Fatal(err)
	}
	runGit(t, dir, "add", "app-other")
	if err := CheckCommitScope(project); err == nil {
		t.Fatal("allowed staged changes in sibling folder")
	}
	if err := CheckCommitScope(dir); err != nil {
		t.Fatal(err)
	}
}

func TestReadIgnoredListsIgnoredFilesAndWholeFolders(t *testing.T) {
	dir := t.TempDir()
	runGit(t, dir, "init", "-b", "main")
	writeGitFile(t, dir, ".gitignore", "build/\n*.log\n")
	writeGitFile(t, dir, "app/main.go", "package app\n")
	writeGitFile(t, dir, "app/debug.log", "noise\n")
	writeGitFile(t, dir, "build/out/bundle.js", "x\n")
	ignored, err := ReadIgnored(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(ignored, " "); got != "app/debug.log build/" {
		t.Fatalf("ignored = %q", got)
	}
}
