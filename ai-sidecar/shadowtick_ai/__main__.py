from __future__ import annotations

import json
import sys
import traceback

from pathlib import Path

from .ffmpeg import _resolve_ffmpeg
from .pipeline import _transcribe_words, align_request


if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")
if hasattr(sys.stdin, "reconfigure"):
    sys.stdin.reconfigure(encoding="utf-8")


def emit(message: dict) -> None:
    sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def run_whisper_worker() -> None:
    try:
        request = json.loads(sys.stdin.readline())
        words = _transcribe_words(
            Path(str(request.get("audioPath", ""))),
            str(request.get("device", "cpu")),
            str(request.get("computeType", "int8")),
            str(request.get("modelName", "large-v3-turbo")),
            lambda ratio: emit({"type": "progress", "ratio": ratio}),
            language=str(request.get("language") or "") or None,
            initial_prompt=str(request.get("initialPrompt") or "") or None,
        )
        emit(
            {
                "type": "result",
                "words": [
                    {
                        "text": word.text,
                        "start": word.start,
                        "end": word.end,
                        "probability": word.probability,
                    }
                    for word in words
                ],
            }
        )
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        emit({"type": "error", "message": str(error) or "歌声识别 worker 失败"})
        raise SystemExit(1) from error


def main() -> None:
    if "--check-ffmpeg" in sys.argv:
        try:
            emit({"type": "result", "ffmpegPath": _resolve_ffmpeg()})
        except RuntimeError as error:
            emit({"type": "error", "message": str(error)})
            raise SystemExit(1) from error
        return

    if "--whisper-worker" in sys.argv:
        run_whisper_worker()
        return

    if "--prepare-sofa" in sys.argv:
        from .prepare_sofa import emit_json, prepare_sofa

        try:
            index = sys.argv.index("--prepare-sofa")
            arguments = sys.argv[index + 1:index + 7]
            if len(arguments) < 2:
                raise ValueError("--prepare-sofa 需要 checkpoint 路径和输出目录")
            source_path = Path(arguments[0])
            output_root = Path(arguments[1])
            prepare_sofa(
                source_path,
                output_root,
                emit_json,
                *arguments[2:],
            )
        except Exception as error:
            traceback.print_exc(file=sys.stderr)
            emit_json({"type": "error", "message": str(error) or "SOFA 模型转换失败"})
            raise SystemExit(1) from error
        return

    raw = sys.stdin.readline()
    if not raw:
        return

    request_id = ""
    try:
        request = json.loads(raw)
        request_id = str(request.get("requestId", ""))
        if request.get("command") != "align":
            raise ValueError("不支持的 AI sidecar 命令")
        result = align_request(request, emit)
        emit(
            {
                "type": "result",
                "requestId": request_id,
                **result,
            }
        )
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        emit(
            {
                "type": "error",
                "requestId": request_id,
                "message": str(error) or "本地 AI 对齐失败",
            }
        )


if __name__ == "__main__":
    main()
