Option Explicit
Dim fso, sh, rootDir, launcherJs, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

rootDir = fso.GetParentFolderName(WScript.ScriptFullName)
If Not fso.FileExists(rootDir & "\scripts\local-launcher.mjs") Then
  rootDir = fso.GetParentFolderName(rootDir)
End If

launcherJs = rootDir & "\scripts\local-launcher.mjs"
If Not fso.FileExists(launcherJs) Then
  MsgBox "Missing launcher script: " & launcherJs, vbCritical, "TraceNote"
  WScript.Quit 1
End If

On Error Resume Next
cmd = "node.exe """ & launcherJs & """ --silent-bg"
sh.Run cmd, 0, False
If Err.Number <> 0 Then
  MsgBox "Failed to launch Node.js (v22+ required)." & vbCrLf & Err.Description, vbCritical, "TraceNote"
  WScript.Quit 1
End If
On Error GoTo 0
