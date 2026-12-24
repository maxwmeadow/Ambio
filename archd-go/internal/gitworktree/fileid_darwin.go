package gitworktree

import (
	"fmt"
	"syscall"
)

// Device numbers are handed out at mount and can change on a restart, so
// they are left out, as Git leaves them out of its index by default.
func localFileID(path string) (string, error) {
	var info syscall.Stat_t
	if err := syscall.Stat(path, &info); err != nil {
		return "", err
	}
	return fmt.Sprintf("mac:%x:%x:%x", info.Ino, info.Birthtimespec.Sec, info.Birthtimespec.Nsec), nil
}
