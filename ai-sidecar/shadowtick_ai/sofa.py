from __future__ import annotations

import contextlib
import csv
import importlib.util
import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from pypinyin import Style, lazy_pinyin
import textgrid


MIN_SOFA_CONFIDENCE = 0.35
MAX_RANGE_DURATION_MS = 120_000
MAX_RANGE_LINES = 24
MAX_LINE_DURATION_MS = 18_000


@dataclass(frozen=True)
class _AlignmentRange:
    name: str
    start_ms: int
    end_ms: int
    line_indexes: tuple[int, ...]
    tokens_by_line: tuple[tuple[str, ...], ...]


def _to_pinyin_tokens(text: str, dictionary_words: set[str]) -> tuple[str, ...]:
    syllables = lazy_pinyin(
        text,
        style=Style.NORMAL,
        errors=lambda value: [value.lower()],
    )
    return tuple(
        syllable.strip()
        for syllable in syllables
        if syllable.strip() in dictionary_words
    )


def _extract_segment(
    ffmpeg: str,
    source: Path,
    destination: Path,
    start_ms: int,
    end_ms: int,
) -> None:
    subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            f"{start_ms / 1000:.3f}",
            "-to",
            f"{end_ms / 1000:.3f}",
            "-i",
            str(source),
            "-ac",
            "1",
            "-ar",
            "44100",
            str(destination),
        ],
        check=True,
    )


def _default_sofa_root() -> Path:
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent)) / "SOFA"
    return Path(__file__).resolve().parents[1] / "vendor" / "SOFA"


def _run_sofa_inference(
    sofa_root: Path,
    sofa_onnx: Path,
    segment_root: Path,
    dictionary: Path,
) -> None:
    module_path = sofa_root / "onnx_infer.py"
    if not module_path.is_file():
        raise RuntimeError("SOFA onnx_infer.py is missing")

    root_string = str(sofa_root)
    if root_string not in sys.path:
        sys.path.insert(0, root_string)
    spec = importlib.util.spec_from_file_location("shadowtick_sofa_onnx", module_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("Unable to load the SOFA ONNX runner")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    command = getattr(module, "infer", None)
    callback = getattr(command, "callback", None)
    if callback is None:
        raise RuntimeError("SOFA ONNX runner has no callable entry point")

    with contextlib.redirect_stdout(sys.stderr):
        callback(
            onnx=str(sofa_onnx),
            folder=str(segment_root),
            g2p="Dictionary",
            ap_detector="LoudnessSpectralcentroidAPDetector",
            in_format="lab",
            out_formats="textgrid",
            save_confidence=True,
            dictionary=str(dictionary),
        )


def _load_dictionary_words(dictionary: Path) -> set[str]:
    words: set[str] = set()
    with dictionary.open(encoding="utf-8") as handle:
        for line in handle:
            word = line.partition("\t")[0].strip()
            if word:
                words.add(word)
    return words


def _build_alignment_ranges(
    lines: list[dict],
    anchors: list[dict],
    duration_ms: int,
    dictionary_words: set[str],
    activity_start_ms: int = 0,
    activity_end_ms: int | None = None,
) -> tuple[list[_AlignmentRange], int]:
    ordered = sorted(anchors, key=lambda item: int(item["lineIndex"]))
    if not ordered:
        return [], 0

    raw_ranges: list[tuple[int, int, int, int]] = []
    first = ordered[0]
    first_index = int(first["lineIndex"])
    if first_index > 0:
        raw_ranges.append(
            (
                0,
                first_index,
                activity_start_ms,
                int(first["startMs"]) + 500,
            )
        )

    for left, right in zip(ordered, ordered[1:]):
        left_index = int(left["lineIndex"])
        right_index = int(right["lineIndex"])
        if right_index <= left_index:
            continue
        raw_ranges.append(
            (
                left_index,
                right_index,
                int(left["startMs"]) - 750,
                int(right["startMs"]) + 350,
            )
        )

    last = ordered[-1]
    last_index = int(last["lineIndex"])
    raw_ranges.append(
        (
            last_index,
            len(lines),
            int(last["startMs"]) - 750,
            duration_ms if activity_end_ms is None else activity_end_ms,
        )
    )

    ranges: list[_AlignmentRange] = []
    skipped_lines = 0
    for line_start, line_end, start_ms, end_ms in raw_ranges:
        line_count = line_end - line_start
        safe_start = max(0, start_ms)
        safe_end = min(max(duration_ms, 120), max(safe_start + 300, end_ms))
        range_duration = safe_end - safe_start
        if line_count <= 0 or range_duration < 300:
            skipped_lines += max(0, line_count)
            continue

        chunk_count = min(
            line_count,
            max(
                (line_count + MAX_RANGE_LINES - 1) // MAX_RANGE_LINES,
                (range_duration + MAX_RANGE_DURATION_MS - 1)
                // MAX_RANGE_DURATION_MS,
            ),
        )
        for chunk_index in range(chunk_count):
            chunk_line_start = line_start + line_count * chunk_index // chunk_count
            chunk_line_end = line_start + line_count * (chunk_index + 1) // chunk_count
            chunk_start = safe_start + range_duration * chunk_index // chunk_count
            chunk_end = safe_start + range_duration * (chunk_index + 1) // chunk_count
            line_indexes = tuple(range(chunk_line_start, chunk_line_end))
            if (
                chunk_end - chunk_start < 300
                or chunk_end - chunk_start > MAX_RANGE_DURATION_MS
                or len(line_indexes) > MAX_RANGE_LINES
            ):
                skipped_lines += len(line_indexes)
                continue

            tokens_by_line = tuple(
                _to_pinyin_tokens(
                    str(lines[index].get("text", "")),
                    dictionary_words,
                )
                for index in line_indexes
            )
            if not any(tokens_by_line):
                skipped_lines += len(line_indexes)
                continue
            ranges.append(
                _AlignmentRange(
                    name=f"range-{len(ranges):04d}",
                    start_ms=chunk_start,
                    end_ms=chunk_end,
                    line_indexes=line_indexes,
                    tokens_by_line=tokens_by_line,
                )
            )
    return ranges, skipped_lines


def _read_sofa_alignments(
    alignment_range: _AlignmentRange,
    segment_dir: Path,
    confidence: float,
    lines: list[dict],
    anchors_by_id: dict[str, dict] | None = None,
) -> list[dict]:
    if confidence < MIN_SOFA_CONFIDENCE:
        return []

    grid_path = segment_dir / "TextGrid" / f"{alignment_range.name}.TextGrid"
    if not grid_path.is_file():
        return []
    grid = textgrid.TextGrid.fromFile(str(grid_path))
    word_tier = next(
        (tier for tier in grid.tiers if tier.name.lower() == "words"),
        None,
    )
    intervals = [
        interval
        for interval in getattr(word_tier, "intervals", [])
        if interval.mark.strip().upper() not in {"", "SP", "AP"}
    ]
    expected_count = sum(map(len, alignment_range.tokens_by_line))
    if len(intervals) != expected_count:
        return []

    results: list[dict] = []
    interval_index = 0
    previous_start = -1
    mappable_line_count = sum(bool(tokens) for tokens in alignment_range.tokens_by_line)
    for line_index, tokens in zip(
        alignment_range.line_indexes,
        alignment_range.tokens_by_line,
    ):
        if not tokens:
            continue
        line_intervals = intervals[interval_index : interval_index + len(tokens)]
        interval_index += len(tokens)
        start_ms = alignment_range.start_ms + round(line_intervals[0].minTime * 1000)
        end_ms = alignment_range.start_ms + round(line_intervals[-1].maxTime * 1000)
        minimum_duration_ms = max(120, len(tokens) * 80)
        if (
            start_ms <= previous_start
            or end_ms < start_ms + minimum_duration_ms
            or end_ms - start_ms > MAX_LINE_DURATION_MS
            or start_ms < alignment_range.start_ms
            or end_ms > alignment_range.end_ms + 120
        ):
            previous_start = max(previous_start, start_ms)
            continue
        previous_start = start_ms
        line_id = str(lines[line_index]["id"])
        anchor = (anchors_by_id or {}).get(line_id)
        if anchor is not None:
            if (
                abs(start_ms - int(anchor["startMs"])) > 2_500
                or abs(end_ms - int(anchor["endMs"])) > 2_500
            ):
                return []
        results.append(
            {
                "id": line_id,
                "startMs": start_ms,
                "endMs": end_ms,
                "confidence": round(max(0.0, min(1.0, confidence)), 4),
            }
        )
    if len(results) < max(1, round(mappable_line_count * 0.65)):
        return []
    return results


def refine_with_sofa(
    vocal_path: Path,
    lines: list[dict],
    anchors: list[dict],
    duration_ms: int,
    work_dir: Path,
    ffmpeg: str,
    activity_start_ms: int = 0,
    activity_end_ms: int | None = None,
) -> tuple[list[dict], list[str], bool]:
    anchor_results = {
        str(anchor["id"]): {
            "id": str(anchor["id"]),
            "startMs": int(anchor["startMs"]),
            "endMs": int(anchor["endMs"]),
            "confidence": float(anchor["confidence"]),
        }
        for anchor in anchors
    }
    if not anchors:
        return [], ["Whisper 未找到足够可信的歌词锚点，未生成错误时间码"], False

    sofa_root = Path(
        os.environ.get("SHADOWTICK_SOFA_ROOT", str(_default_sofa_root()))
    )
    sofa_onnx_value = os.environ.get("SHADOWTICK_SOFA_ONNX", "")
    sofa_onnx = Path(sofa_onnx_value) if sofa_onnx_value else None
    if (
        not sofa_root.is_dir()
        or sofa_onnx is None
        or not sofa_onnx.is_file()
    ):
        return (
            list(anchor_results.values()),
            ["SOFA 模型未配置，仅保留可信的 Whisper 锚点"],
            False,
        )
    sofa_config = sofa_onnx.with_name("config.yaml")
    if not sofa_config.is_file():
        return (
            list(anchor_results.values()),
            ["SOFA 模型未配置，仅保留可信的 Whisper 锚点"],
            False,
        )

    dictionary = Path(
        os.environ.get(
            "SHADOWTICK_SOFA_DICTIONARY",
            str(sofa_root / "dictionary" / "opencpop-extension.txt"),
        )
    )
    if not dictionary.is_file():
        return (
            list(anchor_results.values()),
            ["SOFA 词典未配置，仅保留可信的 Whisper 锚点"],
            False,
        )

    dictionary_words = _load_dictionary_words(dictionary)
    ranges, skipped_lines = _build_alignment_ranges(
        lines,
        anchors,
        duration_ms,
        dictionary_words,
        activity_start_ms,
        activity_end_ms,
    )
    if not ranges:
        return (
            list(anchor_results.values()),
            ["可信锚点之间没有可安全对齐的区间，仅保留锚点"],
            False,
        )

    segment_dir = work_dir / "sofa-ranges" / "shadowtick"
    segment_dir.mkdir(parents=True, exist_ok=True)
    for alignment_range in ranges:
        _extract_segment(
            ffmpeg,
            vocal_path,
            segment_dir / f"{alignment_range.name}.wav",
            alignment_range.start_ms,
            alignment_range.end_ms,
        )
        tokens = [token for group in alignment_range.tokens_by_line for token in group]
        (segment_dir / f"{alignment_range.name}.lab").write_text(
            " ".join(tokens),
            encoding="utf-8",
        )

    _run_sofa_inference(
        sofa_root,
        sofa_onnx,
        segment_dir.parent,
        dictionary,
    )

    confidence_by_name: dict[str, float] = {}
    confidence_path = segment_dir / "confidence" / "confidence.csv"
    if confidence_path.is_file():
        with confidence_path.open(encoding="utf-8", newline="") as handle:
            for row in csv.DictReader(handle):
                confidence_by_name[str(row["name"])] = float(row["confidence"])

    accepted = dict(anchor_results)
    rejected_ranges = 0
    for alignment_range in ranges:
        alignments = _read_sofa_alignments(
            alignment_range,
            segment_dir,
            confidence_by_name.get(alignment_range.name, 0.0),
            lines,
            anchor_results,
        )
        if not alignments:
            rejected_ranges += 1
            continue
        for alignment in alignments:
            alignment_id = str(alignment["id"])
            if alignment_id not in anchor_results:
                accepted[alignment_id] = alignment

    warnings: list[str] = []
    if skipped_lines:
        warnings.append(f"{skipped_lines} 行超出安全锚点区间，已保留为未打轴状态")
    if rejected_ranges:
        warnings.append(f"{rejected_ranges} 个 SOFA 区间未通过质量门，未写入其低质量结果")
    rejected_lines = max(0, len(lines) - len(accepted))
    if rejected_lines:
        warnings.append(f"{rejected_lines} 行未通过可信度检查，保留给手动打轴")

    line_order = {str(line["id"]): index for index, line in enumerate(lines)}
    ordered_results = sorted(
        accepted.values(),
        key=lambda item: line_order.get(str(item["id"]), len(lines)),
    )
    for index in range(len(ordered_results) - 1):
        current = ordered_results[index]
        following = ordered_results[index + 1]
        if current["endMs"] > following["startMs"]:
            current["endMs"] = max(
                current["startMs"] + 120,
                following["startMs"],
            )
    return ordered_results, warnings, True
