; The ambio command, like `code .`: bin\ambio.cmd (PowerShell and cmd) and
; bin\ambio (Git Bash) start the installed app with their arguments, so
; `ambio .` opens the folder the terminal is in and `ambio path\to\file` a
; file (electron/launchRequests.ts). The options page offers to put bin on
; the user's PATH; ambio-path.ps1 does it, and the uninstaller undoes it.
; Settings > Advanced uses the same bin folder and script (electron/cliLauncher.ts).
; Included by installer.nsh, which owns the installer hooks.

!define AMBIO_PATH_SCRIPT "resources\windows\ambio-path.ps1"
!define AMBIO_POWERSHELL '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File'

!ifndef BUILD_UNINSTALLER
  ; "0" when the box is cleared; anything else adds the command to PATH,
  ; including a silent first install that never shows the page.
  Var ambioAddToPath
  Var ambioPathBox

  !macro ambioCommandPage
    Page custom ambioOptionsShow ambioOptionsLeave

    Function ambioOptionsShow
      ; An update keeps the choice made when Ambio was installed.
      ${if} ${isUpdated}
        Abort
      ${endif}
      !insertmacro MUI_HEADER_TEXT "Options" "Choose how you open Ambio."
      nsDialogs::Create 1018
      Pop $0
      ${NSD_CreateCheckbox} 0 0 100% 12u "Add the ambio command to PATH (recommended)"
      Pop $ambioPathBox
      ${If} $ambioAddToPath != "0"
        ${NSD_Check} $ambioPathBox
      ${EndIf}
      ${NSD_CreateLabel} 12u 16u -12u 40u "Open a project from any terminal: run ambio . in its folder, or ambio path\to\file for one file. New terminals pick it up; ones already open need restarting.$\r$\n$\r$\nYou can add it later in Ambio: Settings > Advanced."
      Pop $0
      nsDialogs::Show
    FunctionEnd

    Function ambioOptionsLeave
      ${NSD_GetState} $ambioPathBox $0
      ${If} $0 == ${BST_CHECKED}
        StrCpy $ambioAddToPath "1"
      ${Else}
        StrCpy $ambioAddToPath "0"
      ${EndIf}
    FunctionEnd
  !macroend

  !macro ambioCommandInstall
    ; Written on every install and update, so they always start this copy.
    CreateDirectory "$INSTDIR\bin"
    FileOpen $0 "$INSTDIR\bin\ambio.cmd" w
    FileWrite $0 '@echo off$\r$\nstart "" "%~dp0..\${APP_EXECUTABLE_FILENAME}" %*$\r$\n'
    FileClose $0
    FileOpen $0 "$INSTDIR\bin\ambio" w
    FileWrite $0 '#!/usr/bin/env sh$\n"$$(dirname "$$0")/../${APP_EXECUTABLE_FILENAME}" "$$@" >/dev/null 2>&1 &$\n'
    FileClose $0
    ${IfNot} ${isUpdated}
    ${AndIf} $ambioAddToPath != "0"
      nsExec::ExecToLog '${AMBIO_POWERSHELL} "$INSTDIR\${AMBIO_PATH_SCRIPT}" -Action add -Folder "$INSTDIR\bin"'
      Pop $0
      ${If} $0 != 0
        DetailPrint "Could not add $INSTDIR\bin to PATH ($0). Add it later in Ambio: Settings > Advanced."
      ${EndIf}
    ${EndIf}
  !macroend
!else
  !macro ambioCommandUninit
    ; The uninstaller deletes $INSTDIR before its last step, so keep the script.
    InitPluginsDir
    CopyFiles /SILENT /FILESONLY "$INSTDIR\${AMBIO_PATH_SCRIPT}" "$PLUGINSDIR"
  !macroend

  !macro ambioCommandUninstall
    ; An update's uninstall leaves PATH alone: the new version uses the same folder.
    ${ifNot} ${isUpdated}
      ${If} ${FileExists} "$PLUGINSDIR\ambio-path.ps1"
        nsExec::ExecToLog '${AMBIO_POWERSHELL} "$PLUGINSDIR\ambio-path.ps1" -Action remove -Folder "$INSTDIR\bin"'
        Pop $0
      ${EndIf}
    ${endIf}
  !macroend
!endif
