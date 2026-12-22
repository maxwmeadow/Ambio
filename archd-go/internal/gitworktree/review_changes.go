package gitworktree

import (
	"bytes"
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

type FileReview struct {
	Branch   string
	Files    []Change
	Revision string
	digests  map[string]string
}

// ReviewedChanges binds Source Control's displayed changes to the worktree,
// branch, HEAD and staged objects. Porcelain v2 has no object ID for unstaged
// or untracked content, so include the bytes too. Never follow symlinks.
func ReviewedChanges(dir string) (FileReview, error) {
	checkout, err := Locate(dir)
	if err != nil {
		return FileReview{}, err
	}
	id, err := LocalCheckoutID(dir)
	if err != nil {
		return FileReview{}, err
	}
	status, err := gitOutput(dir, "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--", ".")
	if err != nil {
		return FileReview{}, err
	}
	// Keep the label and revision from the same Git snapshot even if the
	// worktree monitor has not observed a terminal switch yet.
	var branch string
	for headers := status; bytes.HasPrefix(headers, []byte("# ")); {
		field, rest, _ := bytes.Cut(headers, []byte{0})
		if name, ok := strings.CutPrefix(string(field), "# branch.head "); ok {
			branch = name
			break
		}
		headers = rest
	}
	if branch == "" {
		return FileReview{}, ErrReviewChanged
	}
	changes := parseChanges(status, checkout.Prefix)
	h := sha256.New()
	fmt.Fprintf(h, "%q\x00%q\x00", dir, id)
	h.Write(status)
	files := map[string]string{}
	for _, change := range changes {
		if change.Unstaged == "" {
			continue
		}
		if !filepath.IsLocal(change.Path) {
			return FileReview{}, fmt.Errorf("invalid checkout path %q", change.Path)
		}
		digest := "missing"
		if change.Unstaged != "D" {
			digest, err = fileDigest(filepath.Join(dir, filepath.FromSlash(change.Path)))
			if err != nil {
				return FileReview{}, err
			}
		}
		files[change.Path] = digest
		fmt.Fprintf(h, "\x00%q:%s", change.Path, digest)
	}
	return FileReview{branch, changes, fmt.Sprintf("%x", h.Sum(nil)), files}, nil
}

// Compare the file itself, including a symlink's target, even after a
// discard has moved it to a private location for the final comparison.
func fileDigest(path string) (string, error) {
	h := sha256.New()
	info, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	fmt.Fprintf(h, "%d:%d:", info.Mode(), info.Size())
	switch {
	case info.Mode().IsRegular():
		file, err := os.Open(path)
		if err != nil {
			return "", err
		}
		_, err = io.Copy(h, file)
		file.Close()
		if err != nil {
			return "", err
		}
	case info.Mode()&os.ModeSymlink != 0:
		dest, err := os.Readlink(path)
		if err != nil {
			return "", err
		}
		fmt.Fprintf(h, "%q", dest)
	case info.IsDir():
		// A submodule change stages its pinned commit.
		if checkout, err := Locate(path); err == nil && checkout.Prefix == "" {
			head, err := checkout.ReadHead()
			if err != nil {
				return "", err
			}
			fmt.Fprintf(h, "%q", head.Commit)
		}
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}
