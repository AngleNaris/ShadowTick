$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$buildRoot = Join-Path $root 'build'
$downloadRoot = Join-Path $buildRoot 'downloads'
$toolRoot = Join-Path $buildRoot 'tools'
$runtimeRoot = Join-Path $buildRoot 'cuda-runtime'
$archive = Join-Path $downloadRoot 'cuBLAS.and.cuDNN_CUDA12_win_v3.7z'
$sevenZip = Join-Path $toolRoot '7zr.exe'
$archiveUrl = 'https://github.com/Purfview/whisper-standalone-win/releases/download/libs/cuBLAS.and.cuDNN_CUDA12_win_v3.7z'
$sevenZipUrl = 'https://www.7-zip.org/a/7zr.exe'
$archiveSha256 = 'EC00119DBEEC2ADFF661302883BECD004028784031A4547EA1749E7683FFB67F'
$sevenZipSha256 = '56B8CC9F4971CEF253644FAFE54063ED7FDCA551D4DEE0F8C6BAA81B855ACD72'
$requiredLibraries = @(
    'cublas64_12.dll',
    'cublasLt64_12.dll',
    'cudnn64_9.dll',
    'cudnn_adv64_9.dll',
    'cudnn_cnn64_9.dll',
    'cudnn_engines_precompiled64_9.dll',
    'cudnn_engines_runtime_compiled64_9.dll',
    'cudnn_graph64_9.dll',
    'cudnn_heuristic64_9.dll',
    'cudnn_ops64_9.dll'
)

function Test-FileHash {
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path,
        [Parameter(Mandatory = $true)]
        [string] $Expected
    )

    if (-not (Test-Path -LiteralPath $Path)) {
        return $false
    }
    return (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash -eq $Expected
}

$runtimeReady = $true
foreach ($library in $requiredLibraries) {
    $libraryPath = Join-Path $runtimeRoot $library
    if (-not (Test-Path -LiteralPath $libraryPath)) {
        $runtimeReady = $false
        break
    }
}
if ($runtimeReady) {
    Write-Host "CUDA runtime is ready: $runtimeRoot"
    exit 0
}

if (Test-Path -LiteralPath $runtimeRoot) {
    $existing = @(Get-ChildItem -LiteralPath $runtimeRoot -Force)
    if ($existing.Count -gt 0) {
        throw "CUDA runtime directory is incomplete: $runtimeRoot"
    }
} else {
    New-Item -ItemType Directory -Path $runtimeRoot | Out-Null
}
New-Item -ItemType Directory -Force -Path $downloadRoot, $toolRoot | Out-Null

if (-not (Test-FileHash -Path $archive -Expected $archiveSha256)) {
    & curl.exe -L --fail --retry 3 --output $archive $archiveUrl
    if ($LASTEXITCODE -ne 0) {
        throw "CUDA runtime download failed with exit code $LASTEXITCODE"
    }
}
if (-not (Test-FileHash -Path $archive -Expected $archiveSha256)) {
    throw 'CUDA runtime archive checksum mismatch.'
}

if (-not (Test-FileHash -Path $sevenZip -Expected $sevenZipSha256)) {
    & curl.exe -L --fail --retry 3 --output $sevenZip $sevenZipUrl
    if ($LASTEXITCODE -ne 0) {
        throw "7-Zip download failed with exit code $LASTEXITCODE"
    }
}
if (-not (Test-FileHash -Path $sevenZip -Expected $sevenZipSha256)) {
    throw '7-Zip checksum mismatch.'
}

& $sevenZip x $archive "-o${runtimeRoot}" -y
if ($LASTEXITCODE -ne 0) {
    throw "CUDA runtime extraction failed with exit code $LASTEXITCODE"
}

foreach ($library in $requiredLibraries) {
    $libraryPath = Join-Path $runtimeRoot $library
    if (-not (Test-Path -LiteralPath $libraryPath)) {
        throw "CUDA runtime extraction is incomplete: $library"
    }
}

Write-Host "CUDA runtime is ready: $runtimeRoot"
