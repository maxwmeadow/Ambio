//go:build !windows

package runtime

import "os/exec"

// hideConsole matters only on Windows, where console programs get windows.
func hideConsole(*exec.Cmd) {}
