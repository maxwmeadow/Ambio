; Open With: Ambio as a candidate editor for source and text files.
; Included by installer.nsh, which owns the installer hooks.
; Register as a candidate. The extension's default and UserChoice are owned
; by Windows and the user. Keep the ProgID stable across releases.
!define AMBIO_PROGID "Ambio.SourceFile"
!define AMBIO_CAPABILITIES "Software\Ambio\Capabilities"
!define AMBIO_APPLICATION "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"

!macro ambioEditorTypes action
  !insertmacro ${action} ".txt"
  !insertmacro ${action} ".md"
  !insertmacro ${action} ".mdx"
  !insertmacro ${action} ".ts"
  !insertmacro ${action} ".tsx"
  !insertmacro ${action} ".mts"
  !insertmacro ${action} ".cts"
  !insertmacro ${action} ".js"
  !insertmacro ${action} ".jsx"
  !insertmacro ${action} ".mjs"
  !insertmacro ${action} ".cjs"
  !insertmacro ${action} ".json"
  !insertmacro ${action} ".jsonc"
  !insertmacro ${action} ".yml"
  !insertmacro ${action} ".yaml"
  !insertmacro ${action} ".toml"
  !insertmacro ${action} ".ini"
  !insertmacro ${action} ".xml"
  !insertmacro ${action} ".html"
  !insertmacro ${action} ".css"
  !insertmacro ${action} ".scss"
  !insertmacro ${action} ".less"
  !insertmacro ${action} ".py"
  !insertmacro ${action} ".go"
  !insertmacro ${action} ".rs"
  !insertmacro ${action} ".rb"
  !insertmacro ${action} ".php"
  !insertmacro ${action} ".sh"
  !insertmacro ${action} ".c"
  !insertmacro ${action} ".h"
  !insertmacro ${action} ".cc"
  !insertmacro ${action} ".cpp"
  !insertmacro ${action} ".hpp"
  !insertmacro ${action} ".cs"
  !insertmacro ${action} ".java"
  !insertmacro ${action} ".kt"
  !insertmacro ${action} ".swift"
  !insertmacro ${action} ".lua"
  !insertmacro ${action} ".sql"
!macroend

!macro ambioRegisterEditorType ext
  WriteRegStr SHELL_CONTEXT "${AMBIO_APPLICATION}\SupportedTypes" "${ext}" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\${ext}\OpenWithProgids" "${AMBIO_PROGID}" ""
  WriteRegStr SHELL_CONTEXT "${AMBIO_CAPABILITIES}\FileAssociations" "${ext}" "${AMBIO_PROGID}"
!macroend

!macro ambioUnregisterEditorType ext
  DeleteRegValue SHELL_CONTEXT "Software\Classes\${ext}\OpenWithProgids" "${AMBIO_PROGID}"
  DeleteRegKey /ifempty SHELL_CONTEXT "Software\Classes\${ext}\OpenWithProgids"
!macroend

!macro ambioOpenWithInstall
  WriteRegStr SHELL_CONTEXT "${AMBIO_APPLICATION}" "FriendlyAppName" "Ambio"
  WriteRegStr SHELL_CONTEXT "${AMBIO_APPLICATION}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHELL_CONTEXT "Software\Classes\${AMBIO_PROGID}" "" "Source or text file"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${AMBIO_PROGID}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHELL_CONTEXT "${AMBIO_CAPABILITIES}" "ApplicationName" "Ambio"
  WriteRegStr SHELL_CONTEXT "${AMBIO_CAPABILITIES}" "ApplicationDescription" "Edit source and text files in Ambio."
  WriteRegStr SHELL_CONTEXT "Software\RegisteredApplications" "Ambio" "${AMBIO_CAPABILITIES}"
  !insertmacro ambioEditorTypes ambioRegisterEditorType
  System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
!macroend

!macro ambioOpenWithUninstall
  ${ifNot} ${isUpdated}
    !insertmacro ambioEditorTypes ambioUnregisterEditorType
    DeleteRegKey SHELL_CONTEXT "${AMBIO_APPLICATION}"
    DeleteRegKey SHELL_CONTEXT "Software\Classes\${AMBIO_PROGID}"
    DeleteRegValue SHELL_CONTEXT "Software\RegisteredApplications" "Ambio"
    DeleteRegKey SHELL_CONTEXT "${AMBIO_CAPABILITIES}"
    System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
  ${endIf}
!macroend
