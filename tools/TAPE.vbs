' TAPE launcher: starts the app with no console window. (M6 adds the desktop shortcut that points here.)
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
exe = root & "\app\node_modules\electron\dist\electron.exe"
If Not fso.FileExists(exe) Then
  MsgBox "TAPE isn't set up on this PC yet." & vbCrLf & vbCrLf & "Double-click tools\setup-app.cmd once, then open TAPE again.", 48, "TAPE"
  WScript.Quit 1
End If
If Not fso.FileExists(root & "\build\tape-capture.exe") Then
  MsgBox "TAPE's audio helper hasn't been built yet." & vbCrLf & vbCrLf & "Double-click tools\build.cmd once, then open TAPE again.", 48, "TAPE"
  WScript.Quit 1
End If
' Pass through any arguments (tools\m4-accept.cmd uses --accept=1/2)
args = ""
For Each a In WScript.Arguments
  args = args & " """ & a & """"
Next
sh.Run """" & exe & """ """ & root & "\app""" & args, 1, False
