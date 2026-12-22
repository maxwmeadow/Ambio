package gitworktree

import (
	"fmt"

	"golang.org/x/sys/unix"
)

func localFileID(path string) (string, error) {
	var info unix.Statx_t
	// Birth time distinguishes inode reuse without changing on every Git
	// update. Some filesystems and older kernels only provide dev and ino.
	if err := unix.Statx(unix.AT_FDCWD, path, 0, unix.STATX_INO|unix.STATX_BTIME, &info); err == nil && info.Mask&unix.STATX_BTIME != 0 {
		return fmt.Sprintf("linux:%x:%x:%x:%x:%x", info.Dev_major, info.Dev_minor, info.Ino, info.Btime.Sec, info.Btime.Nsec), nil
	}
	var stat unix.Stat_t
	if err := unix.Stat(path, &stat); err != nil {
		return "", err
	}
	return fmt.Sprintf("unix:%x:%x", stat.Dev, stat.Ino), nil
}
