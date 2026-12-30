' 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
' "Implement Multi-Account support for OpenCode profile A6": https://github.com/dmitry-ai/opencode-addons/issues/2
Option Explicit
Dim fso, nodePath, pattern, profile, rc, root, script, sh, cmd, idx, arg
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
If 0 = WScript.Arguments.Count Then
	If 0 < InStr(1, LCase(WScript.FullName), "cscript.exe", 1) Then
		WScript.StdErr.WriteLine "launch.vbs: OpenCode profile argument is required"
		WScript.Quit 1
	End If
	Err.Raise 5, "launch.vbs", "OpenCode profile argument is required"
End If
profile = WScript.Arguments(0)
Set pattern = New RegExp
pattern.Pattern = "^A\d+$"
If Not pattern.Test(profile) Then
	Err.Raise 5, "launch.vbs", "Invalid OpenCode profile: " & profile
End If
nodePath = "C:\tools\nodejs\node.exe"
If Not fso.FileExists(nodePath) Then
	nodePath = "node.exe"
End If
root = fso.GetParentFolderName(WScript.ScriptFullName)
script = fso.BuildPath(root, "launcher.js")
cmd = """" & nodePath & """ """ & script & """ " & profile
For idx = 1 To WScript.Arguments.Count - 1
	arg = Replace(WScript.Arguments(idx), """", "\""")
	cmd = cmd & " """ & arg & """"
Next
' 2026-12-30
' "Enforce fsync atomic writes, transactional DB publish, and LKG boot recovery in OpenCode Addons":
' https://github.com/dmitry-ai/opencode-addons/issues/28
rc = sh.Run(cmd, 0, True)
If 0 <> rc Then
	If 0 < InStr(1, LCase(WScript.FullName), "cscript.exe", 1) Then
		WScript.StdErr.WriteLine "launch.vbs: OpenCode " & profile & " failed with exit code " & rc
	Else
		MsgBox "OpenCode (" & profile & ") failed to launch (exit code " & rc & ")." & vbCrLf & "Check Multi-Account\state\boot-crash.log.", vbCritical, "OpenCode " & profile
	End If
	WScript.Quit rc
End If
