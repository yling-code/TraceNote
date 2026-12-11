Option Explicit
Dim fso, sh, rootDir, nodeExe, launcherJs, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

rootDir = fso.GetParentFolderName(WScript.ScriptFullName)
If Not fso.FileExists(rootDir & "\launcher.mjs") Then
  rootDir = fso.GetParentFolderName(rootDir)
End If

nodeExe = rootDir & "\runtime\node\node.exe"
launcherJs = rootDir & "\launcher.mjs"

If Not fso.FileExists(nodeExe) Then
  MsgBox "Missing bundled Node runtime: " & nodeExe & vbCrLf & "Please extract the entire ZIP archive before launching TraceNote.", vbCritical, "TraceNote"
  WScript.Quit 1
End If
If Not fso.FileExists(launcherJs) Then
  MsgBox "Missing launcher script: " & launcherJs, vbCritical, "TraceNote"
  WScript.Quit 1
End If

cmd = """" & nodeExe & """ """ & launcherJs & """ --silent-bg"
sh.Run cmd, 0, False
