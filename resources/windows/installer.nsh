; Ambio's Windows installer. electron-builder reads this one file
; (package.json build.nsis.include) before its own pages, so the colors below
; reach every page. The sidebar and header art come from
; scripts/render-installer-art.mjs; each part of the install lives in its own
; file and is called from the hooks here.
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

; Ambio's paper and ink (src/renderer/assets/branding, scripts/render-installer-art.mjs).
!define MUI_BGCOLOR "F5F3ED"
!define MUI_TEXTCOLOR "1F2E2A"

!include "${PROJECT_DIR}\resources\windows\open-with.nsh"
!include "${PROJECT_DIR}\resources\windows\command-line.nsh"

!ifndef BUILD_UNINSTALLER
  !define MUI_FINISHPAGE_TITLE "Ambio is ready"
  !define MUI_FINISHPAGE_TEXT "Open a project in Ambio to map its architecture.$\r$\n$\r$\nIf you added the ambio command, run ambio . in a project folder from a new terminal."

  !macro customWelcomePage
    !insertmacro skipPageIfUpdated
    !define MUI_WELCOMEPAGE_TITLE "Welcome to Ambio"
    !define MUI_WELCOMEPAGE_TEXT "Ambio maps your codebase's architecture and keeps it in step with you and your coding agents.$\r$\n$\r$\nThis installs Ambio ${VERSION}. Click Next to continue."
    !insertmacro MUI_PAGE_WELCOME
  !macroend

  !macro customPageAfterChangeDir
    !insertmacro ambioCommandPage
  !macroend

  !macro customInstall
    !insertmacro ambioOpenWithInstall
    !insertmacro ambioCommandInstall
  !macroend
!else
  !macro customUnInit
    !insertmacro ambioCommandUninit
  !macroend

  !macro customUnInstall
    !insertmacro ambioOpenWithUninstall
    !insertmacro ambioCommandUninstall
  !macroend
!endif
