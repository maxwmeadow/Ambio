package gitworktree

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Move originals aside before comparing bytes. Git checkout-index without
// --force refuses an occupied destination. -u refreshes each restored
// file's stat data (including line-ending conversions) in a private index.
func (w *ReviewedWrite) Discard(ctx context.Context, paths []string) (err error) {
	picked, err := w.pick(paths)
	if err != nil {
		return err
	}
	var tracked []string
	for _, change := range picked {
		if change.Unstaged == "" || change.Conflicted {
			return ErrReviewChanged
		}
		if !change.Untracked {
			tracked = append(tracked, w.checkout.Prefix+change.Path)
		}
	}
	tmp, err := os.MkdirTemp(w.checkout.GitDir, "ambio-discard-")
	if err != nil {
		return err
	}
	candidate := filepath.Join(tmp, "index")
	saved := filepath.Join(tmp, "original")
	// If interrupted, the saved paths mirror the project under Git's own
	// directory. Never recursively delete an original that failed to return.
	defer func() {
		os.Remove(candidate)
		os.Remove(tmp)
	}()
	lock, err := w.lock(ctx, true)
	if err != nil {
		return err
	}
	defer lock.release()
	index := filepath.Join(w.checkout.GitDir, "index")
	if len(tracked) > 0 {
		data, err := os.ReadFile(index)
		if err != nil {
			return err
		}
		if err := os.WriteFile(candidate, data, 0600); err != nil {
			return err
		}
	}

	finish, err := w.recordWrite(tmp, "discard")
	if err != nil {
		return err
	}
	defer func() {
		_, err := os.Stat(saved)
		finish(!os.IsNotExist(err))
	}()
	var moved []string
	defer func() {
		if err == nil {
			for _, name := range moved {
				if digest, e := fileDigest(filepath.Join(saved, name)); e != nil || digest != w.digests[name] {
					err = ErrReviewChanged
					break
				}
			}
		}
		if err != nil {
			recovered := true
			for _, name := range moved {
				if e := os.Link(filepath.Join(saved, name), filepath.Join(w.dir, name)); e != nil {
					recovered = false
				}
			}
			if !recovered {
				err = fmt.Errorf("A file changed during discard. Your originals are in %s. Review both versions before retrying.", saved)
				return
			}
		}
		os.RemoveAll(saved)
	}()
	for _, change := range picked {
		if err = ctx.Err(); err != nil {
			return err
		}
		name := change.Path
		target := filepath.Join(w.dir, name)
		if err = ensureParents(w.dir, name, change.Unstaged == "D"); err != nil {
			return err
		}
		if change.Unstaged == "D" {
			continue
		}
		info, e := os.Lstat(target)
		if e != nil || !info.Mode().IsRegular() && info.Mode()&os.ModeSymlink == 0 {
			return errors.New("Only individual files can be discarded here. Review directories and submodules in Git.")
		}
		backup := filepath.Join(saved, name)
		if err = os.MkdirAll(filepath.Dir(backup), 0700); err != nil {
			return err
		}
		if err = os.Rename(target, backup); err != nil {
			return err
		}
		moved = append(moved, name)
		if digest, e := fileDigest(backup); e != nil || digest != w.digests[name] {
			return ErrReviewChanged
		}
	}
	if len(tracked) > 0 {
		if _, err := writeIndexGit(ctx, w.checkout.TopLevel, candidate, strings.Join(tracked, "\x00")+"\x00", "checkout-index", "-u", "-z", "--stdin"); err != nil {
			return err
		}
		data, err := os.ReadFile(candidate)
		if err != nil {
			return err
		}
		if err := lock.write(data); err != nil {
			return err
		}
		return lock.publish(index)
	}
	return nil
}

func ensureParents(root, name string, create bool) error {
	parent := root
	parts := strings.Split(name, "/")
	for _, part := range parts[:len(parts)-1] {
		parent = filepath.Join(parent, part)
		if create {
			if err := os.Mkdir(parent, 0755); err != nil && !os.IsExist(err) {
				return err
			}
		}
		info, err := os.Lstat(parent)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return ErrReviewChanged
		}
	}
	return nil
}
