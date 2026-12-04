//go:build windows

package runtime

import (
	"os/exec"
	"syscall"
	"testing"

	"golang.org/x/sys/windows"
)

// A daemon an agent started has no console, so any console child without
// CREATE_NO_WINDOW flashes a terminal on screen.
func TestBackgroundToolsOpenNoConsoleWindow(t *testing.T) {
	probe := exec.Command("node", "--version")
	hideConsole(probe)
	if probe.SysProcAttr.CreationFlags&windows.CREATE_NO_WINDOW == 0 {
		t.Fatal("a version probe would open a console window")
	}

	run := windowsShell(`echo "hi"`)
	prepareProcessGroup(run)
	flags := run.SysProcAttr.CreationFlags
	if flags&windows.CREATE_NO_WINDOW == 0 || flags&syscall.CREATE_NEW_PROCESS_GROUP == 0 {
		t.Fatalf("a run should keep its process group and open no window: %#x", flags)
	}
	if run.SysProcAttr.CmdLine != `cmd /S /C "echo "hi""` {
		t.Fatalf("hiding the window changed the command line: %q", run.SysProcAttr.CmdLine)
	}
	out, err := run.Output()
	if err != nil || string(out) != "\"hi\"\r\n" {
		t.Fatalf("a hidden run still returns its output: %q, %v", out, err)
	}
}
