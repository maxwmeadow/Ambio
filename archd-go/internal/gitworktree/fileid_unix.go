//go:build !windows && !linux && !darwin

package gitworktree

import (
	"fmt"
	"syscall"
)

func localFileID(path string) (string, error) {
	var info syscall.Stat_t
	if err := syscall.Stat(path, &info); err != nil {
		return "", err
	}
	return fmt.Sprintf("unix:%x:%x", info.Dev, info.Ino), nil
}
