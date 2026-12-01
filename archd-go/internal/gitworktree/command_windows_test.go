package gitworktree

import (
	"os"
	"os/exec"
	"syscall"
	"testing"

	"golang.org/x/sys/windows"
)

func TestGitCommandDoesNotAllocateAConsole(t *testing.T) {
	const phase = "AMBIO_TEST_GIT_CONSOLE_PHASE"
	args := []string{os.Args[0], "-test.run=^TestGitCommandDoesNotAllocateAConsole$"}
	switch os.Getenv(phase) {
	case "git":
		window, _, _ := windows.NewLazySystemDLL("kernel32.dll").NewProc("GetConsoleWindow").Call()
		if window != 0 {
			t.Fatal("background Git command was given a console window")
		}
	case "daemon":
		// Use a console executable that can report its own window handle.
		// Keep the Git command's launch attributes and replace its executable.
		cmd := Command(t.TempDir(), "status")
		cmd.Path, cmd.Args = args[0], args
		cmd.Err = nil
		cmd.Env = append(cmd.Environ(), phase+"=git")
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("Git probe failed: %v\n%s", err, output)
		}
	default:
		// Like the GUI-launched daemon, the parent has no visible console.
		cmd := exec.Command(args[0], args[1:]...)
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.DETACHED_PROCESS, HideWindow: true}
		cmd.Env = append(os.Environ(), phase+"=daemon")
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("daemon probe failed: %v\n%s", err, output)
		}
	}
}
