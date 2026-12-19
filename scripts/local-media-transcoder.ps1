<#
.SYNOPSIS
  KK Phone Rental — $0-Cost Local Windows FFmpeg 4K-to-1080p Auto-Transcoder
  Compatible with Google Drive for Desktop local sync folders.

.DESCRIPTION
  Recursively scans -WatchDir for 4K .mp4 / .mov concert videos (ignoring _1080p/
  folders and .tmp.mp4 files) that do not yet have a matching _1080p\<basename>_1080p.mp4.
  - Probes each file with ffprobe to detect 10-bit / HDR / BT.2020 color space and
    applies HDR-to-SDR tone mapping only when needed.
  - Auto-detects NVIDIA GPU (h264_nvenc -cq 19) and falls back cleanly to CPU
    libx264 (-crf 19 -preset medium).
  - Scales with scale=1920:1080 (flags=lanczos), yuv420p, -c:a copy, -movflags +faststart.
  - Writes to a .tmp.mp4 file first and renames atomically only on exit code 0 so
    Google Drive for Desktop never syncs partial or corrupt files.

.EXAMPLE
  .\scripts\local-media-transcoder.ps1 -WatchDir "G:\My Drive\A Customer"

.EXAMPLE
  .\scripts\local-media-transcoder.ps1 -WatchDir "G:\My Drive\A Customer" -Loop -PollIntervalSeconds 30
#>

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateNotNullOrEmpty()]
  [string]$WatchDir,

  [switch]$Loop,

  [ValidateRange(5, 3600)]
  [int]$PollIntervalSeconds = 30,

  [ValidateSet('auto', 'nvenc', 'x264')]
  [string]$Encoder = 'auto',

  [int]$MinSourceHeight = 0,

  [string]$FfmpegPath = 'ffmpeg',

  [string]$FfprobePath = 'ffprobe',

  [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Log {
  param(
    [string]$Message,
    [ValidateSet('INFO', 'WARN', 'ERROR', 'OK')]
    [string]$Level = 'INFO'
  )
  $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  Write-Host "[$stamp] [$Level] $Message"
}

function Assert-ToolAvailable {
  param([string]$ToolName)
  $cmd = Get-Command -Name $ToolName -ErrorAction SilentlyContinue
  if (-not $cmd) {
    throw "Required tool '$ToolName' was not found in PATH. Install FFmpeg (e.g. winget install Gyan.FFmpeg) and retry."
  }
}

function Test-FfmpegFilterAvailable {
  param([string]$FilterName)
  try {
    $output = & $FfmpegPath -hide_banner -filters 2>$null
    return [bool]($output | Select-String -Pattern "\b$([regex]::Escape($FilterName))\b" -Quiet)
  } catch {
    return $false
  }
}

function Test-NvencAvailable {
  try {
    $encOut = & $FfmpegPath -hide_banner -encoders 2>$null
    if (-not ($encOut | Select-String -Pattern '\bh264_nvenc\b' -Quiet)) {
      return $false
    }
    & $FfmpegPath -hide_banner -loglevel error -f lavfi -i 'color=c=black:s=256x256:d=0.1' -c:v h264_nvenc -f null - 2>$null | Out-Null
    return ($LASTEXITCODE -eq 0)
  } catch {
    return $false
  }
}

function Resolve-VideoEncoder {
  param([string]$Requested)
  if ($Requested -eq 'x264') {
    return 'libx264'
  }
  if ($Requested -eq 'nvenc') {
    if (Test-NvencAvailable) {
      return 'h264_nvenc'
    }
    Write-Log -Level 'WARN' -Message 'h264_nvenc requested but unavailable on this GPU/driver; falling back to libx264.'
    return 'libx264'
  }
  if (Test-NvencAvailable) {
    return 'h264_nvenc'
  }
  return 'libx264'
}

function Test-PathInside1080pDir {
  param([string]$FullPath)
  $parts = $FullPath -split '[\\/]'
  foreach ($part in $parts) {
    if ($part -ieq '_1080p') {
      return $true
    }
  }
  return $false
}

function Test-FileLocked {
  param([string]$FilePath)
  $stream = $null
  try {
    $stream = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    return $false
  } catch {
    return $true
  } finally {
    if ($null -ne $stream) {
      $stream.Dispose()
    }
  }
}

function Get-VideoStreamProbe {
  param([string]$FilePath)
  $jsonRaw = & $FfprobePath -v error -select_streams v:0 -show_entries 'stream=width,height,pix_fmt,color_space,color_transfer,color_primaries' -of json -- $FilePath 2>$null
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace(($jsonRaw -join ''))) {
    return $null
  }
  $parsed = ($jsonRaw -join "`n") | ConvertFrom-Json
  if (-not $parsed -or -not $parsed.streams -or $parsed.streams.Count -lt 1) {
    return $null
  }
  $s = $parsed.streams[0]
  $pixFmt = if ($s.PSObject.Properties['pix_fmt'] -and $s.pix_fmt) { [string]$s.pix_fmt } else { '' }
  $colorSpace = if ($s.PSObject.Properties['color_space'] -and $s.color_space) { [string]$s.color_space } else { '' }
  $colorTransfer = if ($s.PSObject.Properties['color_transfer'] -and $s.color_transfer) { [string]$s.color_transfer } else { '' }
  $colorPrimaries = if ($s.PSObject.Properties['color_primaries'] -and $s.color_primaries) { [string]$s.color_primaries } else { '' }
  $width = if ($s.PSObject.Properties['width'] -and $s.width) { [int]$s.width } else { 0 }
  $height = if ($s.PSObject.Properties['height'] -and $s.height) { [int]$s.height } else { 0 }

  $hasHdrColor = (
    ($colorTransfer -match '^(smpte2084|arib-std-b67)$') -or
    ($colorPrimaries -ieq 'bt2020') -or
    ($colorSpace -match '^bt2020')
  )
  $is10Bit = ($pixFmt -match '(10le|10be|p010|yuv420p10|yuv422p10|yuv444p10)')
  $isHdr = ($hasHdrColor -or $is10Bit)

  return [PSCustomObject]@{
    Width          = $width
    Height         = $height
    PixFmt         = $pixFmt
    ColorSpace     = $colorSpace
    ColorTransfer  = $colorTransfer
    ColorPrimaries = $colorPrimaries
    HasHdrColor    = [bool]$hasHdrColor
    Is10Bit        = [bool]$is10Bit
    IsHdrOr10Bit   = [bool]$isHdr
  }
}

function Build-VideoFilterGraph {
  param(
    [psobject]$Probe,
    [bool]$HasZscale,
    [bool]$HasTonemap
  )
  # Preserve orientation cleanly while targeting 1920x1080 with lanczos and even yuv420p dimensions.
  $scaleChain = 'scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p'
  if ($null -eq $Probe -or -not $Probe.HasHdrColor) {
    return $scaleChain
  }
  if ($HasZscale -and $HasTonemap) {
    # Provide explicit zscale input color tags so streams with partial/unknown container metadata never fail with code 3074.
    $tin = if ($Probe.ColorTransfer -ieq 'arib-std-b67') { 'arib-std-b67' } else { 'smpte2084' }
    $pin = if ($Probe.ColorPrimaries -ieq 'bt2020') { 'bt2020' } else { 'bt2020' }
    $min = if ($Probe.ColorSpace -ieq 'bt2020c') { 'bt2020c' } else { 'bt2020nc' }
    return "zscale=tin=${tin}:pin=${pin}:min=${min}:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,$scaleChain"
  }
  return $scaleChain
}

function Invoke-TranscodeFile {
  param(
    [System.IO.FileInfo]$SourceFile,
    [string]$SelectedEncoder,
    [bool]$HasZscale,
    [bool]$HasTonemap
  )
  $parentDir = $SourceFile.DirectoryName
  $outDir = Join-Path -Path $parentDir -ChildPath '_1080p'
  $baseName = [System.IO.Path]::GetFileNameWithoutExtension($SourceFile.Name)
  $finalPath = Join-Path -Path $outDir -ChildPath ("{0}_1080p.mp4" -f $baseName)
  $tmpPath = Join-Path -Path $outDir -ChildPath ("{0}_1080p.tmp.mp4" -f $baseName)

  if (Test-Path -LiteralPath $finalPath) {
    return 'SKIPPED_EXISTS'
  }
  if (Test-FileLocked -FilePath $SourceFile.FullName) {
    Write-Log -Level 'WARN' -Message "Skipping locked/syncing file: $($SourceFile.FullName)"
    return 'SKIPPED_LOCKED'
  }

  $probe = Get-VideoStreamProbe -FilePath $SourceFile.FullName
  if ($null -eq $probe) {
    Write-Log -Level 'WARN' -Message "ffprobe could not read video stream; skipping: $($SourceFile.FullName)"
    return 'SKIPPED_UNREADABLE'
  }

  $longEdge = [Math]::Max($probe.Width, $probe.Height)
  if ($MinSourceHeight -gt 0 -and $longEdge -gt 0 -and $longEdge -lt $MinSourceHeight) {
    return 'SKIPPED_LOW_RES'
  }

  $vf = Build-VideoFilterGraph -Probe $probe -HasZscale $HasZscale -HasTonemap $HasTonemap

  $ffArgs = [System.Collections.Generic.List[string]]::new()
  $ffArgs.Add('-hide_banner')
  $ffArgs.Add('-loglevel')
  $ffArgs.Add('warning')
  $ffArgs.Add('-stats')
  $ffArgs.Add('-y')
  $ffArgs.Add('-i')
  $ffArgs.Add($SourceFile.FullName)
  $ffArgs.Add('-map')
  $ffArgs.Add('0:v:0')
  $ffArgs.Add('-map')
  $ffArgs.Add('0:a?')
  $ffArgs.Add('-vf')
  $ffArgs.Add($vf)

  if ($SelectedEncoder -eq 'h264_nvenc') {
    $ffArgs.Add('-c:v')
    $ffArgs.Add('h264_nvenc')
    $ffArgs.Add('-rc')
    $ffArgs.Add('vbr')
    $ffArgs.Add('-cq')
    $ffArgs.Add('19')
    $ffArgs.Add('-preset')
    $ffArgs.Add('p5')
  } else {
    $ffArgs.Add('-c:v')
    $ffArgs.Add('libx264')
    $ffArgs.Add('-crf')
    $ffArgs.Add('19')
    $ffArgs.Add('-preset')
    $ffArgs.Add('medium')
  }

  $ffArgs.Add('-pix_fmt')
  $ffArgs.Add('yuv420p')
  if ($probe.HasHdrColor) {
    $ffArgs.Add('-color_primaries')
    $ffArgs.Add('bt709')
    $ffArgs.Add('-color_trc')
    $ffArgs.Add('bt709')
    $ffArgs.Add('-colorspace')
    $ffArgs.Add('bt709')
  }
  $ffArgs.Add('-c:a')
  $ffArgs.Add('copy')
  $ffArgs.Add('-movflags')
  $ffArgs.Add('+faststart')
  $ffArgs.Add($tmpPath)

  $hdrTag = if ($probe.HasHdrColor) {
    "HDR ($($probe.ColorTransfer)/$($probe.ColorPrimaries)/$($probe.PixFmt))"
  } elseif ($probe.Is10Bit) {
    "10-bit SDR ($($probe.PixFmt))"
  } else {
    'SDR'
  }
  Write-Log -Level 'INFO' -Message "Transcoding [$SelectedEncoder | $hdrTag | $($probe.Width)x$($probe.Height)]: $($SourceFile.FullName) -> $finalPath"

  if ($DryRun) {
    Write-Log -Level 'INFO' -Message "[DryRun] $FfmpegPath $($ffArgs -join ' ')"
    return 'DRY_RUN'
  }

  if (-not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
  }
  if (Test-Path -LiteralPath $tmpPath) {
    Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
  }

  & $FfmpegPath @ffArgs
  $exitCode = $LASTEXITCODE

  if ($exitCode -ne 0) {
    Write-Log -Level 'ERROR' -Message "FFmpeg failed (exit $exitCode) for $($SourceFile.Name). Removing temporary file."
    if (Test-Path -LiteralPath $tmpPath) {
      Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
    }
    return 'FAILED'
  }

  if (-not (Test-Path -LiteralPath $tmpPath)) {
    Write-Log -Level 'ERROR' -Message "Expected temporary output missing after exit 0: $tmpPath"
    return 'FAILED'
  }

  $tmpInfo = Get-Item -LiteralPath $tmpPath
  if ($tmpInfo.Length -le 0) {
    Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
    Write-Log -Level 'ERROR' -Message "Temporary output was 0 bytes; deleted: $tmpPath"
    return 'FAILED'
  }

  # Atomic rename after exit 0 so Google Drive for Desktop never syncs a partial file.
  Move-Item -LiteralPath $tmpPath -Destination $finalPath -Force
  $mbOrig = [Math]::Round($SourceFile.Length / 1MB, 1)
  $mbOut = [Math]::Round($tmpInfo.Length / 1MB, 1)
  Write-Log -Level 'OK' -Message "Completed: $finalPath (${mbOrig} MB -> ${mbOut} MB)"
  return 'TRANSCODED'
}

function Invoke-ScanPass {
  param(
    [string]$RootDir,
    [string]$SelectedEncoder,
    [bool]$HasZscale,
    [bool]$HasTonemap
  )
  $candidates = Get-ChildItem -LiteralPath $RootDir -Recurse -File -ErrorAction SilentlyContinue | Where-Object {
    $ext = $_.Extension.ToLowerInvariant()
    ($ext -eq '.mp4' -or $ext -eq '.mov') -and
    (-not (Test-PathInside1080pDir -FullPath $_.FullName)) -and
    (-not ($_.Name -imatch '\.tmp\.mp4$')) -and
    (-not ($_.BaseName -imatch '_1080p$'))
  }

  $stats = @{
    Transcoded = 0
    Skipped    = 0
    Failed     = 0
    DryRun     = 0
  }

  foreach ($file in $candidates) {
    $result = Invoke-TranscodeFile -SourceFile $file -SelectedEncoder $SelectedEncoder -HasZscale $HasZscale -HasTonemap $HasTonemap
    switch ($result) {
      'TRANSCODED' { $stats.Transcoded++ }
      'DRY_RUN'    { $stats.DryRun++ }
      'FAILED'     { $stats.Failed++ }
      default      { $stats.Skipped++ }
    }
  }

  Write-Log -Level 'INFO' -Message "Pass summary: transcoded=$($stats.Transcoded), skipped=$($stats.Skipped), dryRun=$($stats.DryRun), failed=$($stats.Failed)"
  return $stats
}

# --- Entrypoint ---
if (-not (Test-Path -LiteralPath $WatchDir -PathType Container)) {
  throw "WatchDir does not exist or is not a directory: $WatchDir"
}

$resolvedWatchDir = (Resolve-Path -LiteralPath $WatchDir).Path
Assert-ToolAvailable -ToolName $FfmpegPath
Assert-ToolAvailable -ToolName $FfprobePath

$selectedEncoder = Resolve-VideoEncoder -Requested $Encoder
$hasZscale = Test-FfmpegFilterAvailable -FilterName 'zscale'
$hasTonemap = Test-FfmpegFilterAvailable -FilterName 'tonemap'

Write-Log -Level 'INFO' -Message "KK Phone Rental Local Media Transcoder started | WatchDir=$resolvedWatchDir | Encoder=$selectedEncoder | HDRToneMap=$($hasZscale -and $hasTonemap) | Loop=$Loop"

do {
  Invoke-ScanPass -RootDir $resolvedWatchDir -SelectedEncoder $selectedEncoder -HasZscale $hasZscale -HasTonemap $hasTonemap | Out-Null
  if ($Loop) {
    Start-Sleep -Seconds $PollIntervalSeconds
  }
} while ($Loop)
