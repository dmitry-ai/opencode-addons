# 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
# "Implement Multi-Account support for OpenCode profile A6": https://github.com/dmitry-ai/opencode-addons/issues/2
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'shortcut.ps1')
& (Join-Path $PSScriptRoot 'build-icon.ps1') | Out-Null
$compilerPath = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$helperOutput = Join-Path $PSScriptRoot 'WindowIdentity.exe'
& $compilerPath /nologo /platform:x64 /optimize+ /target:winexe "/out:$helperOutput" (Join-Path $PSScriptRoot 'WindowIdentity.cs')
if (0 -ne $LASTEXITCODE) {
	throw "WindowIdentity compilation failed ($LASTEXITCODE)."
}
$desktopPath = [Environment]::GetFolderPath('Desktop')
if (-not $desktopPath) {
	$desktopPath = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders').Desktop
}
$wscriptPath = Join-Path $env:SystemRoot 'System32/wscript.exe'
$launchScript = Join-Path $PSScriptRoot 'launch.vbs'
$dash = [char]0x2014
$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'profiles.json') -Raw -Encoding UTF8 | ConvertFrom-Json
# 2026-12-12 "Load Harness global rules and shared skills in every OpenCode profile": https://github.com/dmitry-ai/opencode-addons/issues/6
$nodePath = 'C:\tools\nodejs\node.exe'
if (-not (Test-Path -LiteralPath $nodePath)) {
	$nodePath = 'node.exe'
}
foreach ($profile in $config.profiles) {
	if ($false -eq $profile.enabled) {
		continue
	}
	& $nodePath (Join-Path $PSScriptRoot 'launcher.js') '--prepare' $profile.id
	if (0 -ne $LASTEXITCODE) {
		throw "Profile preparation failed for $($profile.id) ($LASTEXITCODE)."
	}
}
foreach ($profile in $config.profiles) {
	if ('A0' -eq $profile.id -or $false -eq $profile.enabled) {
		continue
	}
	$baseName = if ($profile.shortcutName) { $profile.shortcutName } else { "$($profile.id).O" }
	$shortcutPath = Join-Path $desktopPath ($baseName + '.lnk')
	Save-UnicodeShortcut `
		-ShortcutPath $shortcutPath `
		-TargetPath $wscriptPath `
		-Arguments ('"' + $launchScript + '" ' + $profile.id) `
		-WorkingDirectory $PSScriptRoot `
		-Description "OpenCode $($profile.id) $dash $($profile.email); Chrome $($profile.chromeShortcut); isolated account" `
		-IconLocation ((Join-Path $PSScriptRoot ($baseName + '.ico')) + ',0')
	Write-Output $shortcutPath
}
