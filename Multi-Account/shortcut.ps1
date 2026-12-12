# 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
# "Implement Multi-Account support for OpenCode profile A6": https://github.com/dmitry-ai/opencode-addons/issues/2
if (-not ('OpenCodeUnicodeShortcut' -as [type])) {
	Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

[ComImport, Guid("00021401-0000-0000-C000-000000000046")]
internal class OpenCodeShellLinkCoClass {}

[ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
internal interface IOpenCodeShellLinkW {
	void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cchMaxPath, IntPtr pfd, int fFlags);
	void GetIDList(out IntPtr ppidl);
	void SetIDList(IntPtr pidl);
	void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cchMaxName);
	void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
	void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cchMaxPath);
	void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
	void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cchMaxPath);
	void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
	void GetHotkey(out short pwHotkey);
	void SetHotkey(short wHotkey);
	void GetShowCmd(out int piShowCmd);
	void SetShowCmd(int iShowCmd);
	void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cchIconPath, out int piIcon);
	void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
	void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, int dwReserved);
	void Resolve(IntPtr hwnd, int fFlags);
	void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
}

public static class OpenCodeUnicodeShortcut {
	public static void Save(string shortcutPath, string targetPath, string arguments, string workingDirectory, string description, string iconPath, int iconIndex, int windowStyle) {
		var link = (IOpenCodeShellLinkW)new OpenCodeShellLinkCoClass();
		try {
			link.SetPath(targetPath);
			link.SetArguments(arguments ?? string.Empty);
			link.SetWorkingDirectory(workingDirectory ?? string.Empty);
			if (!string.IsNullOrEmpty(description)) {
				link.SetDescription(description);
			}
			if (!string.IsNullOrEmpty(iconPath)) {
				link.SetIconLocation(iconPath, iconIndex);
			}
			if (windowStyle > 0) {
				link.SetShowCmd(windowStyle);
			}
			((IPersistFile)link).Save(shortcutPath, true);
		}
		finally {
			Marshal.FinalReleaseComObject(link);
		}
	}
}
'@
}

function Save-UnicodeShortcut {
	param(
		[Parameter(Mandatory=$true)][string]$ShortcutPath,
		[Parameter(Mandatory=$true)][string]$TargetPath,
		[string]$Arguments = '',
		[string]$WorkingDirectory = '',
		[string]$Description = '',
		[string]$IconLocation = '',
		[int]$WindowStyle = 1
	)
	$parentDir = Split-Path -Parent $ShortcutPath
	if ($parentDir -and -not (Test-Path -LiteralPath $parentDir)) {
		New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
	}
	$iconPath = ''
	$iconIndex = 0
	if ($IconLocation) {
		$comma = $IconLocation.LastIndexOf(',')
		if ($comma -gt 0 -and [int]::TryParse($IconLocation.Substring($comma + 1), [ref]$iconIndex)) {
			$iconPath = $IconLocation.Substring(0, $comma)
		}
		else {
			$iconPath = $IconLocation
		}
	}
	[OpenCodeUnicodeShortcut]::Save($ShortcutPath, $TargetPath, $Arguments, $WorkingDirectory, $Description, $iconPath, $iconIndex, $WindowStyle)
}
