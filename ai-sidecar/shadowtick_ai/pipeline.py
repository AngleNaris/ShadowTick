from __future__ import annotations

import ctypes
import json
import logging
import os
import subprocess
import sys
import tempfile
import threading
from importlib import metadata
from pathlib import Path
from typing import Callable

from .ffmpeg import _resolve_ffmpeg
from .matching import (
    TimedWord,
    backfill_unmatched_intervals,
    find_trusted_anchors,
    sanitize_monotonic_alignments,
)
from .phonetics import detect_dominant_script
from .sofa import refine_with_sofa


Emitter = Callable[[dict], None]
CPU_SEPARATOR_MODEL = "Kim_Vocal_2.onnx"


def _progress(
    emit: Emitter,
    request_id: str,
    progress: int,
    message: str,
) -> None:
    emit(
        {
            "type": "progress",
            "requestId": request_id,
            "progress": progress,
            "message": message,
        }
    )


def _resolve_separator_runtime() -> tuple[str, str]:
    configured = os.environ.get("SHADOWTICK_SEPARATOR_DEVICE", "").lower()
    if configured == "cpu":
        return "cpu", "CPU"

    try:
        import torch

        if configured in {"", "cuda"} and torch.cuda.is_available():
            return "cuda", "CUDA GPU"
    except Exception:
        pass

    if os.name == "nt" and configured in {"", "directml", "dml"}:
        try:
            import torch_directml

            torch_directml.device()
            return "directml", "DirectML GPU"
        except Exception:
            pass

    return "cpu", "CPU"


def _run_separator(
    media_path: Path,
    output_dir: Path,
    model_filename: str,
    use_directml: bool,
    ffmpeg: str,
) -> Path:
    from audio_separator.separator import Separator
    from pydub import AudioSegment

    class BoundSeparator(Separator):
        def check_ffmpeg_installed(self) -> None:
            # The sidecar already checked this executable. The default check uses PATH again.
            self.logger.info("Using ShadowTick FFmpeg: %s", ffmpeg)

    separator_options: dict[str, object] = {
        "log_level": logging.WARNING,
        "output_dir": str(output_dir),
        "output_format": "WAV",
        "output_single_stem": "Vocals",
        "use_directml": use_directml,
    }
    configured_model_dir = os.environ.get("SHADOWTICK_SEPARATOR_MODEL_DIR")
    if configured_model_dir:
        model_dir = Path(configured_model_dir)
        if not model_dir.is_dir():
            raise RuntimeError(f"离线人声分离模型目录不存在：{model_dir}")
        separator_options["model_file_dir"] = str(model_dir)

    original_converter = AudioSegment.converter
    AudioSegment.converter = ffmpeg
    try:
        separator = BoundSeparator(**separator_options)
        separator.load_model(model_filename=model_filename)
        outputs = separator.separate(str(media_path))
    finally:
        AudioSegment.converter = original_converter
    candidates = [
        output_dir / output
        for output in outputs
        if "vocal" in Path(output).name.lower()
    ]
    if not candidates:
        candidates = [output_dir / output for output in outputs]
    vocal_path = next((path for path in candidates if path.is_file()), None)
    if vocal_path is None:
        raise RuntimeError("分离器没有生成可用的人声文件")
    return vocal_path


def _separate_vocals(
    media_path: Path,
    output_dir: Path,
    separator_runtime: str,
    ffmpeg: str,
) -> tuple[Path, list[str], str]:
    warnings: list[str] = []
    configured_model = os.environ.get("SHADOWTICK_SEPARATOR_MODEL")
    primary_model = configured_model or CPU_SEPARATOR_MODEL
    use_directml = separator_runtime == "directml"
    try:
        return (
            _run_separator(
                media_path,
                output_dir,
                primary_model,
                use_directml,
                ffmpeg,
            ),
            warnings,
            primary_model,
        )
    except Exception as error:
        if separator_runtime == "directml" and not configured_model:
            warnings.append(
                f"DirectML 人声分离失败，已改用 CPU 快速模型：{error}"
            )
            try:
                return (
                    _run_separator(
                        media_path,
                        output_dir,
                        CPU_SEPARATOR_MODEL,
                        False,
                        ffmpeg,
                    ),
                    warnings,
                    CPU_SEPARATOR_MODEL,
                )
            except Exception as cpu_error:
                error = cpu_error
        if os.environ.get("SHADOWTICK_REQUIRE_SEPARATOR") == "1":
            raise
        warnings.append(f"人声分离失败，已降级使用原始混音：{error}")
        return media_path, warnings, "原始混音"


def _normalize_audio(
    ffmpeg: str,
    source: Path,
    destination: Path,
) -> None:
    subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(source),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(destination),
        ],
        check=True,
    )


def _probe_ctranslate2_cuda() -> tuple[bool, str]:
    import ctranslate2

    try:
        if ctranslate2.get_cuda_device_count() <= 0:
            return False, "CTranslate2 未检测到 CUDA 设备"
    except Exception as error:
        return False, f"CUDA 设备探测失败：{error}"

    if os.name == "nt":
        missing: list[str] = []
        for library in ("cublas64_12.dll", "cudnn64_9.dll"):
            try:
                ctypes.WinDLL(library)
            except OSError:
                missing.append(library)
        if missing:
            return False, f"缺少 CUDA 识别运行库：{', '.join(missing)}"

    try:
        supported = ctranslate2.get_supported_compute_types("cuda")
    except Exception as error:
        return False, f"CUDA 计算能力探测失败：{error}"
    if "float16" not in supported:
        return False, "当前 CUDA 设备不支持 float16 识别"
    return True, "CUDA 运行库与 float16 计算能力可用"


def _resolve_whisper_runtimes() -> tuple[list[tuple[str, str, str]], str]:
    configured_device = os.environ.get("SHADOWTICK_WHISPER_DEVICE", "").lower()
    configured_compute_type = os.environ.get("SHADOWTICK_WHISPER_COMPUTE_TYPE")
    default_model = os.environ.get(
        "SHADOWTICK_WHISPER_MODEL",
        "large-v3-turbo",
    )
    cpu_model = os.environ.get("SHADOWTICK_WHISPER_CPU_MODEL", default_model)
    allow_cpu_fallback = (
        os.environ.get("SHADOWTICK_WHISPER_DISABLE_CPU_FALLBACK") != "1"
    )

    if configured_device == "cpu":
        return [
            ("cpu", configured_compute_type or "int8", cpu_model)
        ], "已指定 CPU 识别"

    cuda_ready, cuda_reason = _probe_ctranslate2_cuda()
    if configured_device == "cuda" and not cuda_ready and not allow_cpu_fallback:
        raise RuntimeError(cuda_reason)

    runtimes: list[tuple[str, str, str]] = []
    if cuda_ready and configured_device in {"", "cuda"}:
        runtimes.append(
            ("cuda", configured_compute_type or "float16", default_model)
        )
    if allow_cpu_fallback or not runtimes:
        runtimes.append(("cpu", "int8", cpu_model))
    return runtimes, cuda_reason


def runtime_diagnostics() -> dict:
    details: dict[str, object] = {
        "python": sys.version.split()[0],
        "platform": sys.platform,
        "frozen": bool(getattr(sys, "frozen", False)),
        "proxyEnvironment": [
            name
            for name in (
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "ALL_PROXY",
                "http_proxy",
                "https_proxy",
                "all_proxy",
            )
            if os.environ.get(name)
        ],
    }
    for package in ("httpx", "socksio", "huggingface-hub"):
        try:
            details[package] = metadata.version(package)
        except metadata.PackageNotFoundError:
            details[package] = None
    whisper_model = Path(os.environ.get("SHADOWTICK_WHISPER_MODEL", ""))
    separator_model_dir = Path(
        os.environ.get("SHADOWTICK_SEPARATOR_MODEL_DIR", "")
    )
    details["offlineModels"] = {
        "whisperReady": whisper_model.is_dir()
        and (whisper_model / "model.bin").is_file(),
        "separatorReady": separator_model_dir.is_dir()
        and (separator_model_dir / CPU_SEPARATOR_MODEL).is_file(),
    }
    try:
        import ctranslate2

        details["ctranslate2"] = ctranslate2.__version__
        details["cudaDeviceCount"] = ctranslate2.get_cuda_device_count()
        cuda_ready, cuda_reason = _probe_ctranslate2_cuda()
        details["cudaReady"] = cuda_ready
        details["cudaProbe"] = cuda_reason
    except Exception as error:
        details["cudaReady"] = False
        details["cudaProbe"] = str(error)
    try:
        import torch

        details["torch"] = torch.__version__
        details["torchCuda"] = torch.version.cuda
        details["torchCudaAvailable"] = torch.cuda.is_available()
    except Exception as error:
        details["torchProbe"] = str(error)
    try:
        import torch_directml

        details["directmlDevice"] = str(torch_directml.device())
    except Exception as error:
        details["directmlProbe"] = str(error)
    return details


def _transcribe_words(
    audio_path: Path,
    device: str,
    compute_type: str,
    model_name: str,
    progress_callback: Callable[[float], None] | None = None,
    *,
    language: str | None = None,
    initial_prompt: str | None = None,
) -> list[TimedWord]:
    from faster_whisper import WhisperModel

    model = WhisperModel(
        model_name,
        device=device,
        compute_type=compute_type,
        cpu_threads=max(1, min(os.cpu_count() or 1, 10)),
    )
    segments, info = model.transcribe(
        str(audio_path),
        language=language,
        beam_size=5,
        word_timestamps=True,
        vad_filter=False,
        condition_on_previous_text=False,
        initial_prompt=initial_prompt,
    )
    words: list[TimedWord] = []
    duration = max(float(getattr(info, "duration", 0.0) or 0.0), 0.001)
    last_reported_ratio = 0.0
    for segment in segments:
        for word in segment.words or []:
            if word.start is None or word.end is None:
                continue
            words.append(
                TimedWord(
                    text=word.word,
                    start=float(word.start),
                    end=float(word.end),
                    probability=float(getattr(word, "probability", 1.0) or 0.0),
                )
            )
        if progress_callback and segment.end is not None:
            ratio = max(0.0, min(1.0, float(segment.end) / duration))
            if ratio - last_reported_ratio >= 0.015 or ratio >= 0.995:
                progress_callback(ratio)
                last_reported_ratio = ratio
    return words


def _worker_command() -> list[str]:
    if getattr(sys, "frozen", False):
        return [sys.executable, "--whisper-worker"]
    return [sys.executable, "-m", "shadowtick_ai", "--whisper-worker"]


def _transcribe_words_in_worker(
    audio_path: Path,
    device: str,
    compute_type: str,
    model_name: str,
    progress_callback: Callable[[float], None] | None = None,
    *,
    language: str | None = None,
    initial_prompt: str | None = None,
) -> list[TimedWord]:
    creation_flags = (
        subprocess.CREATE_NO_WINDOW
        if os.name == "nt" and hasattr(subprocess, "CREATE_NO_WINDOW")
        else 0
    )
    process = subprocess.Popen(
        _worker_command(),
        cwd=str(Path(sys.executable).parent if getattr(sys, "frozen", False) else Path.cwd()),
        env={
            **os.environ,
            "PYTHONUTF8": "1",
            "PYTHONUNBUFFERED": "1",
        },
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=creation_flags,
    )
    if process.stdin is None or process.stdout is None or process.stderr is None:
        process.kill()
        raise RuntimeError("无法建立歌声识别 worker 通道")

    stderr_chunks: list[str] = []

    def collect_stderr() -> None:
        for chunk in process.stderr:
            stderr_chunks.append(chunk)
            if sum(map(len, stderr_chunks)) > 12_000:
                stderr_chunks[:] = ["".join(stderr_chunks)[-12_000:]]

    stderr_thread = threading.Thread(target=collect_stderr, daemon=True)
    stderr_thread.start()
    process.stdin.write(
        json.dumps(
            {
                "audioPath": str(audio_path),
                "device": device,
                "computeType": compute_type,
                "modelName": model_name,
                "language": language,
                "initialPrompt": initial_prompt,
            },
            ensure_ascii=False,
        )
        + "\n"
    )
    process.stdin.close()

    words: list[TimedWord] | None = None
    worker_error = ""
    for line in process.stdout:
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        if message.get("type") == "progress":
            if progress_callback:
                progress_callback(float(message.get("ratio") or 0.0))
            continue
        if message.get("type") == "result":
            words = [
                TimedWord(
                    text=str(item.get("text", "")),
                    start=float(item.get("start") or 0.0),
                    end=float(item.get("end") or 0.0),
                    probability=float(item.get("probability", 1.0)),
                )
                for item in message.get("words", [])
            ]
            continue
        if message.get("type") == "error":
            worker_error = str(message.get("message") or "")

    exit_code = process.wait()
    stderr_thread.join(timeout=2)
    if exit_code != 0 or words is None:
        details = worker_error or "".join(stderr_chunks).strip()
        suffix = f"：{details}" if details else ""
        raise RuntimeError(f"识别 worker 异常退出，代码 {exit_code}{suffix}")
    return words


def _transcribe_with_fallback(
    audio_path: Path,
    emit: Emitter,
    request_id: str,
    warnings: list[str],
    *,
    language: str | None = None,
    initial_prompt: str | None = None,
) -> tuple[list[TimedWord], str]:
    runtimes, probe_message = _resolve_whisper_runtimes()
    if runtimes[0][0] != "cuda":
        warnings.append(f"CUDA 歌声识别不可用，已使用 CPU 稳定模式：{probe_message}")

    last_progress = 48
    failures: list[str] = []
    for index, (device, compute_type, model_name) in enumerate(runtimes):
        device_label = "CUDA GPU" if device == "cuda" else "CPU"
        model_label = Path(model_name).name
        attempt_message = (
            f"正在加载离线歌声识别模型 · {device_label} "
            f"{compute_type} · {model_label}"
        )
        _progress(emit, request_id, last_progress, attempt_message)

        def report_progress(ratio: float) -> None:
            nonlocal last_progress
            progress = min(77, 49 + int(max(0.0, min(1.0, ratio)) * 28))
            if progress <= last_progress:
                return
            last_progress = progress
            _progress(emit, request_id, progress, attempt_message)

        try:
            words = _transcribe_words_in_worker(
                audio_path,
                device,
                compute_type,
                model_name,
                report_progress,
                language=language,
                initial_prompt=initial_prompt,
            )
            runtime_label = f"{device_label.lower()}-{compute_type}"
            return words, runtime_label
        except Exception as error:
            failure = f"{device_label} {compute_type} 识别失败：{error}"
            failures.append(failure)
            if index + 1 < len(runtimes):
                warnings.append(f"{failure}；已自动改用 CPU 稳定模式")
                _progress(
                    emit,
                    request_id,
                    max(49, last_progress),
                    "GPU 识别异常，正在自动切换 CPU 稳定模式…",
                )

    raise RuntimeError("；".join(failures) or "没有可用的歌声识别运行时")


def _transcription_context(lines: list[dict]) -> tuple[str | None, str | None]:
    text = "\n".join(
        value
        for line in lines
        if (value := str(line.get("text", "")).strip())
    )[:1_500]
    if not text:
        return None, None
    latin_count = sum(character.isascii() and character.isalpha() for character in text)
    han_count = sum("\u3400" <= character <= "\u9fff" for character in text)
    kana_count = sum(
        "\u3040" <= character <= "\u30ff"
        or "\u31f0" <= character <= "\u31ff"
        for character in text
    )
    hangul_count = sum(
        "\u1100" <= character <= "\u11ff"
        or "\u3130" <= character <= "\u318f"
        or "\uac00" <= character <= "\ud7af"
        for character in text
    )
    scores = {
        "ja": kana_count + han_count if kana_count else 0,
        "ko": hangul_count,
        "zh": han_count if not kana_count else 0,
        "en": latin_count,
    }
    ranked = sorted(scores.items(), key=lambda item: item[1], reverse=True)
    language, dominant_count = ranked[0]
    second_count = ranked[1][1]
    script_count = latin_count + han_count + kana_count + hangul_count
    if (
        dominant_count < 4
        or dominant_count / max(1, script_count) < 0.35
        or (second_count >= 3 and second_count / dominant_count >= 0.45)
    ):
        language = None
    return language, text


def align_request(request: dict, emit: Emitter) -> dict:
    if request.get("mode") == "word":
        from .word_alignment import align_word_request
        return align_word_request(request, emit)
    request_id = str(request.get("requestId", ""))
    media_path = Path(str(request.get("mediaPath", ""))).expanduser()
    lines = request.get("lines")
    duration_ms = int(float(request.get("durationMs") or 0))

    if not media_path.is_file():
        raise ValueError("媒体文件路径无效，无法启动桌面 AI 对齐")
    if not isinstance(lines, list) or not lines:
        raise ValueError("没有可对齐的歌词行")

    emit(
        {
            "type": "diagnostic",
            "requestId": request_id,
            "details": runtime_diagnostics(),
        }
    )
    _progress(
        emit,
        request_id,
        2,
        "正在初始化离线 AI 引擎 · 首次加载模型可能需要较长时间",
    )
    try:
        ffmpeg = _resolve_ffmpeg()
    except Exception as error:
        raise RuntimeError(f"媒体解码初始化失败：{error}") from error
    warnings: list[str] = []

    with tempfile.TemporaryDirectory(prefix="shadowtick-ai-") as temp:
        work_dir = Path(temp)
        separator_runtime, separator_device = _resolve_separator_runtime()
        separator_model = (
            os.environ.get("SHADOWTICK_SEPARATOR_MODEL") or CPU_SEPARATOR_MODEL
        )
        _progress(
            emit,
            request_id,
            5,
            f"正在通过 {separator_device} 分离人声 · {separator_model}",
        )
        try:
            vocal_path, separation_warnings, used_separator_model = _separate_vocals(
                media_path,
                work_dir,
                separator_runtime,
                ffmpeg,
            )
        except Exception as error:
            raise RuntimeError(f"人声分离阶段失败：{error}") from error
        warnings.extend(separation_warnings)

        _progress(
            emit,
            request_id,
            38,
            f"人声分离完成 · {used_separator_model}",
        )
        normalized_path = work_dir / "vocals-16k.wav"
        try:
            _normalize_audio(ffmpeg, vocal_path, normalized_path)
        except Exception as error:
            raise RuntimeError(f"音频标准化阶段失败：{error}") from error

        language, initial_prompt = _transcription_context(lines)
        try:
            words, whisper_backend = _transcribe_with_fallback(
                normalized_path,
                emit,
                request_id,
                warnings,
                language=language,
                initial_prompt=initial_prompt,
            )
        except Exception as error:
            raise RuntimeError(f"歌声识别阶段失败：{error}") from error

        if not words:
            raise RuntimeError("歌声识别未返回任何可用文字")
        _progress(emit, request_id, 78, "正在执行多层检索与全局单调锚点对齐…")
        anchors = find_trusted_anchors(
            lines,
            words,
            duration_ms=duration_ms if duration_ms > 0 else None,
        )
        _progress(
            emit,
            request_id,
            82,
            f"已识别 {len(words)} 个词 · 锁定 {len(anchors)} 个单调锚点",
        )
        activity_start_ms = max(
            0,
            round(min(word.start for word in words) * 1000) - 8_000,
        )
        activity_end_ms = min(
            max(duration_ms, 120),
            round(max(word.end for word in words) * 1000) + 5_000,
        )

        alignment_language = language or detect_dominant_script(
            [str(line.get("text", "")) for line in lines]
        )
        if alignment_language in {"zh", "en", "ja", "ko"}:
            language_label = {
                "zh": "普通话",
                "en": "英语",
                "ja": "日语",
                "ko": "韩语",
            }[alignment_language]
            _progress(
                emit,
                request_id,
                88,
                f"正在锚点区间内执行{language_label}歌声强制对齐…",
            )
            try:
                refined, sofa_warnings, used_sofa = refine_with_sofa(
                    vocal_path,
                    lines,
                    anchors,
                    duration_ms,
                    work_dir,
                    ffmpeg,
                    activity_start_ms,
                    activity_end_ms,
                    language=alignment_language,
                    words=words,
                )
            except Exception as error:
                raise RuntimeError(f"强制对齐阶段失败：{error}") from error
        else:
            _progress(emit, request_id, 88, "正在整理多语种全局单调对齐…")
            refined = [
                {
                    "id": str(anchor["id"]),
                    "startMs": int(anchor["startMs"]),
                    "endMs": int(anchor["endMs"]),
                    "confidence": float(anchor["confidence"]),
                }
                for anchor in anchors
            ]
            sofa_warnings = [] if anchors else [
                "Whisper 未找到足够可信的歌词字符锚点，未生成错误时间码"
            ]
            used_sofa = False

        if len(refined) >= 2:
            backfilled = backfill_unmatched_intervals(
                lines,
                refined,
                words,
                duration_ms=duration_ms if duration_ms > 0 else None,
            )
        else:
            backfilled = sanitize_monotonic_alignments(
                lines,
                refined,
                duration_ms=duration_ms if duration_ms > 0 else None,
            )
        refined = [
            {
                "id": str(item["id"]),
                "startMs": int(item["startMs"]),
                "endMs": int(item["endMs"]),
                "confidence": float(item["confidence"]),
            }
            for item in backfilled
        ]
        warnings.extend(sofa_warnings)

        _progress(emit, request_id, 98, "正在整理 AI 对齐草稿…")
        separator_backend = (
            "original-mix" if used_separator_model == "原始混音" else
            "bs-roformer" if "roformer" in used_separator_model.lower()
            else "mdx-vocal"
        )
        backend_parts = [
            separator_backend,
            f"faster-whisper-{whisper_backend}-{language or 'auto'}-global-dp-anchors",
        ]
        if used_sofa:
            backend_parts.append(f"sofa-{alignment_language}")
        return {
            "aligned": refined,
            "backend": "+".join(backend_parts),
            "language": language or "auto",
            "warnings": warnings,
        }
