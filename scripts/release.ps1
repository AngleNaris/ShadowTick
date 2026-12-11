<#
.SYNOPSIS
    ShadowTick (ShadowLrc) 统一双轨发布入口（独立安装器 + THE SHADOW Manager 三包分发）。
.DESCRIPTION
    遵循 THE SHADOW 全家桶统一打包规范：
      -Target standalone : 产出 NSIS 独立安装程序 ShadowTick-Setup-<ver>.exe（可选 -OfflineBundle 追加离线模型包）+ SHA256SUMS.txt
      -Target manager    : 产出 app + 2 分卷 ai-runtime + ffmpeg 三包及 .report.json（含跨包探针校验）
      -Target all        : 同时产出 standalone 与 manager（默认）
#>
[CmdletBinding()]
param(
    [ValidateSet('standalone', 'manager', 'all')]
    [string]$Target = 'all',

    [string]$OutDir,
    [string]$ManagerOutDir,
    [string]$ShadowPackExe,
    [string]$SidecarExe,
    [string]$FfmpegExe,
    [switch]$OfflineBundle,
    [switch]$AppOnly,
    [switch]$SkipBuild,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))

$pkgJson = Get-Content -LiteralPath (Join-Path $RepoRoot 'package.json') -Raw | ConvertFrom-Json
$Version = $pkgJson.version
if ([string]::IsNullOrWhiteSpace($Version)) {
    throw '无法从 package.json 读取版本号'
}

if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $OutDir = Join-Path $RepoRoot "dist-release\v$Version"
} else {
    $OutDir = [System.IO.Path]::GetFullPath($OutDir)
}

$StandaloneOut = Join-Path $OutDir 'standalone'
$ManagerOut = Join-Path $OutDir 'manager'

if ([string]::IsNullOrWhiteSpace($ShadowPackExe)) {
    $candidates = @(
        $env:SHADOW_PACK_EXE,
        (Join-Path (Split-Path -Parent $RepoRoot) 'shadowstarter\src-tauri\target\release\shadow-pack.exe'),
        'C:\_MY_WORK\shadowstarter\src-tauri\target\release\shadow-pack.exe'
    ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
    $ShadowPackExe = ($candidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1)
}

if ([string]::IsNullOrWhiteSpace($SidecarExe)) {
    if ($AppOnly -and $Target -ne 'standalone' -and -not $DryRun) { throw 'AppOnly 请指定保留的 -SidecarExe 及其相邻清单' }
    $SidecarExe = Join-Path $RepoRoot 'build\ai-sidecar\shadowtick-ai.exe'
}

if ([string]::IsNullOrWhiteSpace($FfmpegExe)) {
    $ffCandidates = @(
        (Join-Path $RepoRoot 'build\ffmpeg\ffmpeg.exe'),
        'C:\_MY_WORK\shadowencoder\ffmpeg\win\ffmpeg.exe',
        (Get-Command ffmpeg.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue)
    ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
    $FfmpegExe = ($ffCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1)
}

function Write-Sha256Sums([string]$Directory) {
    $files = Get-ChildItem -LiteralPath $Directory -File | Where-Object { $_.Name -ne 'SHA256SUMS.txt' } | Sort-Object Name
    $lines = foreach ($f in $files) {
        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $f.FullName).Hash.ToLowerInvariant()
        "$hash *$($f.Name)"
    }
    [System.IO.File]::WriteAllLines(
        (Join-Path $Directory 'SHA256SUMS.txt'),
        [string[]]$lines,
        [System.Text.UTF8Encoding]::new($false)
    )
}

Write-Host "[shadowtick] version=$Version target=$Target out=$OutDir skipBuild=$SkipBuild dryRun=$DryRun"

if ($DryRun) {
    if ($Target -in @('standalone', 'all')) {
        Write-Host "[DryRun] standalone -> npm run build + electron-builder --win nsis -> $StandaloneOut\ShadowTick-Setup-$Version.exe"
        if ($OfflineBundle) {
            Write-Host "[DryRun] standalone -> scripts/build-offline-release.ps1 -> $StandaloneOut\ShadowTick-$Version-offline-win-x64.zip"
        }
    }
    if ($Target -in @('manager', 'all')) {
        Write-Host "[DryRun] manager    -> scripts/package-manager.ps1 (appOnly=$AppOnly) -> $ManagerOut (shadow-pack=$ShadowPackExe, sidecar=$SidecarExe, ffmpeg=$FfmpegExe)"
        if ($ManagerOutDir) { Write-Host "[DryRun] sync       -> $ManagerOutDir" }
    }
    exit 0
}

if ($Target -in @('standalone', 'all')) {
    if ([string]::IsNullOrWhiteSpace($SidecarExe) -or -not (Test-Path -LiteralPath $SidecarExe -PathType Leaf)) {
        throw '缺少 build/ai-sidecar/shadowtick-ai.exe，请先运行 npm run ai:bundle'
    }
    Push-Location $RepoRoot
    try {
        if (-not $SkipBuild) {
            & npm run build
            if ($LASTEXITCODE -ne 0) { throw "npm run build 失败 (exit=$LASTEXITCODE)" }
        }
        $localSidecar = Join-Path $RepoRoot 'build\ai-sidecar\shadowtick-ai.exe'
        if (-not (Test-Path -LiteralPath $localSidecar -PathType Leaf)) {
            throw "独立安装器需要仓库内存在 build\ai-sidecar\shadowtick-ai.exe（在主仓库运行或先 npm run ai:bundle）"
        }
        & node (Join-Path $PSScriptRoot 'ai-artifact.cjs') verify $localSidecar
        if ($LASTEXITCODE -ne 0) { throw '独立安装器的 AI 引擎清单校验失败' }
        & node (Join-Path $PSScriptRoot '..\desktop\runtime-check.cjs') $localSidecar $FfmpegExe
        if ($LASTEXITCODE -ne 0) { throw '独立安装器的 AI 引擎自检失败，请检查 FFmpeg 并重建 ai:bundle' }
        if ($OfflineBundle) {
            & (Join-Path $PSScriptRoot 'build-offline-release.ps1')
            if ($LASTEXITCODE -ne 0) { throw "build-offline-release.ps1 失败 (exit=$LASTEXITCODE)" }
        } else {
            & (Join-Path $RepoRoot 'node_modules\.bin\electron-builder.cmd') --win nsis
            if ($LASTEXITCODE -ne 0) { throw "electron-builder --win nsis 失败 (exit=$LASTEXITCODE)" }
        }
    } finally {
        Pop-Location
    }

    $setupExe = Join-Path $RepoRoot "release\ShadowTick-Setup-$Version.exe"
    if (-not (Test-Path -LiteralPath $setupExe -PathType Leaf)) {
        throw "未找到独立安装程序: $setupExe"
    }
    New-Item -ItemType Directory -Force -Path $StandaloneOut | Out-Null
    Copy-Item -LiteralPath $setupExe -Destination (Join-Path $StandaloneOut (Split-Path -Leaf $setupExe)) -Force

    if ($OfflineBundle) {
        $offlineZip = Join-Path $RepoRoot "release\ShadowTick-$Version-offline-win-x64.zip"
        if (Test-Path -LiteralPath $offlineZip -PathType Leaf) {
            Copy-Item -LiteralPath $offlineZip -Destination (Join-Path $StandaloneOut (Split-Path -Leaf $offlineZip)) -Force
        }
    }
    Write-Sha256Sums -Directory $StandaloneOut
    Write-Host "[shadowtick] standalone OK -> $StandaloneOut"
}

if ($Target -in @('manager', 'all')) {
    if ([string]::IsNullOrWhiteSpace($ShadowPackExe) -or -not (Test-Path -LiteralPath $ShadowPackExe -PathType Leaf)) {
        throw '找不到 shadow-pack.exe，请先在 shadowstarter 运行 scripts/release.ps1 -Target tools'
    }
    New-Item -ItemType Directory -Force -Path $ManagerOut | Out-Null
    $mgrArgs = @{
        OutDir = $ManagerOut
        ShadowPackExe = $ShadowPackExe
        SidecarExe = $SidecarExe
        FfmpegExe = $FfmpegExe
    }
    if ($AppOnly) { $mgrArgs['AppOnly'] = $true }
    & (Join-Path $PSScriptRoot 'package-manager.ps1') @mgrArgs
    if ($LASTEXITCODE -ne 0) { throw "package-manager.ps1 失败 (exit=$LASTEXITCODE)" }
    Write-Host "[shadowtick] manager OK -> $ManagerOut"

    if (-not [string]::IsNullOrWhiteSpace($ManagerOutDir)) {
        $syncDir = [System.IO.Path]::GetFullPath($ManagerOutDir)
        if ($syncDir -ne [System.IO.Path]::GetFullPath($ManagerOut)) {
            New-Item -ItemType Directory -Force -Path $syncDir | Out-Null
            Get-ChildItem -LiteralPath $ManagerOut -File | Where-Object {
                $_.Name -like "shadowtick-$Version-*"
            } | ForEach-Object {
                Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $syncDir $_.Name) -Force
            }
            Write-Host "[shadowtick] manager synced -> $syncDir"
        }
    }
}
