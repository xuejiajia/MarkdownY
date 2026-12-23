Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
desktopDir = shell.SpecialFolders("Desktop")
shortcutPath = desktopDir & "\MarkdownY.lnk"
exePath = baseDir & "\MarkdownY.exe"

Set lnk = shell.CreateShortcut(shortcutPath)
If fso.FileExists(exePath) Then
    lnk.TargetPath = exePath
    lnk.IconLocation = exePath & ",0"
Else
    lnk.TargetPath = "wscript.exe"
    lnk.Arguments = """" & baseDir & "\MarkdownY.vbs"""
    lnk.IconLocation = "%SystemRoot%\System32\shell32.dll,70"
End If
lnk.WorkingDirectory = baseDir
lnk.Description = "MarkdownY - Windows Markdown Editor"
lnk.Save

MsgBox "已在桌面创建 MarkdownY 快捷方式！", 64, "MarkdownY"
