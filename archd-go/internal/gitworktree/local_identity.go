package gitworktree

import (
	"os"
	"path/filepath"
)

// LocalCheckoutID follows a directory rename on the same volume. Read the
// checkout's own administration and object store, never the remote or refs.
// Ordinary checkouts take only filesystem calls. A gitfile may redirect a
// linked worktree or submodule, so resolve it again rather than cache the path.
func LocalCheckoutID(folder string) (string, error) {
	dir := filepath.Join(folder, ".git")
	common := dir
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		checkout, err := Locate(folder)
		if err != nil {
			return "", err
		}
		dir, common = checkout.GitDir, checkout.CommonDir
	}
	private, err := localFileID(dir)
	if err != nil {
		return "", err
	}
	objects, err := localFileID(filepath.Join(common, "objects"))
	if err != nil {
		return "", err
	}
	return private + "/" + objects, nil
}
