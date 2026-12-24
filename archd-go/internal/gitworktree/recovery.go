package gitworktree

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// Publish a small receipt inside this worktree before touching user data.
// Other processes treat an in-flight write conservatively. A surviving
// receipt after a restart requires review, never an automatic replay.
const receiptName = "ambio-pending-write.json"

var activeReceipts sync.Map

type writeReceipt struct {
	Action  string
	Before  Head
	Private string
}

type InterruptedWrite struct {
	Action    string   `json:"action"`
	Branch    string   `json:"branch"`
	Before    string   `json:"before"`
	Current   string   `json:"current"`
	Originals string   `json:"originals,omitempty"`
	GitDir    string   `json:"gitDir"`
	Locks     []string `json:"locks"`
	Revision  string   `json:"revision"`
	Problem   string   `json:"problem,omitempty"`
}

func (r *InterruptedWrite) Error() string {
	return "Review the interrupted Git " + r.Action + " in Source Control before continuing."
}

// The caller owns index.lock. Write and sync in the private directory
// before making the receipt visible to other readers in a single rename.
func (w *ReviewedWrite) recordWrite(tmp, action string) (func(bool), error) {
	data, err := json.Marshal(writeReceipt{action, w.head, filepath.Base(tmp)})
	if err != nil {
		return nil, err
	}
	path := filepath.Join(w.checkout.GitDir, receiptName)
	if _, err := os.Lstat(path); !os.IsNotExist(err) {
		return nil, errors.New("Review the previous Git operation in Source Control first.")
	}
	draft := filepath.Join(tmp, receiptName)
	f, err := os.OpenFile(draft, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return nil, err
	}
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	info, statErr := f.Stat()
	closeErr := f.Close()
	if err = errors.Join(err, statErr, closeErr); err != nil {
		return nil, err
	}
	activeReceipts.Store(path, true)
	if err = os.Rename(draft, path); err != nil {
		activeReceipts.Delete(path)
		return nil, err
	}
	return func(keep bool) {
		if !keep {
			if current, err := os.Lstat(path); err == nil && os.SameFile(current, info) {
				os.Remove(path)
			}
		}
		activeReceipts.Delete(path)
	}, nil
}

// PendingWrite keeps the ordinary path to a single stat. Linked worktrees
// and subfolder projects use their private Git directory.
func PendingWrite(folder string) (*InterruptedWrite, error) {
	dir := filepath.Join(folder, ".git")
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		checkout, err := Locate(folder)
		if err != nil {
			return nil, err
		}
		dir = checkout.GitDir
	}
	path := filepath.Join(dir, receiptName)
	if _, busy := activeReceipts.Load(path); busy {
		return nil, nil
	}
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	unreadable := &InterruptedWrite{
		Action: "operation", GitDir: dir, Locks: []string{},
		Problem: "Ambio cannot verify " + receiptName + ". Review the checkout and saved originals in Git. Preserve the record outside the Git directory before checking again.",
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > 16384 {
		return unreadable, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return unreadable, nil
	}
	var record writeReceipt
	if json.Unmarshal(data, &record) != nil || filepath.Base(record.Private) != record.Private ||
		(!strings.HasPrefix(record.Private, "ambio-discard-") && !strings.HasPrefix(record.Private, "ambio-index-")) {
		return unreadable, nil
	}
	switch record.Action {
	case "commit", "stage", "unstage", "discard":
	default:
		return unreadable, nil
	}
	checkout, err := Locate(folder)
	if err != nil {
		return nil, err
	}
	head, err := checkout.ReadHead()
	if err != nil {
		return nil, err
	}
	r := &InterruptedWrite{Action: record.Action, Branch: record.Before.Branch, Before: record.Before.Commit, Current: head.Commit, GitDir: dir, Locks: []string{}}
	r.Revision = fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%q:%q:%q:%q", dir, data, head.Branch, head.Commit))))
	saved := filepath.Join(dir, record.Private, "original")
	if files, e := os.ReadDir(saved); e == nil && len(files) > 0 {
		r.Originals = saved
	}
	for _, name := range []string{"index.lock", "HEAD.lock"} {
		if _, e := os.Lstat(filepath.Join(dir, name)); !os.IsNotExist(e) {
			r.Locks = append(r.Locks, name)
		}
	}
	return r, nil
}

// Acknowledgement removes only the reviewed receipt. Never take over a
// lock, delete an original, reset the index, or rerun a Git operation.
func AcknowledgeWrite(folder, revision string) error {
	checkout, err := Locate(folder)
	if err != nil {
		return err
	}
	for _, name := range []string{"index.lock", "HEAD.lock"} {
		lock, err := reserveGitLock(filepath.Join(checkout.GitDir, name))
		if err != nil {
			return fmt.Errorf("Git is still locked. Check for running commands before reviewing %s", name)
		}
		defer lock.release()
	}
	current, err := PendingWrite(folder)
	if err != nil {
		return err
	}
	if revision == "" || current == nil || current.Revision != revision || current.GitDir != checkout.GitDir {
		return ErrReviewChanged
	}
	return os.Remove(filepath.Join(checkout.GitDir, receiptName))
}
