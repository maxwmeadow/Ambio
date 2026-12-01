package gitworktree

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

func hideGitConsole(command *exec.Cmd) {
	// The GUI starts archd without a console. Git and its helpers must run
	// without creating windows of their own during checkout refreshes.
	command.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
}
