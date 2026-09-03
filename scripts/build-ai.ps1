$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runtime = Join-Path $root '.ai-runtime'
$python = Join-Path $runtime 'Scripts\python.exe'
$sidecar = Join-Path $root 'ai-sidecar'
$sofaRoot = Join-Path $sidecar 'vendor\SOFA'
$output = Join-Path $root 'build\ai-sidecar'
$work = Join-Path $root 'build\pyinstaller'
$cudaRuntime = Join-Path $root 'build\cuda-runtime'
$requiredCudaLibraries = @(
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

if (-not (Test-Path -LiteralPath $python)) {
    throw 'AI runtime is missing. Run npm run ai:setup first.'
}

foreach ($library in $requiredCudaLibraries) {
    $libraryPath = Join-Path $cudaRuntime $library
    if (-not (Test-Path -LiteralPath $libraryPath)) {
        throw 'CUDA runtime is incomplete. Run npm run ai:cuda-runtime first.'
    }
}

& $python -m PyInstaller `
    --noconfirm `
    --clean `
    --onefile `
    --name shadowtick-ai `
    --distpath $output `
    --workpath $work `
    --specpath $work `
    --paths $sofaRoot `
    --add-data "${sofaRoot};SOFA" `
    --add-binary "${cudaRuntime}\*.dll;." `
    --collect-submodules modules `
    --collect-all audio_separator `
    --collect-all ctranslate2 `
    --collect-all faster_whisper `
    --collect-all lightning `
    --collect-all pykakasi `
    --hidden-import export_onnx `
    --collect-all socksio `
    --collect-all torch_directml `
    (Join-Path $sidecar 'run.py')

Write-Host "AI sidecar created: $output"
