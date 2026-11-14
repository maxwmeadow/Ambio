package main

import (
	"fmt"
	"io"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

func runAgentCatalog(args []string) {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: archd agent-catalog <executable> [args...]")
		os.Exit(2)
	}
	code, err := runInPseudoConsole(args)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Could not start agent catalog: %v\n", err)
		os.Exit(1)
	}
	os.Exit(code)
}

// Keep the original standard handles for the wire protocol, while giving the
// CLI and any children that inherit its console a windowless host.
func runInPseudoConsole(args []string) (int, error) {
	kernel := windows.NewLazySystemDLL("kernel32.dll")
	create := kernel.NewProc("CreatePseudoConsole")
	if err := create.Find(); err != nil {
		return 0, err
	}
	closeConsole := kernel.NewProc("ClosePseudoConsole")

	input, writer, err := os.Pipe()
	if err != nil {
		return 0, err
	}
	defer input.Close()
	defer writer.Close()
	reader, output, err := os.Pipe()
	if err != nil {
		return 0, err
	}
	defer reader.Close()
	defer output.Close()
	var console unsafe.Pointer
	const size = 80 | (25 << 16) // COORD{X: 80, Y: 25}
	status, _, _ := create.Call(size, input.Fd(), output.Fd(), 0, uintptr(unsafe.Pointer(&console)))
	if status != 0 {
		return 0, fmt.Errorf("CreatePseudoConsole: 0x%08x", uint32(status))
	}
	defer func() { closeConsole.Call(uintptr(console)) }()
	// Console rendering output is separate from the agent's protocol streams.
	go io.Copy(io.Discard, reader)

	attributes, err := windows.NewProcThreadAttributeList(2)
	if err != nil {
		return 0, err
	}
	defer attributes.Delete()
	const pseudoconsole = 0x00020016 // PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE
	if err := attributes.Update(pseudoconsole, console, unsafe.Sizeof(console)); err != nil {
		return 0, err
	}

	var handles [3]windows.Handle
	current := windows.CurrentProcess()
	for index, file := range []*os.File{os.Stdin, os.Stdout, os.Stderr} {
		if err := windows.DuplicateHandle(current, windows.Handle(file.Fd()), current, &handles[index], 0, true, windows.DUPLICATE_SAME_ACCESS); err != nil {
			return 0, err
		}
		defer windows.CloseHandle(handles[index])
	}
	if err := attributes.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), unsafe.Sizeof(handles)); err != nil {
		return 0, err
	}

	// A timed-out lookup kills this wrapper. Closing the job also ends the
	// CLI and its helpers, even if they still hold a pipe open.
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(job)
	var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		return 0, err
	}

	executable, err := windows.UTF16PtrFromString(args[0])
	if err != nil {
		return 0, err
	}
	commandLine, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(args))
	if err != nil {
		return 0, err
	}
	startup := windows.StartupInfoEx{
		StartupInfo: windows.StartupInfo{Cb: uint32(unsafe.Sizeof(windows.StartupInfoEx{})), Flags: windows.STARTF_USESTDHANDLES,
			StdInput: handles[0], StdOutput: handles[1], StdErr: handles[2]},
		ProcThreadAttributeList: attributes.List(),
	}
	var process windows.ProcessInformation
	if err := windows.CreateProcess(executable, commandLine, nil, nil, true, windows.EXTENDED_STARTUPINFO_PRESENT|windows.CREATE_SUSPENDED, nil, nil, &startup.StartupInfo, &process); err != nil {
		return 0, err
	}
	defer windows.CloseHandle(process.Process)
	defer windows.CloseHandle(process.Thread)
	if err := windows.AssignProcessToJobObject(job, process.Process); err != nil {
		windows.TerminateProcess(process.Process, 1)
		return 0, err
	}
	if _, err := windows.ResumeThread(process.Thread); err != nil {
		return 0, err
	}
	input.Close()
	output.Close()
	if _, err := windows.WaitForSingleObject(process.Process, windows.INFINITE); err != nil {
		return 0, err
	}
	var exitCode uint32
	err = windows.GetExitCodeProcess(process.Process, &exitCode)
	return int(exitCode), err
}
