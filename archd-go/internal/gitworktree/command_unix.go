//go:build !windows

package gitworktree

import "os/exec"

func hideGitConsole(_ *exec.Cmd) {}
