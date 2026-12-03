param(
    [string]$OutDir = "C:\_MY_WORK\shadowstarter\dist-catalog",
    [string]$ShadowPackExe = "C:\_MY_WORK\shadowstarter\src-tauri\target\release\shadow-pack.exe",
    [string]$SidecarExe = "C:\_MY_WORK\ShadowLrc\build\ai-sidecar\shadowtick-ai.exe",
    [string]$FfmpegExe = "C:\_MY_WORK\shadowencoder\ffmpeg\win\ffmpeg.exe",
    [switch]$AppOnly
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

if (-not (Test-Path $ShadowPackExe)) { throw "找不到 shadow-pack.exe: $ShadowPackExe" }
if (-not (Test-Path $SidecarExe)) { throw "找不到 shadowtick-ai.exe: $SidecarExe" }
if (-not (Test-Path $FfmpegExe)) { throw "找不到 ffmpeg.exe: $FfmpegExe" }

$pkgJson = Get-Content (Join-Path $RepoRoot "package.json") -Raw | ConvertFrom-Json
$Version = $pkgJson.version
$GitCommit = (git -C $RepoRoot rev-parse HEAD 2>$null)
if ([string]::IsNullOrWhiteSpace($GitCommit)) { $GitCommit = "local" }

# Ensure node_modules exists (reuse main checkout junction in worktree to avoid redundant npm install)
$NmPath = Join-Path $RepoRoot "node_modules"
$MainNm = "C:\_MY_WORK\ShadowLrc\node_modules"
$CreatedJunction = $false
if (-not (Test-Path $NmPath) -and (Test-Path $MainNm)) {
    cmd /c mklink /J "`"$NmPath`"" "`"$MainNm`"" | Out-Null
    $CreatedJunction = $true
}

$StageRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("shadowtick-mgr-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $StageRoot | Out-Null
$EbOut = Join-Path $StageRoot "eb-out"
$EbConf = Join-Path $StageRoot "eb-manager.json"

try {
    Push-Location $RepoRoot
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }

        # Build unpacked Electron shell WITHOUT bundling the 1.65 GB shadowtick-ai.exe inside app package
        $cfg = @{
            appId = "com.shadowtick.desktop"
            productName = "ShadowTick"
            asar = $true
            directories = @{ output = $EbOut }
            files = @("dist/**/*", "desktop/**/*", "package.json")
            extraResources = @(
                @{ from = "desktop/shared-ai.cjs"; to = "shared-ai.cjs" }
                @{ from = "ai-sidecar"; to = "ai-source"; filter = @("shadowtick_ai/**/*.py","vendor/SOFA/**/*","!**/__pycache__/**") }
                @{ from = "build/agent/shadowtick-cli.mjs"; to = "shadowtick-cli.mjs" }
                @{ from = "scripts/shadowtick-cli.cmd"; to = "shadowtick-cli.cmd" }
                @{ from = "build/icon.ico"; to = "app-icon.ico" }
            )
            win = @{ target = @("dir"); icon = "build/icon.ico" }
        }
        $cfg | ConvertTo-Json -Depth 6 | Set-Content -Path $EbConf -Encoding UTF8

        & (Join-Path $NmPath ".bin\electron-builder.cmd") --win dir --config $EbConf
        if ($LASTEXITCODE -ne 0) { throw "electron-builder --win dir failed" }
    } finally {
        Pop-Location
    }

    $Unpacked = Join-Path $EbOut "win-unpacked"
    if (-not (Test-Path (Join-Path $Unpacked "ShadowTick.exe"))) {
        throw "未找到 electron-builder 产出的 ShadowTick.exe"
    }

    # Prepare 3 clean immutable packages: app, ai-runtime, ffmpeg
    $AppStage = Join-Path $StageRoot "pkg-app"
    $AiStage = Join-Path $StageRoot "pkg-ai"
    $FfStage = Join-Path $StageRoot "pkg-ff"
    New-Item -ItemType Directory -Force -Path (Join-Path $AppStage "app"), (Join-Path $AiStage "ai-runtime"), (Join-Path $FfStage "ffmpeg") | Out-Null

    Copy-Item -Path (Join-Path $Unpacked "*") -Destination (Join-Path $AppStage "app") -Recurse -Force
    $LicSrc = Join-Path $RepoRoot "LICENSE"
    if (Test-Path $LicSrc) {
        Copy-Item $LicSrc (Join-Path $AppStage "app\LICENSE") -Force
        Copy-Item $LicSrc (Join-Path $AiStage "ai-runtime\LICENSE") -Force
        Copy-Item $LicSrc (Join-Path $FfStage "ffmpeg\LICENSE") -Force
    } else {
        $licText = "ShadowTick v$Version`nThird-party notices included in distribution."
        Set-Content -Path (Join-Path $AppStage "app\LICENSE") -Value $licText -Encoding UTF8
        Set-Content -Path (Join-Path $AiStage "ai-runtime\LICENSE") -Value $licText -Encoding UTF8
        Set-Content -Path (Join-Path $FfStage "ffmpeg\LICENSE") -Value $licText -Encoding UTF8
    }

    Copy-Item $SidecarExe (Join-Path $AiStage "ai-runtime\shadowtick-ai.exe") -Force
    Copy-Item $FfmpegExe (Join-Path $FfStage "ffmpeg\ffmpeg.exe") -Force

    # Verify real headless probe across the 3 split staged packages!
    $ProbeFile = Join-Path $StageRoot "probe-report.json"
    $env:SHADOW_MANAGED_PRODUCT_ID = "shadowtick"
    $env:SHADOWTICK_AI_EXECUTABLE = (Join-Path $AiStage "ai-runtime\shadowtick-ai.exe")
    $env:SHADOWTICK_FFMPEG = (Join-Path $FfStage "ffmpeg\ffmpeg.exe")
    $env:SHADOW_PROBE_REPORT_FILE = $ProbeFile
    $proc = Start-Process -FilePath (Join-Path $AppStage "app\ShadowTick.exe") -ArgumentList @("--shadow-self-test", "--json") -WorkingDirectory (Join-Path $AppStage "app") -NoNewWindow -Wait -PassThru
    $probeExit = $proc.ExitCode
    Remove-Item Env:SHADOW_MANAGED_PRODUCT_ID, Env:SHADOWTICK_AI_EXECUTABLE, Env:SHADOWTICK_FFMPEG, Env:SHADOW_PROBE_REPORT_FILE -ErrorAction SilentlyContinue
    if ($probeExit -ne 0) {
        throw "ShadowTick 无界面自检失败 ($probeExit)"
    }
    $rawReport = if (Test-Path $ProbeFile) { Get-Content $ProbeFile -Raw } else { "" }
    $parsedReport = $rawReport | ConvertFrom-Json
    if (-not $parsedReport.ok -or $parsedReport.productId -ne "shadowtick" -or $parsedReport.version -ne $Version) {
        throw "ShadowTick 探针 JSON 校验失败: $rawReport"
    }
    Write-Host "[shadowtick] staged self-test OK: $($rawReport.Trim())"

    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    & $ShadowPackExe pack --product shadowtick --version $Version --package app --label "字幕编辑器" --input $AppStage --license "app/LICENSE" --commit $GitCommit --out $OutDir
    if ($LASTEXITCODE -ne 0) { throw "pack shadowtick app failed" }

    if (-not $AppOnly) {
        # Use --store for PyInstaller onefile exe (already compressed) + 1400 MiB split parts!
        & $ShadowPackExe pack --product shadowtick --version $Version --package ai-runtime --label "本地 AI 对齐引擎（必选）" --input $AiStage --license "ai-runtime/LICENSE" --commit $GitCommit --split-mb 1400 --store --out $OutDir
        if ($LASTEXITCODE -ne 0) { throw "pack shadowtick ai-runtime failed" }

        & $ShadowPackExe pack --product shadowtick --version $Version --package ffmpeg --label "媒体解码组件（必选）" --input $FfStage --license "ffmpeg/LICENSE" --commit $GitCommit --out $OutDir
        if ($LASTEXITCODE -ne 0) { throw "pack shadowtick ffmpeg failed" }
    }
} finally {
    if ($CreatedJunction -and (Test-Path $NmPath)) {
        cmd /c rmdir "`"$NmPath`"" | Out-Null
    }
    if (Test-Path $StageRoot) { Remove-Item -Recurse -Force $StageRoot }
}
