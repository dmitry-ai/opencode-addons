# 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
# "Implement Multi-Account support for OpenCode profile A6": https://github.com/dmitry-ai/opencode-addons/issues/2
# 2026-12-13 "Prevent Multi-Account installer from dirtying Git working tree": https://github.com/dmitry-ai/opencode-addons/issues/17
param([switch]$RebuildIcons)
$ErrorActionPreference = 'Stop'
# 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
function Assert-CanonicalInstallRoot {
	param(
		[Parameter(Mandatory = $true)][string]$ScriptRoot
	)
	$resolved = [System.IO.Path]::GetFullPath($ScriptRoot)
	if (Test-Path -LiteralPath $resolved) {
		$item = Get-Item -LiteralPath $resolved -Force -ErrorAction SilentlyContinue
		if ($item -and $item.LinkTarget) {
			$resolved = [System.IO.Path]::GetFullPath($item.LinkTarget)
		}
	}
	$norm = $resolved -replace '\\', '/'
	$worktreeMarker = '/' + [char]0xA616 + '/data/worktrees/'
	if ($norm.ToLowerInvariant().Contains($worktreeMarker.ToLowerInvariant())) {
		throw "Refusing to run install.ps1 from a linked worktree ($resolved). Run install.ps1 only from canonical main."
	}
	$cur = $resolved
	while ($cur) {
		$gitEntry = Join-Path $cur '.git'
		if (Test-Path -LiteralPath $gitEntry -PathType Leaf) {
			throw "Refusing to run install.ps1 from a linked git worktree ($resolved). Run install.ps1 only from canonical main."
		}
		if (Test-Path -LiteralPath $gitEntry -PathType Container) {
			break
		}
		$parent = Split-Path -Parent $cur
		if (-not $parent -or $parent -eq $cur) {
			break
		}
		$cur = $parent
	}
}
# 2026-12-13 "Prevent Multi-Account installer from dirtying Git working tree": https://github.com/dmitry-ai/opencode-addons/issues/17
function Get-ProfileIconSourceFiles {
	param(
		[Parameter(Mandatory = $true)][string]$DesktopPath,
		[Parameter(Mandatory = $true)][object[]]$SecondaryProfiles
	)
	$sources = [System.Collections.Generic.List[string]]::new()
	$asarPath = Join-Path $env:LOCALAPPDATA 'Programs/ai.opencode.desktop/resources/app.asar'
	if (Test-Path -LiteralPath $asarPath) {
		$sources.Add($asarPath)
	}
	$shell = New-Object -ComObject WScript.Shell
	foreach ($profile in $SecondaryProfiles) {
		$lnkPath = Join-Path $DesktopPath ($profile.chromeShortcut + '.lnk')
		if (Test-Path -LiteralPath $lnkPath) {
			$iconPath = ($shell.CreateShortcut($lnkPath).IconLocation -replace ',-?\d+$', '').Trim('"')
			if ($iconPath -and (Test-Path -LiteralPath $iconPath)) {
				$sources.Add($iconPath)
			}
		}
	}
	return $sources.ToArray()
}
# 2026-12-12 "Atomically replace busy WindowIdentity.exe during Multi-Account installation": https://github.com/dmitry-ai/opencode-addons/issues/12
function Invoke-WindowIdentityBuild {
	param(
		[Parameter(Mandatory = $true)][string]$SourceFile,
		[Parameter(Mandatory = $true)][string]$TargetPath,
		[string]$CompilerPath = (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe')
	)
	$targetDir = Split-Path -Parent $TargetPath
	$targetName = Split-Path -Leaf $TargetPath
	foreach ($stale in Get-ChildItem -LiteralPath $targetDir -Filter ($targetName + '.old*') -File -ErrorAction SilentlyContinue) {
		Remove-Item -LiteralPath $stale.FullName -Force -ErrorAction SilentlyContinue
	}
	$nonce = [Guid]::NewGuid().ToString('N').Substring(0, 8)
	$tempOutput = Join-Path $targetDir ($targetName + '.tmp.' + $PID + '.' + $nonce + '.exe')
	try {
		& $CompilerPath /nologo /platform:x64 /optimize+ /target:winexe "/out:$tempOutput" $SourceFile
		if (0 -ne $LASTEXITCODE) {
			throw "WindowIdentity compilation failed ($LASTEXITCODE)."
		}
		if (Test-Path -LiteralPath $TargetPath) {
			try {
				[System.IO.File]::Delete($TargetPath)
			}
			catch {
				$stamp = Get-Date -Format 'yyyyMMddHHmmssfff'
				$backupPath = Join-Path $targetDir ($targetName + '.old.' + $stamp + '-' + $PID)
				[System.IO.File]::Move($TargetPath, $backupPath)
			}
		}
		[System.IO.File]::Move($tempOutput, $TargetPath)
	}
	finally {
		if (Test-Path -LiteralPath $tempOutput) {
			Remove-Item -LiteralPath $tempOutput -Force -ErrorAction SilentlyContinue
		}
	}
}
# 2026-12-13 "Prevent Multi-Account installer from dirtying Git working tree": https://github.com/dmitry-ai/opencode-addons/issues/17
function Test-ProfileIconsUpToDate {
	param(
		[Parameter(Mandatory = $true)][string]$OutputDir,
		[string[]]$BaseNames = @(),
		[string[]]$SourceFiles = @(),
		[switch]$RebuildIcons
	)
	$r = -not $RebuildIcons
	if ($r -and 0 -lt $BaseNames.Count) {
		$newestSource = [DateTime]::MinValue
		foreach ($src in $SourceFiles) {
			if ($src -and (Test-Path -LiteralPath $src -PathType Leaf)) {
				$ts = (Get-Item -LiteralPath $src).LastWriteTimeUtc
				if ($ts -gt $newestSource) {
					$newestSource = $ts
				}
			}
		}
		foreach ($baseName in $BaseNames) {
			foreach ($ext in @('.ico', '.png')) {
				$outFile = Join-Path $OutputDir ($baseName + $ext)
				if (-not (Test-Path -LiteralPath $outFile -PathType Leaf)) {
					$r = $false
					break
				}
				if ((Get-Item -LiteralPath $outFile).LastWriteTimeUtc -lt $newestSource) {
					$r = $false
					break
				}
			}
			if (-not $r) {
				break
			}
		}
	}
	return $r
}
if ('.' -ne $MyInvocation.InvocationName) {
	# 2026-12-12 "Harden OpenCode installer worktree safety and lifecycle hook activation": https://github.com/dmitry-ai/opencode-addons/issues/14
	Assert-CanonicalInstallRoot -ScriptRoot $PSScriptRoot
	. (Join-Path $PSScriptRoot 'shortcut.ps1')
	$desktopPath = [Environment]::GetFolderPath('Desktop')
	if (-not $desktopPath) {
		$desktopPath = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders').Desktop
	}
	$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'profiles.json') -Raw -Encoding UTF8 | ConvertFrom-Json
	# 2026-12-13 "Prevent Multi-Account installer from dirtying Git working tree": https://github.com/dmitry-ai/opencode-addons/issues/17
	$secondaryProfiles = @($config.profiles | Where-Object { 'A0' -ne $_.id -and $false -ne $_.enabled })
	$iconBaseNames = @($secondaryProfiles | ForEach-Object { if ($_.shortcutName) { $_.shortcutName } else { "$($_.id).O" } })
	if (0 -lt $iconBaseNames.Count) {
		$iconSources = Get-ProfileIconSourceFiles -DesktopPath $desktopPath -SecondaryProfiles $secondaryProfiles
		if (-not (Test-ProfileIconsUpToDate -OutputDir $PSScriptRoot -BaseNames $iconBaseNames -SourceFiles $iconSources -RebuildIcons:$RebuildIcons)) {
			& (Join-Path $PSScriptRoot 'build-icon.ps1') | Out-Null
		}
	}
	Invoke-WindowIdentityBuild -SourceFile (Join-Path $PSScriptRoot 'WindowIdentity.cs') -TargetPath (Join-Path $PSScriptRoot 'WindowIdentity.exe')
	$wscriptPath = Join-Path $env:SystemRoot 'System32/wscript.exe'
	$launchScript = Join-Path $PSScriptRoot 'launch.vbs'
	$dash = [char]0x2014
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
}
