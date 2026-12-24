# 2026-12-24 Dmitrii Fediuk https://github.com/dmitrii-fediuk
# 2026-12-24 "Automate OpenCode Multi-Instance update workflow": https://github.com/dmitry-ai/opencode-addons/issues/24
param([switch]$Check, [switch]$Force, [switch]$Json, [switch]$NoPause)
$ErrorActionPreference = 'Stop'
$exitStatus = 1
try {
	$nodePath = 'C:\tools\nodejs\node.exe'
	if (-not (Test-Path -LiteralPath $nodePath)) {
		$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
	}
	$argumentsList = @((Join-Path $PSScriptRoot 'update.js'))
	if ($Check) {
		$argumentsList += '--check'
	}
	if ($Force) {
		$argumentsList += '--force'
	}
	if ($Json) {
		$argumentsList += '--json'
	}
	& $nodePath @argumentsList
	$exitStatus = $LASTEXITCODE
}
catch {
	Write-Host $_.Exception.Message -ForegroundColor Red
}
if (-not $NoPause) {
	[void](Read-Host 'Press Enter to close this window')
}
exit $exitStatus