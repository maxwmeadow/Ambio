package gitworktree

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWorkingBlobsAtPackageRoot(t *testing.T) {
	repo := t.TempDir()
	headGit(t, repo, "init", "-b", "main")
	headGit(t, repo, "config", "core.autocrlf", "true")
	folder := filepath.Join(repo, "pkg")
	if err := os.Mkdir(folder, 0755); err != nil {
		t.Fatal(err)
	}
	paths := []string{"two words.go", "-option.go", "café.go"}
	for _, path := range paths {
		if err := os.WriteFile(filepath.Join(folder, path), []byte("package sample\r\n// "+path+"\r\n"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := WorkingBlobs(folder, append(paths, "missing.go"))
	if err != nil || len(got) != len(paths) {
		t.Fatalf("working files: %v %v", got, err)
	}
	if staged := headGit(t, repo, "ls-files"); staged != "" {
		t.Fatalf("reading changed the index: %s", staged)
	}
	headGit(t, repo, "add", "pkg")
	for _, path := range paths {
		if want := headGit(t, repo, "rev-parse", ":pkg/"+path); got[path] != want {
			t.Fatalf("working ID for %q = %s, want %s", path, got[path], want)
		}
	}
}
