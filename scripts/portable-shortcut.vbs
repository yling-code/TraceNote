Option Explicit
Dim fso, sh, rootDir, targetVbs, iconPath, desktopDir, shortcutName, lnkPath, sc, sysDir
Dim isSilent, i, arg, customOut
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

isSilent = False
customOut = ""
For i = 0 To WScript.Arguments.Count - 1
  arg = WScript.Arguments(i)
  If LCase(arg) = "/silent" Or LCase(arg) = "--silent" Then
    isSilent = True
  ElseIf LCase(Left(arg, 5)) = "/out:" Then
    customOut = Mid(arg, 6)
  End If
Next

rootDir = fso.GetParentFolderName(WScript.ScriptFullName)
targetVbs = rootDir & "\" & ChrW(&H542F) & ChrW(&H52A8) & ChrW(&H6EAF) & ChrW(&H8BB0) & ".vbs"
iconPath = rootDir & "\assets\tracenote.ico"

If Not fso.FileExists(targetVbs) Then
  If Not isSilent Then
    MsgBox "Missing silent launcher: " & targetVbs, vbCritical, "TraceNote"
  End If
  WScript.Quit 1
End If

If customOut <> "" Then
  desktopDir = customOut
Else
  desktopDir = sh.SpecialFolders("Desktop")
End If
If Not fso.FolderExists(desktopDir) Then
  fso.CreateFolder desktopDir
End If

shortcutName = ChrW(&H6EAF) & ChrW(&H8BB0) & " " & ChrW(&H00B7) & " TraceNote"
lnkPath = desktopDir & "\" & shortcutName & ".lnk"
sysDir = fso.GetSpecialFolder(1)

' WshShell.CreateShortcut uses legacy ANSI codepage for the output .lnk filename on non-CJK Windows.
' Save to a pure-ASCII temp .lnk first, then move via Unicode-safe FileSystemObject.MoveFile.
Dim tmpLnkPath
tmpLnkPath = fso.GetSpecialFolder(2) & "\TraceNote_tmp_" & CStr(CLng(Timer * 100)) & ".lnk"
If fso.FileExists(tmpLnkPath) Then
  fso.DeleteFile tmpLnkPath, True
End If

Set sc = sh.CreateShortcut(tmpLnkPath)
sc.TargetPath = sysDir & "\wscript.exe"
sc.Arguments = "//nologo """ & targetVbs & """"
sc.WorkingDirectory = rootDir
If fso.FileExists(iconPath) Then
  sc.IconLocation = iconPath & ",0"
End If
sc.Description = "TraceNote - Local Academic Notes Workbench"
sc.WindowStyle = 7
sc.Save

If fso.FileExists(lnkPath) Then
  fso.DeleteFile lnkPath, True
End If
fso.CopyFile tmpLnkPath, lnkPath, True
fso.DeleteFile tmpLnkPath, True

If Not isSilent Then
  MsgBox ChrW(&H5DF2) & ChrW(&H521B) & ChrW(&H5EFA) & ChrW(&H684C) & ChrW(&H9762) & ChrW(&H5FEB) & ChrW(&H6377) & ChrW(&H65B9) & ChrW(&H5F0F) & ChrW(&HFF1A) & shortcutName & vbCrLf & lnkPath, vbInformation, "TraceNote"
End If
