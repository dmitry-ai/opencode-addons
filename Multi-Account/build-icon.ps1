# 2026-12-12 Dmitrii Fediuk https://github.com/dmitrii-fediuk
# "Implement Multi-Account support for OpenCode profile A6": https://github.com/dmitry-ai/opencode-addons/issues/2
param([string]$ProfileId = '')
$ErrorActionPreference = 'Stop'
# 2026-12-24 "Support OpenCode 2.6.7 Rune runtime and isolated profile launch in Multi-Account": https://github.com/dmitry-ai/opencode-addons/issues/21
function Get-OpenCodeBaseImage {
	param(
		[string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs/ai.opencode.desktop')
	)
	Add-Type -AssemblyName System.Drawing
	$pngPath = Join-Path $InstallDir 'notification-icon.png'
	if (Test-Path -LiteralPath $pngPath -PathType Leaf) {
		$bytes = [IO.File]::ReadAllBytes($pngPath)
		$stream = New-Object IO.MemoryStream (, $bytes)
		$raw = $null
		try {
			$raw = [Drawing.Image]::FromStream($stream)
			return [Drawing.Bitmap]::new($raw)
		}
		finally {
			if ($null -ne $raw) {
				$raw.Dispose()
			}
			$stream.Dispose()
		}
	}
	$archivePath = Join-Path $InstallDir 'resources/app.asar'
	$archive = [IO.File]::ReadAllBytes($archivePath)
	$headerSize = [BitConverter]::ToUInt32($archive, 4)
	$jsonSize = [BitConverter]::ToUInt32($archive, 12)
	$header = [Text.Encoding]::UTF8.GetString($archive, 16, $jsonSize) | ConvertFrom-Json
	$entry = $header.files.resources.files.icons.files.'icon.png'
	if (-not $entry -or $entry.unpacked) {
		throw 'The installed OpenCode icon was not found in ASAR'
	}
	$offset = 8 + $headerSize + [long]$entry.offset
	if (0 -gt $offset -or ($offset + $entry.size) -gt $archive.Length) {
		throw 'Invalid ASAR icon bounds'
	}
	$stream = New-Object IO.MemoryStream
	$raw = $null
	try {
		$stream.Write($archive, $offset, $entry.size)
		$stream.Position = 0
		$raw = [Drawing.Image]::FromStream($stream)
		return [Drawing.Bitmap]::new($raw)
	}
	finally {
		if ($null -ne $raw) {
			$raw.Dispose()
		}
		$stream.Dispose()
	}
}
if ('.' -ne $MyInvocation.InvocationName) {
	Add-Type -AssemblyName System.Drawing
	$desktopPath = [Environment]::GetFolderPath('Desktop')
	if (-not $desktopPath) {
		$desktopPath = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders').Desktop
	}
	$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'profiles.json') -Raw -Encoding UTF8 | ConvertFrom-Json
	$profiles = @($config.profiles | Where-Object { 'A0' -ne $_.id -and $false -ne $_.enabled -and (-not $ProfileId -or $ProfileId -eq $_.id) })
	if (0 -eq $profiles.Count) {
		throw 'No matching secondary profiles in profiles.json'
	}
	$shell = New-Object -ComObject WScript.Shell
	$appImage = $null
	try {
		$appImage = Get-OpenCodeBaseImage
		$sizes = @(16, 24, 32, 48, 64, 128, 256)
		foreach ($profile in $profiles) {
			$shortcut = $shell.CreateShortcut((Join-Path $desktopPath ($profile.chromeShortcut + '.lnk')))
			$profileIconPath = ($shortcut.IconLocation -replace ',-?\d+$', '').Trim('"')
			if (-not (Test-Path -LiteralPath $profileIconPath)) {
				throw "Chrome $($profile.chromeShortcut) icon is missing: $profileIconPath"
			}
			$baseName = if ($profile.shortcutName) { $profile.shortcutName } else { "$($profile.id).O" }
			$profileIcon = $null
			$profileBitmap = $null
			$canvas = $null
			$graphics = $null
			$badge = $null
			$badgeGraphics = $null
			$brush = $null
			try {
				$profileIcon = [Drawing.Icon]::new($profileIconPath, 256, 256)
				$profileBitmap = $profileIcon.ToBitmap()
				$canvas = [Drawing.Bitmap]::new(256, 256, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
				$graphics = [Drawing.Graphics]::FromImage($canvas)
				$graphics.Clear([Drawing.Color]::Transparent)
				$graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
				$graphics.CompositingQuality = [Drawing.Drawing2D.CompositingQuality]::HighQuality
				$graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
				$graphics.DrawImage($appImage, [Drawing.Rectangle]::new(0, 0, 256, 256))
				$badge = [Drawing.Bitmap]::new(128, 128, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
				$badgeGraphics = [Drawing.Graphics]::FromImage($badge)
				$badgeGraphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
				$badgeGraphics.DrawImage($profileBitmap, [Drawing.Rectangle]::new(0, 0, 128, 128), [Drawing.Rectangle]::new($profileBitmap.Width / 2, $profileBitmap.Height / 2, $profileBitmap.Width / 2, $profileBitmap.Height / 2), [Drawing.GraphicsUnit]::Pixel)
				$brush = [Drawing.TextureBrush]::new($badge, [Drawing.Drawing2D.WrapMode]::Clamp)
				$brush.TranslateTransform(128, 128)
				$graphics.FillEllipse($brush, 128, 128, 128, 128)
				$canvas.Save((Join-Path $PSScriptRoot ($baseName + '.png')), [Drawing.Imaging.ImageFormat]::Png)
				$frames = @()
				foreach ($size in $sizes) {
					$frame = [Drawing.Bitmap]::new($size, $size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
					$frameGraphics = [Drawing.Graphics]::FromImage($frame)
					$memory = New-Object IO.MemoryStream
					try {
						$frameGraphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
						$frameGraphics.CompositingQuality = [Drawing.Drawing2D.CompositingQuality]::HighQuality
						$frameGraphics.DrawImage($canvas, [Drawing.Rectangle]::new(0, 0, $size, $size))
						$frame.Save($memory, [Drawing.Imaging.ImageFormat]::Png)
						$frames += ,$memory.ToArray()
					}
					finally {
						$memory.Dispose()
						$frameGraphics.Dispose()
						$frame.Dispose()
					}
				}
				$icoPath = Join-Path $PSScriptRoot ($baseName + '.ico')
				$output = [IO.File]::Create($icoPath)
				$writer = [IO.BinaryWriter]::new($output)
				try {
					$writer.Write([uint16]0)
					$writer.Write([uint16]1)
					$writer.Write([uint16]$sizes.Count)
					$position = 6 + 16 * $sizes.Count
					for ($index = 0; $index -lt $sizes.Count; $index++) {
						$dimension = if (256 -eq $sizes[$index]) { 0 } else { $sizes[$index] }
						$writer.Write([byte]$dimension)
						$writer.Write([byte]$dimension)
						$writer.Write([byte]0)
						$writer.Write([byte]0)
						$writer.Write([uint16]1)
						$writer.Write([uint16]32)
						$writer.Write([uint32]$frames[$index].Length)
						$writer.Write([uint32]$position)
						$position += $frames[$index].Length
					}
					foreach ($bytes in $frames) {
						$writer.Write([byte[]]$bytes)
					}
				}
				finally {
					$writer.Dispose()
					$output.Dispose()
				}
				Write-Output $icoPath
			}
			finally {
				foreach ($resource in @($brush, $badgeGraphics, $badge, $graphics, $canvas, $profileBitmap, $profileIcon)) {
					if ($null -ne $resource) {
						$resource.Dispose()
					}
				}
			}
		}
	}
	finally {
		if ($null -ne $appImage) {
			$appImage.Dispose()
		}
	}
}
