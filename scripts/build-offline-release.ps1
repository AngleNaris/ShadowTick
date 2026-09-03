$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = $package.version
$releaseRoot = [System.IO.Path]::GetFullPath((Join-Path $root 'release'))
$bundleName = "ShadowTick-$version-offline"
$bundleDir = [System.IO.Path]::GetFullPath((Join-Path $releaseRoot $bundleName))
$archivePath = [System.IO.Path]::GetFullPath((Join-Path $releaseRoot "$bundleName-win-x64.zip"))
$installerName = "ShadowTick-Setup-$version.exe"
$installerPath = Join-Path $releaseRoot $installerName
$modelRoot = Join-Path $root 'build\ai-models'
$electronBuilder = Join-Path $root 'node_modules\.bin\electron-builder.cmd'
$sevenZip = Join-Path $root 'node_modules\electron-winstaller\vendor\7z.exe'

$requiredModels = @(
    'separator\download_checks.json',
    'separator\Kim_Vocal_2.onnx',
    'separator\mdx_model_data.json',
    'separator\vr_model_data.json',
    'sofa\config.yaml',
    'sofa\model.onnx',
    'whisper-large-v3-turbo\config.json',
    'whisper-large-v3-turbo\model.bin',
    'whisper-large-v3-turbo\preprocessor_config.json',
    'whisper-large-v3-turbo\tokenizer.json',
    'whisper-large-v3-turbo\vocabulary.json'
)

function Assert-ReleaseChildPath {
    param([Parameter(Mandatory = $true)][string] $Path)

    $prefix = $releaseRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
    if (-not $Path.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to modify a path outside the release directory: $Path"
    }
}

function Get-Sha256 {
    param([Parameter(Mandatory = $true)][string] $Path)

    $stream = [System.IO.File]::OpenRead($Path)
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        return [System.BitConverter]::ToString(
            $sha256.ComputeHash($stream)
        ).Replace('-', '')
    }
    finally {
        $sha256.Dispose()
        $stream.Dispose()
    }
}

if (-not (Test-Path -LiteralPath $electronBuilder -PathType Leaf)) {
    throw 'electron-builder is missing. Run npm install first.'
}
if (-not (Test-Path -LiteralPath $sevenZip -PathType Leaf)) {
    throw '7-Zip is missing from node_modules.'
}
foreach ($relativePath in $requiredModels) {
    if (-not (Test-Path -LiteralPath (Join-Path $modelRoot $relativePath) -PathType Leaf)) {
        throw "Offline AI model is missing: $relativePath"
    }
}

& $electronBuilder --win nsis
if ($LASTEXITCODE -ne 0) {
    throw "Electron installer build failed with exit code $LASTEXITCODE"
}
if (-not (Test-Path -LiteralPath $installerPath -PathType Leaf)) {
    throw "Electron installer was not created: $installerPath"
}

New-Item -ItemType Directory -Force -Path $releaseRoot | Out-Null
Assert-ReleaseChildPath -Path $bundleDir
Assert-ReleaseChildPath -Path $archivePath
if (Test-Path -LiteralPath $bundleDir) {
    Remove-Item -LiteralPath $bundleDir -Recurse -Force
}
if (Test-Path -LiteralPath $archivePath) {
    Remove-Item -LiteralPath $archivePath -Force
}

New-Item -ItemType Directory -Force -Path $bundleDir | Out-Null
Copy-Item -LiteralPath $installerPath -Destination (Join-Path $bundleDir $installerName)

$bundleModelRoot = Join-Path $bundleDir 'ai-models'
foreach ($relativePath in $requiredModels) {
    $source = Join-Path $modelRoot $relativePath
    $destination = Join-Path $bundleModelRoot $relativePath
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
    Copy-Item -LiteralPath $source -Destination $destination
}

$manifestEntries = @(
    [pscustomobject]@{
        Path = $installerName
        FullPath = Join-Path $bundleDir $installerName
    }
)
$manifestEntries += $requiredModels | ForEach-Object {
    [pscustomobject]@{
        Path = "ai-models\$_"
        FullPath = Join-Path $bundleModelRoot $_
    }
}
$manifest = $manifestEntries | ForEach-Object {
    "$(Get-Sha256 -Path $_.FullPath) *$($_.Path)"
}
[System.IO.File]::WriteAllLines(
    (Join-Path $bundleDir 'SHA256SUMS.txt'),
    $manifest,
    [System.Text.UTF8Encoding]::new($false)
)

Push-Location $releaseRoot
try {
    & $sevenZip a '-tzip' '-mx=0' $archivePath $bundleName
    if ($LASTEXITCODE -ne 0) {
        throw "Offline release archive failed with exit code $LASTEXITCODE"
    }
}
finally {
    Pop-Location
}

Write-Host "Offline release created: $archivePath"
