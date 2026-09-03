$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$python = Join-Path $root '.ai-runtime\Scripts\python.exe'
$modelRoot = Join-Path $root 'build\ai-models'
$whisperRoot = Join-Path $modelRoot 'whisper-large-v3-turbo'
$separatorRoot = Join-Path $modelRoot 'separator'

if (-not (Test-Path -LiteralPath $python)) {
    throw 'AI runtime is missing. Run npm run ai:setup first.'
}

New-Item -ItemType Directory -Force -Path $whisperRoot, $separatorRoot | Out-Null

$whisperFiles = @{
    'config.json' = 'B0253EA6C0D3BEA6B1E19E91A02ACFD3B53F4467362EFCB5A3E6B16C9B3A9B7E'
    'model.bin' = 'E76620F83D5F5B69EFD3D87E3DC180C1BD21DF9FBEBACFD4335E5E1EFCC018DA'
    'preprocessor_config.json' = '7CCC62C6F2765AF1F3B46C00C9B5894426835A05021C8B9C01EECB6DFB542711'
    'tokenizer.json' = '297B13372AC43916285644FB9687ADD3CC62EE2A1ADB60DA3DC25CC94C1871FD'
    'vocabulary.json' = 'C69260F2AB26D659B7C398F9A2B2B48ED0DF16C3B47D7326782FD9CBA71690C1'
}

$separatorFiles = @{
    'Kim_Vocal_2.onnx' = @(
        'CE74EF3B6A6024CE44211A07BE9CF8BC6D87728CC852A68AB34EB8E58CDE9C8B',
        'https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx'
    )
    'download_checks.json' = @(
        'D3622E1FA19C161D3CF704927711B453D593A3F1EB0F2E0838C3136907935151',
        'https://raw.githubusercontent.com/TRvlvr/application_data/main/filelists/download_checks.json'
    )
    'mdx_model_data.json' = @(
        '1ACA8F9BCC57233BC714029663A9EC2345D9C7721F91E5E08F46392A879C6A9A',
        'https://raw.githubusercontent.com/TRvlvr/application_data/main/mdx_model_data/model_data_new.json'
    )
    'vr_model_data.json' = @(
        '6A2021B9AA355C10F845B68C73944D47BD9E1FDF37B8A584B14CE8F88B09BB2F',
        'https://raw.githubusercontent.com/TRvlvr/application_data/main/vr_model_data/model_data_new.json'
    )
}

function Test-ModelFile {
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path,
        [Parameter(Mandatory = $true)]
        [string] $ExpectedHash
    )

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        return $false
    }
    $stream = [System.IO.File]::OpenRead($Path)
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        $actualHash = [System.BitConverter]::ToString(
            $sha256.ComputeHash($stream)
        ).Replace('-', '')
        return $actualHash -eq $ExpectedHash
    }
    finally {
        $sha256.Dispose()
        $stream.Dispose()
    }
}

$whisperReady = $true
foreach ($entry in $whisperFiles.GetEnumerator()) {
    if (-not (Test-ModelFile -Path (Join-Path $whisperRoot $entry.Key) -ExpectedHash $entry.Value)) {
        $whisperReady = $false
        break
    }
}

if (-not $whisperReady) {
    $downloadScript = @'
from faster_whisper.utils import download_model
import sys

download_model("large-v3-turbo", output_dir=sys.argv[1])
'@
    $downloadScriptPath = [System.IO.Path]::GetTempFileName()
    try {
        [System.IO.File]::WriteAllText(
            $downloadScriptPath,
            $downloadScript,
            [System.Text.UTF8Encoding]::new($false)
        )
        & $python $downloadScriptPath $whisperRoot
        if ($LASTEXITCODE -ne 0) {
            throw "Whisper model preparation failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        Remove-Item -LiteralPath $downloadScriptPath -Force -ErrorAction SilentlyContinue
    }
}

foreach ($entry in $whisperFiles.GetEnumerator()) {
    $modelPath = Join-Path $whisperRoot $entry.Key
    if (-not (Test-ModelFile -Path $modelPath -ExpectedHash $entry.Value)) {
        throw "Whisper model checksum mismatch: $($entry.Key)"
    }
}

$separatorCacheRoots = @(
    'C:\tmp\audio-separator-models',
    (Join-Path ([System.IO.Path]::GetTempPath()) 'audio-separator-models')
) | Select-Object -Unique

foreach ($entry in $separatorFiles.GetEnumerator()) {
    $name = $entry.Key
    $expectedHash = $entry.Value[0]
    $url = $entry.Value[1]
    $destination = Join-Path $separatorRoot $name
    if (Test-ModelFile -Path $destination -ExpectedHash $expectedHash) {
        continue
    }

    $copied = $false
    foreach ($cacheRoot in $separatorCacheRoots) {
        $candidate = Join-Path $cacheRoot $name
        if (Test-ModelFile -Path $candidate -ExpectedHash $expectedHash) {
            Copy-Item -LiteralPath $candidate -Destination $destination -Force
            $copied = $true
            break
        }
    }

    if (-not $copied) {
        & curl.exe -L --fail --retry 3 --output $destination $url
        if ($LASTEXITCODE -ne 0) {
            throw "Separator model download failed with exit code $LASTEXITCODE"
        }
    }

    if (-not (Test-ModelFile -Path $destination -ExpectedHash $expectedHash)) {
        throw "Separator model checksum mismatch: $name"
    }
}

Write-Host "Offline AI models are ready: $modelRoot"
