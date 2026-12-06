' Double-click to open TAPE. No console window.
' (TAPE also keeps a TAPE.lnk shortcut with its icon here and in MY AI APPS, refreshed every launch.)
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
sh.Run "wscript.exe """ & here & "\tools\TAPE.vbs""", 0, False
