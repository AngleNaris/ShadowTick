from __future__ import annotations

import json
import os
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path


_SHARED_FFMPEG = "SHADOW_RUNTIME_FFMPEG"


def _absolute_path(value: object) -> Path | None:
    if isinstance(value, str) and value:
        path = Path(value)
        if path.is_absolute():
            return path
    return None


def _registry_paths() -> Iterator[Path]:
    manifest = _absolute_path(os.environ.get("SHADOW_RUNTIMES_MANIFEST"))
    if manifest is not None:
        yield manifest
    runtimes_root = _absolute_path(os.environ.get("SHADOW_RUNTIMES_ROOT"))
    if runtimes_root is not None:
        yield runtimes_root / "registry.json"

    if sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = _absolute_path(os.environ.get("LOCALAPPDATA"))
        if base is None and sys.platform.startswith("linux"):
            base = _absolute_path(os.environ.get("XDG_DATA_HOME")) or Path.home() / ".local" / "share"
    if base is not None:
        yield base / "THE SHADOW" / "Library" / "runtimes" / "registry.json"


def _field(mapping: object, key: str) -> object:
    return mapping.get(key) if isinstance(mapping, dict) else None


def _registered_ffmpeg() -> Iterator[Path]:
    for manifest in dict.fromkeys(_registry_paths()):
        try:
            registry = json.loads(manifest.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        ffmpeg = _field(_field(registry, "runtimes"), "ffmpeg")
        for entry in (
            _field(_field(registry, "env"), _SHARED_FFMPEG),
            _field(_field(ffmpeg, "executables"), "ffmpeg"),
        ):
            path = _absolute_path(entry)
            if path is not None:
                yield path


def _bundled_ffmpeg(filename: str) -> Iterator[Path]:
    if getattr(sys, "frozen", False):
        root = Path(sys.executable).parent.parent  # resources/ai-sidecar/shadowtick-ai
    else:
        root = Path(__file__).resolve().parents[2]  # project root or resources/ai-source's parent
        yield root / "build" / "ffmpeg" / filename
    yield root / "ffmpeg" / filename


def _ffmpeg_candidates() -> Iterator[Path]:
    configured = os.environ.get("SHADOWTICK_FFMPEG")
    if configured:
        yield Path(configured)
    shared = _absolute_path(os.environ.get(_SHARED_FFMPEG))
    if shared is not None:
        yield shared
    yield from _registered_ffmpeg()

    # Use native executables on Windows. Avoid batch wrappers, which may invoke a shell.
    names = ("ffmpeg.exe", "ffmpeg.com") if sys.platform == "win32" else ("ffmpeg",)
    yield from _bundled_ffmpeg(names[0])
    for directory in os.get_exec_path():
        if sys.platform == "win32":
            directory = directory.strip('"')
        if directory:
            for name in names:
                yield Path(directory) / name


def _is_ffmpeg(path: Path) -> bool:
    try:
        if not path.is_file():
            return False
        result = subprocess.run(
            [str(path), "-hide_banner", "-version"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=3,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return result.returncode == 0 and any(
            line.lower().startswith(b"ffmpeg version ") for line in result.stdout.splitlines()
        )
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return False


def _resolve_ffmpeg() -> str:
    seen: set[Path] = set()
    for candidate in _ffmpeg_candidates():
        path = candidate.absolute()
        if path not in seen:
            seen.add(path)
            if _is_ffmpeg(path):
                return str(path)
    raise RuntimeError(
        "未找到可用的 FFmpeg，无法解码媒体。请安装 Shadow 共享 FFmpeg 或设置 SHADOWTICK_FFMPEG。"
    )
