Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = baseDir & "\MarkdownY.exe"
serverScript = baseDir & "\app\server.ps1"

If fso.FileExists(exePath) Then
    cmd = """" & exePath & """"
    If WScript.Arguments.Count > 0 Then
        cmd = cmd & " """ & WScript.Arguments(0) & """"
    End If
    shell.Run cmd, 1, False
Else
    cmd = "powershell.exe -STA -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & serverScript & """"
    If WScript.Arguments.Count > 0 Then
        cmd = cmd & " -InitialFile """ & WScript.Arguments(0) & """"
    End If
    shell.Run cmd, 0, False
End If
