# Adds, removes or checks one folder in the current user's PATH, the way
# Windows keeps it: entries such as %USERPROFILE%\bin stay unexpanded, the
# value keeps its registry type, nothing else changes, and open programs are
# told the environment changed. The installer and its uninstaller
# (resources/windows/command-line.nsh) and Settings > Advanced
# (electron/cliLauncher.ts) all use this one script.
#
# Exit codes: 0 done (or, for check, present); 1 absent (check only); 2 failed.
param(
  [Parameter(Mandatory = $true)][ValidateSet('add', 'remove', 'check')][string]$Action,
  [Parameter(Mandatory = $true)][string]$Folder,
  # Tests point this at a scratch key under HKCU instead of the real environment.
  [string]$Key = 'Environment'
)
$ErrorActionPreference = 'Stop'
try {
  $wanted = [Environment]::ExpandEnvironmentVariables($Folder).TrimEnd('\')
  $store = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($Key)
  try {
    $exists = $store.GetValueNames() -contains 'Path'
    $current = if ($exists) { [string]$store.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } else { '' }
    $kind = if ($exists) { $store.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
    $entries = @($current -split ';' | Where-Object { $_ -ne '' })
    $ours = @($entries | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -ieq $wanted })
    if ($Action -eq 'check') { exit $(if ($ours.Count) { 0 } else { 1 }) }
    if ($Action -eq 'add' -and $ours.Count) { exit 0 }
    if ($Action -eq 'remove' -and -not $ours.Count) { exit 0 }
    $next = if ($Action -eq 'add') { @($entries) + $Folder } else { @($entries | Where-Object { $ours -notcontains $_ }) }
    if ($next.Count) { $store.SetValue('Path', ($next -join ';'), $kind) } else { $store.DeleteValue('Path', $false) }
  } finally {
    $store.Close()
  }
  if ($Key -eq 'Environment') {
    # New terminals and Explorer read the new PATH without signing out.
    Add-Type -Namespace AmbioPath -Name Native -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr window, uint message, System.UIntPtr wParam, string lParam, uint flags, uint timeout, out System.UIntPtr result);'
    $result = [UIntPtr]::Zero
    [void][AmbioPath.Native]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
  }
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 2
}
