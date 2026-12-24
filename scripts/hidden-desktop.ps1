# Runs one command on a Windows desktop of its own and returns its exit code.
# Windows on another desktop cannot come in front of, or take focus from, what
# the person is using. The command line comes in AMBIO_DESKTOP_COMMAND.
# Everything it started ends with it (or with this script), so a stopped run
# leaves no windows behind. Used by hiddenDesktop.ts.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class HiddenDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb; public string reserved, desktop, title;
    public int x, y, width, height, columns, rows, fill, flags;
    public short show, reserved2; public IntPtr reserved3, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }
  [StructLayout(LayoutKind.Sequential)]
  struct JobLimits {
    public long processTime, jobTime; public uint flags; public UIntPtr minimumSet, maximumSet;
    public uint activeProcesses; public UIntPtr affinity; public uint priority, scheduling;
    public ulong read, write, other, readBytes, writeBytes, otherBytes;
    public UIntPtr processMemory, jobMemory, peakProcess, peakJob;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string application, StringBuilder command, IntPtr process, IntPtr thread, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo info);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr security, IntPtr name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out int code);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);

  static void Check(bool worked) { if (!worked) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  static IntPtr Shared(int which) { IntPtr handle = GetStdHandle(which); SetHandleInformation(handle, 1, 1); return handle; }

  public static int Run(string command, string directory, string name) {
    const uint AllAccess = 0x10000000, CreateSuspended = 0x4, KillOnClose = 0x2000;
    Check(CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, AllAccess, IntPtr.Zero) != IntPtr.Zero);
    IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    Check(job != IntPtr.Zero);
    var limits = new JobLimits { flags = KillOnClose };
    Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)));
    var startup = new StartupInfo { desktop = "WinSta0\\" + name, flags = 0x100, input = Shared(-10), output = Shared(-11), error = Shared(-12) };
    startup.cb = Marshal.SizeOf(startup);
    ProcessInfo info;
    Check(CreateProcessW(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, CreateSuspended, IntPtr.Zero, directory, ref startup, out info));
    // Suspended until it is in the job, so nothing it starts can escape.
    if (!AssignProcessToJobObject(job, info.process)) { int error = Marshal.GetLastWin32Error(); TerminateProcess(info.process, 1); throw new Win32Exception(error); }
    ResumeThread(info.thread);
    WaitForSingleObject(info.process, 0xFFFFFFFF);
    int code;
    Check(GetExitCodeProcess(info.process, out code));
    return code;
  }
}
'@
exit [HiddenDesktop]::Run($env:AMBIO_DESKTOP_COMMAND, (Get-Location).ProviderPath, "ambio-tests-$PID")
