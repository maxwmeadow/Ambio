package gitworktree

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// CheckCommitScope refuses a repository-wide commit if Source Control only
// shows a subfolder and another part of the repository has staged changes.
func CheckCommitScope(dir string) error {
	prefix, err := gitOutput(dir, "rev-parse", "--show-prefix")
	if err != nil {
		return err
	}
	folder := strings.TrimSuffix(string(prefix), "\n")
	if folder == "" {
		return nil
	}
	paths, err := gitOutput(dir, "diff", "--cached", "--name-only", "-z", "--no-relative", "--no-renames")
	if err != nil {
		return err
	}
	for _, path := range strings.Split(string(paths), "\x00") {
		if path != "" && !strings.HasPrefix(path, folder) {
			return fmt.Errorf("Git has staged files outside this project folder. Review them at the repository root before committing.")
		}
	}
	return nil
}

// ReviewedChanges binds Source Control's displayed changes to the worktree,
// branch, HEAD and staged objects. Porcelain v2 has no object ID for unstaged
// or untracked content, so include the bytes too. Never follow symlinks.
func ReviewedChanges(dir string) ([]Change, string, error) {
	prefix, err := gitOutput(dir, "rev-parse", "--show-prefix")
	if err != nil {
		return nil, "", err
	}
	status, err := gitOutput(dir, "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--", ".")
	if err != nil {
		return nil, "", err
	}
	changes := parseChanges(status, strings.TrimSuffix(string(prefix), "\n"))
	h := sha256.New()
	fmt.Fprintf(h, "%q\x00", dir)
	h.Write(status)
	for _, change := range changes {
		if change.Unstaged == "" || change.Unstaged == "D" {
			continue
		}
		if !filepath.IsLocal(change.Path) {
			return nil, "", fmt.Errorf("invalid checkout path %q", change.Path)
		}
		path := filepath.Join(dir, filepath.FromSlash(change.Path))
		info, err := os.Lstat(path)
		if err != nil {
			return nil, "", err
		}
		fmt.Fprintf(h, "\x00%q:%d:%d:", change.Path, info.Mode(), info.Size())
		switch {
		case info.Mode().IsRegular():
			file, err := os.Open(path)
			if err != nil {
				return nil, "", err
			}
			_, err = io.Copy(h, file)
			file.Close()
			if err != nil {
				return nil, "", err
			}
		case info.Mode()&os.ModeSymlink != 0:
			dest, err := os.Readlink(path)
			if err != nil {
				return nil, "", err
			}
			fmt.Fprintf(h, "%q", dest)
		case info.IsDir():
			// A submodule change stages its pinned commit.
			if checkout, err := Locate(path); err == nil && checkout.Prefix == "" {
				head, err := checkout.ReadHead()
				if err != nil {
					return nil, "", err
				}
				fmt.Fprintf(h, "%q", head.Commit)
			}
		}
	}
	return changes, fmt.Sprintf("%x", h.Sum(nil)), nil
}
