$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runtime = Join-Path $root '.ai-runtime'
$sidecar = Join-Path $root 'ai-sidecar'
$python = Join-Path $runtime 'Scripts\python.exe'

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    throw 'uv is required to create the isolated AI Python runtime.'
}

if (-not (Test-Path -LiteralPath $python)) {
    uv venv $runtime --python 3.11
}

uv pip install --python $python -e "${sidecar}[sofa,bundle]"

& $python (Join-Path $PSScriptRoot 'prepare-pronunciation.py')
if ($LASTEXITCODE -ne 0) { throw 'Pronunciation assets setup failed' }

$sofaRoot = Join-Path $sidecar 'vendor\SOFA'
if (-not (Test-Path -LiteralPath $sofaRoot)) {
    New-Item -ItemType Directory -Force -Path (Split-Path $sofaRoot) | Out-Null
    git clone --depth 1 https://github.com/qiuqiao/SOFA.git $sofaRoot
}

$sofaGit = Join-Path $sofaRoot '.git'
if (Test-Path -LiteralPath $sofaGit) {
    Get-ChildItem -LiteralPath $sofaGit -Recurse -Force |
        ForEach-Object { $_.Attributes = [System.IO.FileAttributes]::Normal }
    [System.IO.Directory]::Delete($sofaGit, $true)
}

Write-Host ''
Write-Host 'ShadowTick AI runtime installed.'
Write-Host 'Windows uses DirectML vocal separation and bundled CUDA 12 libraries for NVIDIA Whisper acceleration.'
Write-Host 'Run npm run ai:models to prepare the bundled offline AI models.'
Write-Host 'Set SHADOWTICK_SOFA_ONNX to enable SOFA refinement.'
