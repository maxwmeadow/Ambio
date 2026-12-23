package gitworktree

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ReviewedWrite belongs to one request. Stage and commit use a private
// index until a second review succeeds while holding Git's index lock.
type ReviewedWrite struct {
	dir, revision string
	checkout      Checkout
	head          Head
	changes       []Change
	digests       map[string]string
}

var ErrReviewChanged = errors.New("The checkout changed. Review the updated files before trying again.")
var ErrCommitUncertain = errors.New("Git may already have committed. Check the branch history and staged files before retrying.")

// Network writes and branch switches can be queued behind other Git work.
// Refuse a different branch even when both point at the same commit.
func CheckWriteTarget(dir, branch string, expected *Head) error {
	checkout, err := Locate(dir)
	if err != nil {
		return err
	}
	if err = checkout.CheckOperation(); err != nil {
		return err
	}
	head, err := checkout.ReadHead()
	if err != nil {
		return err
	}
	if head.Branch != branch || expected != nil && head != *expected {
		return ErrReviewChanged
	}
	return nil
}

// A resolved merge can have a completely ordinary-looking list of staged
// files. Committing would finish the merge, an action this UI never offered.
func (c Checkout) CheckOperation() error {
	for _, marker := range []string{"MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "BISECT_START"} {
		if _, err := os.Lstat(filepath.Join(c.GitDir, marker)); err == nil {
			return fmt.Errorf("Git has an unfinished operation (%s). Finish or abort it in Git before continuing.", marker)
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

func PrepareWrite(dir, branch, revision string) (*ReviewedWrite, error) {
	if revision == "" {
		return nil, ErrReviewChanged
	}
	checkout, err := Locate(dir)
	if err != nil {
		return nil, err
	}
	if err := checkout.CheckOperation(); err != nil {
		return nil, err
	}
	head, err := checkout.ReadHead()
	if err != nil {
		return nil, err
	}
	if head.Branch != branch {
		return nil, ErrReviewChanged
	}
	review, err := ReviewedChanges(dir)
	if err != nil {
		return nil, err
	}
	if review.Branch != branch || review.Revision != revision {
		return nil, ErrReviewChanged
	}
	for _, change := range review.Files {
		if change.Conflicted {
			return nil, errors.New("Resolve the Git conflicts before changing the index or discarding files.")
		}
	}
	return &ReviewedWrite{dir, revision, checkout, head, review.Files, review.digests}, nil
}

func (w *ReviewedWrite) pick(paths []string) ([]Change, error) {
	if len(paths) == 0 {
		return nil, errors.New("no Git paths selected")
	}
	byName := map[string]Change{}
	for _, c := range w.changes {
		byName[c.Path] = c
	}
	picked := make([]Change, 0, len(paths))
	for _, path := range paths {
		change, ok := byName[path]
		if !ok || !SafePath(path) {
			return nil, ErrReviewChanged
		}
		picked = append(picked, change)
		delete(byName, path)
	}
	return picked, nil
}

func (w *ReviewedWrite) Stage(ctx context.Context, paths []string, stage bool) error {
	picked, err := w.pick(paths)
	if err != nil {
		return err
	}
	var selected []string
	for _, c := range picked {
		if stage && c.Unstaged == "" || !stage && c.Staged == "" {
			return ErrReviewChanged
		}
		selected = append(selected, c.Path)
		// A staged rename is one row, but unstaging it must restore both names.
		if !stage && c.Staged == "R" && c.From != "" {
			selected = append(selected, c.From)
		}
	}
	_, err = w.withIndex(ctx, selected, stage, "")
	return err
}

func (w *ReviewedWrite) Commit(ctx context.Context, message string, all bool) (string, int, error) {
	if strings.TrimSpace(message) == "" || w.head.Branch == "" || w.head.Branch == DetachedBranch {
		return "", 0, errors.New("A branch and commit message are required.")
	}
	if err := CheckCommitScope(w.dir); err != nil {
		return "", 0, err
	}
	var paths []string
	count := 0
	for _, c := range w.changes {
		if c.Staged != "" || all {
			count++
		}
		if all && c.Unstaged != "" {
			paths = append(paths, c.Path)
		}
	}
	if count == 0 {
		return "", 0, errors.New("Nothing is staged. Review the files before committing.")
	}
	commit, err := w.withIndex(ctx, paths, true, message)
	return commit, count, err
}

func readIndex(path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	return data, err
}

func (w *ReviewedWrite) withIndex(ctx context.Context, paths []string, stage bool, message string) (commit string, resultErr error) {
	index := filepath.Join(w.checkout.GitDir, "index")
	before, err := readIndex(index)
	if err != nil {
		return "", err
	}
	tmp, err := os.MkdirTemp(w.checkout.GitDir, "ambio-index-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	candidate := filepath.Join(tmp, "index")
	if before != nil {
		if err := os.WriteFile(candidate, before, 0600); err != nil {
			return "", err
		}
	}
	if len(paths) > 0 {
		args := []string{"add", "--all"}
		if !stage {
			args = []string{"restore", "--staged"}
			if w.head.Commit == "" {
				args = []string{"rm", "--cached", "-r", "--quiet"}
			}
		}
		if err := writePaths(ctx, w.dir, candidate, paths, args...); err != nil {
			return "", err
		}
	}
	prepared, err := os.ReadFile(candidate)
	if err != nil {
		return "", err
	}
	lock, err := w.lock(ctx, message == "")
	if err != nil {
		return "", err
	}
	defer lock.release()
	// Include entries outside a subfolder project and index flags not visible
	// in porcelain. Never publish a copy over a concurrent external stage.
	current, err := readIndex(index)
	if err != nil {
		return "", err
	}
	if !bytes.Equal(current, before) {
		return "", ErrReviewChanged
	}
	if stage && len(paths) > 0 {
		// A file may briefly change while git add reads it, then return
		// to its reviewed bytes. Compare the prepared index with the
		// worktree too, using Git's own filters and line endings.
		if err := w.checkStaged(ctx, candidate, paths); err != nil {
			return "", err
		}
	}
	if message != "" {
		if err := CheckCommitScope(w.dir); err != nil {
			return "", err
		}
	}
	action := "stage"
	if message != "" {
		action = "commit"
	} else if !stage {
		action = "unstage"
	}
	finish, err := w.recordWrite(tmp, action)
	if err != nil {
		return "", err
	}
	defer func() { finish(errors.Is(resultErr, ErrCommitUncertain)) }()
	if err := lock.write(prepared); err != nil {
		return "", err
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if message == "" {
		return "", lock.publish(index)
	}

	// Keep Git's signing, hooks and normal HEAD update. The real index stays
	// protected, and refusing a commit leaves the original staging intact.
	commitErr := w.commitIndex(ctx, candidate, message)
	head, readErr := w.checkout.ReadHead()
	if commitErr != nil && readErr == nil && head == w.head {
		return "", commitErr
	}
	if commitErr != nil || readErr != nil || head.Branch != w.head.Branch || head.Commit == "" || head.Commit == w.head.Commit {
		if errors.Is(commitErr, ErrReviewChanged) {
			return "", commitErr
		}
		return "", ErrCommitUncertain
	}
	// A hook may have updated the private index. Keep Git's final staging.
	after, err := os.ReadFile(candidate)
	if err == nil && !bytes.Equal(after, prepared) {
		err = lock.write(after)
	}
	if err == nil {
		err = lock.publish(index)
	}
	if err != nil {
		return "", fmt.Errorf("%w Git moved HEAD to %s but could not publish the index: %v", ErrCommitUncertain, head.Commit, err)
	}
	return head.Commit[:min(12, len(head.Commit))], nil
}

func (w *ReviewedWrite) checkStaged(ctx context.Context, index string, paths []string) error {
	cmd := CommandContext(ctx, w.dir, "status", "--porcelain=v2", "-z", "--no-renames", "--ignore-submodules=dirty", "--untracked-files=all", "--", ".")
	cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+index)
	status, err := cmd.Output()
	if err != nil {
		return err
	}
	selected := make(map[string]bool, len(paths))
	for _, name := range paths {
		selected[name] = true
	}
	for _, change := range parseChanges(status, w.checkout.Prefix) {
		if change.Unstaged != "" && selected[change.Path] {
			return ErrReviewChanged
		}
	}
	return nil
}

// Hold the conventional lock only around validation and publication. Never
// remove another command's lock, including one left by a crashed process.
type gitFileLock struct {
	file *os.File
	info os.FileInfo
}

func reserveGitLock(path string) (*gitFileLock, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0666)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	return &gitFileLock{f, info}, nil
}

type indexLock struct {
	*gitFileLock
	head *gitFileLock
}

func (l *indexLock) release() {
	l.gitFileLock.release()
	if l.head != nil {
		l.head.release()
	}
}

func (w *ReviewedWrite) lock(ctx context.Context, protectHead bool) (*indexLock, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	index, err := reserveGitLock(filepath.Join(w.checkout.GitDir, "index.lock"))
	if err != nil {
		return nil, err
	}
	l := &indexLock{gitFileLock: index}
	ok := false
	defer func() {
		if !ok {
			l.release()
		}
	}()
	// A same-tip switch may not need the index. Commits take Git's
	// reference locks themselves and guard the target in commitIndex.
	if protectHead {
		l.head, err = reserveGitLock(filepath.Join(w.checkout.GitDir, "HEAD.lock"))
		if err != nil {
			return nil, err
		}
	}
	if err := w.checkout.CheckOperation(); err != nil {
		return nil, err
	}
	current, err := ReviewedChanges(w.dir)
	if err != nil {
		return nil, err
	}
	head, err := w.checkout.ReadHead()
	if err != nil || head != w.head || current.Revision != w.revision {
		return nil, ErrReviewChanged
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	ok = true
	return l, nil
}

func (l *indexLock) write(data []byte) error {
	if err := l.file.Truncate(0); err != nil {
		return err
	}
	if _, err := l.file.WriteAt(data, 0); err != nil {
		return err
	}
	return l.file.Sync()
}

func (l *gitFileLock) owned() bool {
	info, err := os.Lstat(l.file.Name())
	return err == nil && os.SameFile(l.info, info)
}

func (l *gitFileLock) release() {
	l.file.Close()
	if l.owned() {
		os.Remove(l.file.Name())
	}
}

func (l *indexLock) publish(index string) error {
	if err := l.file.Close(); err != nil {
		return err
	}
	if !l.owned() {
		return errors.New("Git's index lock changed. Check the staged files.")
	}
	return os.Rename(l.file.Name(), index)
}
