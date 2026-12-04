//go:build windows

package runtime

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

// hideConsole keeps a console program from opening a window of its own. A
// daemon an agent started has no console, so Windows gives every console
// child a fresh visible one: `node --version` flashed a terminal when
// Investigations opened. Output still reaches archd through its pipes, and a
// program's own GUI windows are unaffected.
func hideConsole(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_NO_WINDOW
}
