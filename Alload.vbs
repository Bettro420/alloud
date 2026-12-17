' Starts Alload without a console window. Double-click this, or use the shortcut made by install-shortcut.bat.
' Problems are written to %APPDATA%\Alload\alload.log
Option Explicit
Dim sh, fso, here, logDir, cmd, rc
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
logDir = sh.ExpandEnvironmentStrings("%APPDATA%") & "\Alload"
If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
sh.CurrentDirectory = here
' Node present?
rc = sh.Run("cmd /c where node >nul 2>nul", 0, True)
If rc <> 0 Then
  MsgBox "Alload needs Node.js 22.13 or newer." & vbCrLf & vbCrLf & "Install it with:  winget install OpenJS.NodeJS.LTS" & vbCrLf & "or from https://nodejs.org, then start Alload again.", 48, "Alload"
  WScript.Quit 1
End If
If Not fso.FileExists(here & "\dist\ui\index.html") Then
  MsgBox "The interface has not been built yet. Run start-alload.bat once (it builds it).", 48, "Alload"
  WScript.Quit 1
End If
cmd = "cmd /c node --experimental-strip-types --disable-warning=ExperimentalWarning src\server\main.ts >> """ & logDir & "\alload.log"" 2>&1"
sh.Run cmd, 0, False
