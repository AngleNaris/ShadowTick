from __future__ import annotations

import contextlib
import csv
import importlib.util
import math
import os
import re
import subprocess
import sys
import wave
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from pypinyin import Style, lazy_pinyin
from pykakasi import kakasi
import textgrid
import yaml

from .matching import TimedWord, sanitize_monotonic_alignments
from .phonetics import detect_dominant_script, preprocess_lyric_line


MIN_SOFA_CONFIDENCE = 0.35
MAX_RANGE_DURATION_MS = 120_000
MAX_RANGE_LINES = 24
MAX_LINE_DURATION_MS = 18_000
SOFA_LANGUAGE_LABELS = {
    "zh": "普通话",
    "en": "英语",
    "ja": "日语",
    "ko": "韩语",
}
_JAPANESE_CONVERTER = kakasi()
_KOREAN_INITIALS = (
    "g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s",
    "ss", "", "j", "jj", "ch", "k", "t", "p", "h",
)
_KOREAN_VOWELS = (
    ("a",), ("e",), ("y", "a"), ("y", "e"), ("eo",), ("e",),
    ("y", "eo"), ("y", "e"), ("o",), ("w", "a"), ("w", "e"),
    ("w", "e"), ("y", "o"), ("u",), ("w", "eo"), ("w", "e"),
    ("w", "i"), ("y", "u"), ("eu",), ("eu", "i"), ("i",),
)
_KOREAN_FINALS = (
    "", "K", "K", "K", "N", "N", "N", "T", "L", "K", "M", "P",
    "L", "L", "P", "L", "M", "P", "P", "T", "T", "NG", "T", "T",
    "K", "T", "P", "T",
)


@dataclass(frozen=True)
class _AlignmentRange:
    name: str
    start_ms: int
    end_ms: int
    line_indexes: tuple[int, ...]
    tokens_by_line: tuple[tuple[str, ...], ...]
    unreliable_index: int | None = None


def _to_pinyin_tokens(text: str, dictionary_words: set[str]) -> tuple[str, ...]:
    syllables = lazy_pinyin(
        text,
        style=Style.NORMAL,
        errors=lambda value: [value.lower()],
    )
    tokens = tuple(
        token
        for syllable in syllables
        if re.fullmatch(r"[a-z]+", token := syllable.strip().lower())
    )
    return tokens if all(token in dictionary_words for token in tokens) else ()


def _to_english_tokens(text: str, dictionary_words: set[str]) -> tuple[str, ...]:
    tokens = tuple(
        word.replace("’", "'").lower()
        for word in re.findall(r"[A-Za-z]+(?:['’][A-Za-z]+)*", text)
    )
    return tokens if all(token in dictionary_words for token in tokens) else ()


def _to_japanese_tokens(text: str, dictionary_words: set[str]) -> tuple[str, ...]:
    romanized = " ".join(
        str(item.get("hepburn", ""))
        for item in _JAPANESE_CONVERTER.convert(text)
    ).lower()
    syllables = sorted(
        (word for word in dictionary_words if word.isascii() and word.islower()),
        key=len,
        reverse=True,
    )
    tokens: list[str] = []
    for part in re.findall(r"[a-z]+", romanized):
        paths: list[tuple[str, ...] | None] = [None] * (len(part) + 1)
        paths[-1] = ()
        for index in range(len(part) - 1, -1, -1):
            if (
                index + 1 < len(part)
                and part[index] == part[index + 1]
                and part[index] not in "aeioun"
                and "cl" in dictionary_words
                and paths[index + 1] is not None
            ):
                paths[index] = ("cl", *paths[index + 1])
            if paths[index] is None and part[index] == "n" and "N" in dictionary_words:
                if paths[index + 1] is not None:
                    paths[index] = ("N", *paths[index + 1])
            if paths[index] is None:
                match = next(
                    (
                        word
                        for word in syllables
                        if part.startswith(word, index)
                        and paths[index + len(word)] is not None
                    ),
                    None,
                )
                if match:
                    paths[index] = (match, *paths[index + len(match)])
        if paths[0] is None:
            return ()
        tokens.extend(paths[0])
    return tuple(tokens)


def _to_korean_tokens(text: str, vocabulary: set[str]) -> tuple[str, ...]:
    tokens: list[str] = []
    for character in text:
        codepoint = ord(character)
        if not 0xAC00 <= codepoint <= 0xD7A3:
            continue
        syllable = codepoint - 0xAC00
        initial = _KOREAN_INITIALS[syllable // 588]
        vowel = _KOREAN_VOWELS[(syllable % 588) // 28]
        final = _KOREAN_FINALS[syllable % 28]
        required = tuple(token for token in (initial, *vowel, final) if token)
        if not all(token in vocabulary for token in required):
            return ()
        tokens.extend(required)
    # ponytail: orthographic decomposition skips liaison; replace with a Korean G2P
    # only when a redistributable Windows-safe implementation is available.
    return tuple(tokens)


def _to_sofa_tokens(
    text: str,
    vocabulary: set[str],
    language: str,
) -> tuple[str, ...]:
    if language == "en":
        return _to_english_tokens(text, vocabulary)
    if language == "ja":
        return _to_japanese_tokens(text, vocabulary)
    if language == "ko":
        return _to_korean_tokens(text, vocabulary)
    return _to_pinyin_tokens(text, vocabulary)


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
    dictionary: Path | None,
    g2p: str,
    runtime: dict | None = None,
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
    module = runtime.get('module') if runtime is not None else None
    if module is None:
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        if runtime is not None:
            runtime['module'] = module
            create_session = module.create_session

            def cached_session(model_path):
                # Batch lines are grouped by language; retain only one model at a time.
                if runtime.get('model_path') != model_path:
                    runtime.pop('session', None)
                    runtime['session'] = create_session(model_path)
                    runtime['model_path'] = model_path
                return runtime['session']

            module.create_session = cached_session
    command = getattr(module, "infer", None)
    callback = getattr(command, "callback", None)
    if callback is None:
        raise RuntimeError("SOFA ONNX runner has no callable entry point")

    with contextlib.redirect_stdout(sys.stderr):
        callback(
            onnx=str(sofa_onnx),
            folder=str(segment_root),
            g2p=g2p,
            ap_detector="LoudnessSpectralcentroidAPDetector",
            in_format="lab",
            out_formats="textgrid",
            save_confidence=True,
            dictionary=str(dictionary or ""),
        )


def _load_dictionary_words(dictionary: Path) -> set[str]:
    words: set[str] = set()
    with dictionary.open(encoding="utf-8") as handle:
        for line in handle:
            word = line.partition("\t")[0].strip()
            if word:
                words.add(word)
    return words


def _load_sofa_vocabulary(config: Path) -> set[str]:
    with config.open(encoding="utf-8") as handle:
        data = yaml.safe_load(handle)
    return {
        str(token)
        for token in data.get("vocab", {})
        if isinstance(token, str) and not token.startswith("<")
    }


def _build_alignment_ranges(
    lines: list[dict],
    anchors: list[dict],
    duration_ms: int,
    dictionary_words: set[str],
    activity_start_ms: int = 0,
    activity_end_ms: int | None = None,
    language: str = "zh",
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
                ()
                if (prepared := preprocess_lyric_line(str(lines[index].get("text", "")))).is_metadata
                else _to_sofa_tokens(
                    prepared.core,
                    dictionary_words,
                    language,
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


def _phrase_windows(
    ranges: list[_AlignmentRange],
    anchors: list[dict],
    words: list[TimedWord],
    duration_ms: int,
) -> list[_AlignmentRange]:
    """Keep neighbouring syllables in context without forcing words across a music break."""
    by_index = {a["lineIndex"]: a for a in anchors}
    tokens = {
        index: group for window in ranges
        for index, group in zip(window.line_indexes, window.tokens_by_line) if group
    }
    bounds = {i: w for w in ranges for i in w.line_indexes}
    resume = {}
    ordered = sorted(by_index)
    for left, right in zip(ordered, ordered[1:]):
        before, after = by_index[left], by_index[right]
        if not 2 <= right - left <= 6 or after["confidence"] >= 0.6:
            continue
        # A partial match beginning with a single stretched ASR token can place
        # every preceding missing line in the interlude. Recover the block as a unit.
        if after["endMs"] - after["startMs"] < 10_000 or not all(
            i in tokens for i in range(left + 1, right + 1)
        ):
            continue
        local = [w for w in words if before["endMs"] <= round(w.start * 1000) < after["endMs"]]
        if local and round(local[0].start * 1000) - before["endMs"] >= 8_000 and any(
            w.end - w.start >= 6 and abs(round(w.start * 1000) - after["startMs"]) <= 500
            for w in local
        ):
            resume[left + 1] = (round(local[0].start * 1000) - 750, right)

    windows = []
    for i in tokens:
        if windows and i <= windows[-1].line_indexes[-1]:
            continue
        start = max(0, by_index[i]["startMs"] - 1_500) if i in by_index else bounds[i].start_ms
        start, unreliable = resume.get(i, (start, None))
        last = i
        while last + 1 in tokens and last + 1 not in resume and last - i + 1 < MAX_RANGE_LINES:
            nxt = by_index.get(last + 1)
            if nxt and last in by_index and nxt["startMs"] - by_index[last]["endMs"] > 7_000:
                break
            end = nxt["endMs"] + 1_500 if nxt else bounds[last + 1].end_ms
            if end - start > 60_000:
                break
            last += 1
        end = min(duration_ms, by_index[last]["endMs"] + 1_500) if last in by_index else bounds[last].end_ms
        indexes = tuple(range(i, last + 1))
        if 300 <= end - start <= MAX_RANGE_DURATION_MS:
            windows.append(_AlignmentRange(
                f"phrase-{len(windows):04d}", start, end, indexes,
                tuple(tokens[k] for k in indexes), unreliable,
            ))
    return windows


def _frame_rms(path: Path) -> np.ndarray:
    # _extract_segment produces mono PCM. Measure the separated vocal, not the mix.
    with wave.open(str(path), "rb") as audio:
        if audio.getnchannels() != 1 or audio.getsampwidth() != 2:
            return np.empty(0)
        frame = audio.getframerate() // 50
        samples = np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2")
    frames = samples[:len(samples) // frame * frame].reshape(-1, frame)
    return np.sqrt(np.mean(np.square(frames, dtype=np.float32), axis=1))


def _vocal_restart(levels: np.ndarray) -> int | None:
    """Find a sustained attack after a trough inside an overlong first syllable."""
    if len(levels) < 50:
        return None
    loud = levels > max(100, np.percentile(levels, 90) / 3)
    for i in range(20, len(loud) - 5):
        if loud[i] and not loud[i - 20:i].any() and loud[i:i + 6].sum() >= 5:
            return i * 20
    return None


def _read_sofa_alignments(
    alignment_range: _AlignmentRange,
    segment_dir: Path,
    confidence: float,
    lines: list[dict],
    anchors_by_id: dict[str, dict] | None = None,
    *,
    refine_onsets: bool = False,
) -> list[dict]:
    if not math.isfinite(confidence) or not MIN_SOFA_CONFIDENCE <= confidence <= 1:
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
    expected = [token for group in alignment_range.tokens_by_line for token in group]
    if [interval.mark.strip() for interval in intervals] != expected:
        return []

    results: list[dict] = []
    interval_index = 0
    previous_start = -1
    previous_end = -1
    levels = None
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
        if anchor is not None and line_index != alignment_range.unreliable_index:
            delta = start_ms - int(anchor["startMs"])
            if abs(delta) > 3_500 or abs(end_ms - int(anchor["endMs"])) > 5_000:
                if not refine_onsets:
                    return []
                # A bad final syllable in one line must not discard its neighbours.
                previous_end = end_ms
                continue
            if refine_onsets:
                first = line_intervals[0]
                if delta < 0 and 1.0 <= first.maxTime - first.minTime <= 3.0:
                    if levels is None:
                        levels = _frame_rms(segment_dir / f"{alignment_range.name}.wav")
                    restart = _vocal_restart(levels[round(first.minTime * 50):round(first.maxTime * 50)])
                    if restart is not None:
                        start_ms += restart
                elif start_ms == previous_end and anchor["confidence"] >= 0.7:
                    # Legato has no measured pause: keep both timing estimates.
                    start_ms = round((start_ms + anchor["startMs"]) / 2)
        previous_end = end_ms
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


def _resolve_sofa_model(language: str):
    sofa_root = Path(
        os.environ.get("SHADOWTICK_SOFA_ROOT", str(_default_sofa_root()))
    )
    language = language if language in SOFA_LANGUAGE_LABELS else "zh"
    language_label = SOFA_LANGUAGE_LABELS[language]
    language_key = language.upper()
    sofa_onnx_value = os.environ.get(f"SHADOWTICK_SOFA_{language_key}_ONNX", "")
    if language == "zh" and not sofa_onnx_value:
        sofa_onnx_value = os.environ.get("SHADOWTICK_SOFA_ONNX", "")
    sofa_onnx = Path(sofa_onnx_value) if sofa_onnx_value else None
    if (
        not sofa_root.is_dir()
        or sofa_onnx is None
        or not sofa_onnx.is_file()
    ):
        raise RuntimeError(f"{language_label} SOFA 模型未安装，请在设置 > 模型中下载")
    sofa_config = sofa_onnx.with_name("config.yaml")
    if not sofa_config.is_file():
        raise RuntimeError(f"{language_label} SOFA 模型未安装，请在设置 > 模型中下载")

    dictionary: Path | None = None
    g2p = "None" if language == "ko" else "Dictionary"
    if language == "ko":
        dictionary_words = _load_sofa_vocabulary(sofa_onnx.with_name("config.yaml"))
    else:
        dictionary_value = os.environ.get(
            f"SHADOWTICK_SOFA_{language_key}_DICTIONARY",
            "",
        )
        if language == "zh" and not dictionary_value:
            dictionary_value = os.environ.get("SHADOWTICK_SOFA_DICTIONARY", "")
        dictionary = Path(dictionary_value) if dictionary_value else (
            sofa_root / "dictionary" / "opencpop-extension.txt"
            if language == "zh"
            else sofa_onnx.with_name("dictionary.txt")
        )
        if not dictionary.is_file():
            raise RuntimeError(f"{language_label} SOFA 词典未安装，请在设置 > 模型中下载")
        dictionary_words = _load_dictionary_words(dictionary)
    return sofa_root, sofa_onnx, dictionary, g2p, dictionary_words


def _infer_ranges(
    ranges: list[_AlignmentRange],
    segment_dir: Path,
    ffmpeg: str,
    vocal_path: Path,
    sofa_root: Path,
    sofa_onnx: Path,
    dictionary: Path | None,
    g2p: str,
    runtime: dict | None = None,
) -> dict[str, float]:
    segment_dir.mkdir(parents=True, exist_ok=True)
    for window in ranges:
        _extract_segment(
            ffmpeg, vocal_path, segment_dir / f"{window.name}.wav",
            window.start_ms, window.end_ms,
        )
        tokens = [token for group in window.tokens_by_line for token in group]
        (segment_dir / f"{window.name}.lab").write_text(" ".join(tokens), encoding="utf-8")

    _run_sofa_inference(sofa_root, sofa_onnx, segment_dir.parent, dictionary, g2p, runtime)
    confidence_path = segment_dir / "confidence" / "confidence.csv"
    if not confidence_path.is_file():
        return {}
    with confidence_path.open(encoding="utf-8", newline="") as handle:
        return {row["name"]: float(row["confidence"]) for row in csv.DictReader(handle)}


def _split_repetitions(
    window: _AlignmentRange,
    coarse: list[dict],
    wav_path: Path,
) -> list[_AlignmentRange]:
    """Use sustained pauses to isolate phrases, keeping connected singing together."""
    rms = _frame_rms(wav_path)
    if not len(rms):
        return []
    active = np.flatnonzero(rms >= max(100, np.percentile(rms, 90) * 0.12))
    # Brief consonant gaps, breaths and isolated clicks are not phrase boundaries.
    spans = [
        (window.start_ms + int(group[0]) * 20, window.start_ms + (int(group[-1]) + 1) * 20)
        for group in np.split(active, np.flatnonzero(np.diff(active) > 65) + 1)
        if len(group) >= 15
    ]
    if len(spans) < 2 or len(spans) > len(coarse):
        return []

    result = []
    first = 0
    for i, (start, end) in enumerate(spans):
        boundary = (end + spans[i + 1][0]) // 2 if i + 1 < len(spans) else window.end_ms
        stop = first
        while stop < len(coarse) and coarse[stop]["startMs"] < boundary:
            stop += 1
        if first == stop or end - start < (stop - first) * 400:
            return []
        result.append(_AlignmentRange(
            f"repeat-{i:04d}", max(window.start_ms, start - 500), min(window.end_ms, end + 500),
            window.line_indexes[first:stop], window.tokens_by_line[first:stop],
        ))
        first = stop
    return result if first == len(coarse) else []


def _recover_language_break(
    lines: list[dict],
    accepted: dict[str, dict],
    vocal_path: Path,
    work_dir: Path,
    ffmpeg: str,
    mandarin: tuple[Path, Path, Path | None, str, set[str]],
) -> list[dict]:
    """Check a missing bilingual pair only when a long pause and a second attack are audible."""
    positions = [i for i, line in enumerate(lines) if str(line["id"]) in accepted]
    for left, right in zip(positions, positions[1:]):
        if right - left != 3:
            continue
        start = accepted[str(lines[left]["id"])]["endMs"]
        end = accepted[str(lines[right]["id"])]["startMs"]
        if not 8_000 <= end - start <= 60_000:
            continue
        texts = [preprocess_lyric_line(str(lines[i].get("text", ""))) for i in (left + 1, left + 2)]
        if any(text.is_metadata for text in texts):
            continue
        languages = [detect_dominant_script([text.core]) for text in texts]
        if set(languages) != {"en", "zh"}:
            continue
        clip = work_dir / "language-break.wav"
        _extract_segment(ffmpeg, vocal_path, clip, start, end)
        levels = _frame_rms(clip)
        if not len(levels):
            continue
        active = np.flatnonzero(levels > max(100, np.percentile(levels, 90) * 0.04))
        restarts = active[1:][np.diff(active) > 150]
        if not len(restarts) or len(levels) - restarts[-1] < 200:
            continue
        first = int(restarts[-1])
        # Ignore short dips within syllables and require room for both complete lines.
        smooth = np.convolve(levels[first:], np.ones(10) / 10, "same")
        quiet = smooth < np.percentile(smooth, 90) * 0.4
        split = next(
            (i for i in range(len(quiet) - 100, 100, -1) if quiet[i - 8:i].all() and not quiet[i]),
            None,
        )
        if split is None:
            continue
        onset = start + first * 20
        change = onset + split * 20
        models = {"zh": mandarin, "en": _resolve_sofa_model("en")}
        rows = []
        for index, prepared, lang, attack, stop in zip(
            (left + 1, left + 2), texts, languages, (onset, change), (change + 200, end),
        ):
            root, model, dictionary, g2p, vocabulary = models[lang]
            tokens = _to_sofa_tokens(prepared.core, vocabulary, lang)
            if len(tokens) < 2:
                return []
            window = _AlignmentRange("line", attack - 500, stop, (index,), (tokens,))
            segment_dir = work_dir / f"sofa-break-{lang}" / "shadowtick"
            scores = _infer_ranges([window], segment_dir, ffmpeg, vocal_path, root, model, dictionary, g2p)
            score = scores.get(window.name, 0.0)
            candidate = _read_sofa_alignments(window, segment_dir, score, lines)
            if not candidate or score < 0.5 or abs(candidate[0]["startMs"] - attack) > 400:
                return []
            rows.extend(candidate)
        rows[0]["endMs"] = min(rows[0]["endMs"], rows[1]["startMs"])
        rows[1]["endMs"] = min(rows[1]["endMs"], end)
        return rows
    return []


def _recover_english_ending(
    lines: list[dict],
    accepted: dict[str, dict],
    duration_ms: int,
    vocal_path: Path,
    work_dir: Path,
    ffmpeg: str,
) -> list[dict]:
    # Identical partial ASR matches cannot identify the ordinal of an outro repeat.
    # Keep the preceding distinct line fixed and decode the entire run in English.
    def phrase(index: int) -> str:
        return preprocess_lyric_line(str(lines[index].get("text", ""))).core.casefold()

    text = phrase(-1)
    if not re.fullmatch(r"[a-z'’ ,.!?-]+", text) or len(text.split()) < 2:
        return []
    first = len(lines) - 1
    while first > 0 and phrase(first - 1) == text:
        first -= 1
    indexes = tuple(range(first, len(lines)))
    if first == 0 or not 3 <= len(indexes) <= MAX_RANGE_LINES:
        return []
    previous = accepted.get(str(lines[first - 1]["id"]))
    matches = sum(str(lines[i]["id"]) in accepted for i in indexes)
    if previous is None or not 0 < matches < len(indexes):
        return []
    start = int(previous["endMs"])
    if not 400 * len(indexes) <= duration_ms - start <= MAX_RANGE_DURATION_MS:
        return []

    root, model, dictionary, g2p, vocabulary = _resolve_sofa_model("en")
    tokens = _to_english_tokens(text, vocabulary)
    if not tokens:
        return []
    window = _AlignmentRange("outro", start, duration_ms, indexes, (tokens,) * len(indexes))
    runtime = {}
    segment_dir = work_dir / "sofa-outro" / "shadowtick"
    scores = _infer_ranges([window], segment_dir, ffmpeg, vocal_path, root, model, dictionary, g2p, runtime)
    coarse = _read_sofa_alignments(window, segment_dir, scores.get(window.name, 0.0), lines)
    if len(coarse) != len(indexes):
        return []
    parts = _split_repetitions(window, coarse, segment_dir / "outro.wav")
    if not parts:
        return []
    segment_dir = work_dir / "sofa-repeats" / "shadowtick"
    scores = _infer_ranges(parts, segment_dir, ffmpeg, vocal_path, root, model, dictionary, g2p, runtime)
    recovered = []
    for part in parts:
        rows = _read_sofa_alignments(part, segment_dir, scores.get(part.name, 0.0), lines)
        if len(rows) != len(part.line_indexes):
            return []
        recovered.extend(rows)
    if (
        any(abs(row["startMs"] - old["startMs"]) > 3_000 for row, old in zip(recovered, coarse))
        or any(a["endMs"] > b["startMs"] for a, b in zip(recovered, recovered[1:]))
        or recovered[-1]["endMs"] > duration_ms
    ):
        return []
    return recovered


def refine_with_sofa(
    vocal_path: Path,
    lines: list[dict],
    anchors: list[dict],
    duration_ms: int,
    work_dir: Path,
    ffmpeg: str,
    activity_start_ms: int = 0,
    activity_end_ms: int | None = None,
    language: str = "zh",
    words: list[TimedWord] | None = None,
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

    language = language if language in SOFA_LANGUAGE_LABELS else "zh"
    try:
        sofa_root, sofa_onnx, dictionary, g2p, dictionary_words = _resolve_sofa_model(language)
    except RuntimeError as error:
        return list(anchor_results.values()), [str(error).replace('请在设置 > 模型中下载', '仅保留可信的 Whisper 锚点')], False
    if language == "en":
        from .pronunciation import extend_english_dictionary
        dictionary, dictionary_words = extend_english_dictionary(dictionary, [line["text"] for line in lines], work_dir, sofa_onnx.with_name("config.yaml"))
    ranges, skipped_lines = _build_alignment_ranges(
        lines,
        anchors,
        duration_ms,
        dictionary_words,
        activity_start_ms,
        activity_end_ms,
        language,
    )
    refine_onsets = language == "zh" and bool(words) and duration_ms > 0
    if refine_onsets and ranges:
        ranges = _phrase_windows(ranges, anchors, words, duration_ms)
    if not ranges:
        return (
            list(anchor_results.values()),
            ["可信锚点之间没有可安全对齐的区间，仅保留锚点"],
            False,
        )

    segment_dir = work_dir / "sofa-ranges" / "shadowtick"
    confidence_by_name = _infer_ranges(
        ranges, segment_dir, ffmpeg, vocal_path, sofa_root, sofa_onnx, dictionary, g2p,
    )

    accepted = dict(anchor_results)
    rejected_ranges = 0
    for alignment_range in ranges:
        alignments = _read_sofa_alignments(
            alignment_range,
            segment_dir,
            confidence_by_name.get(alignment_range.name, 0.0),
            lines,
            anchor_results,
            refine_onsets=refine_onsets,
        )
        if not alignments or (
            alignment_range.unreliable_index is not None
            and len(alignments) != len(alignment_range.line_indexes)
        ):
            rejected_ranges += 1
            continue
        for alignment in alignments:
            alignment_id = str(alignment["id"])
            if alignment_id not in anchor_results:
                accepted[alignment_id] = alignment
            elif refine_onsets:
                anchor = anchor_results[alignment_id]
                onset = alignment["startMs"]
                delta = onset - anchor["startMs"]
                weak = alignment_range.unreliable_index
                recovered = weak is not None and alignment_id == str(lines[weak]["id"])
                if onset <= alignment_range.start_ms + 80 or onset > anchor["endMs"] - 120:
                    continue
                if recovered or (-350 <= delta <= 2_000) or (
                    anchor["confidence"] < 0.7 and abs(delta) <= 2_500
                ):
                    accepted[alignment_id] = {**anchor, "startMs": onset}

    warnings: list[str] = []
    try:
        ending = _recover_english_ending(lines, accepted, duration_ms, vocal_path, work_dir, ffmpeg)
    except Exception as error:
        ending = []
        warnings.append(f"英语重复尾段精修不可用，已保留原锚点：{error}")
    accepted.update((row["id"], row) for row in ending)
    if refine_onsets and len(accepted) < len(lines):
        try:
            pair = _recover_language_break(
                lines, accepted, vocal_path, work_dir, ffmpeg,
                (sofa_root, sofa_onnx, dictionary, g2p, dictionary_words),
            )
            accepted.update((row["id"], row) for row in pair)
        except Exception as error:
            warnings.append(f"间奏后双语片段精修不可用，已保留相邻锚点：{error}")
    if skipped_lines and len(accepted) < len(lines):
        warnings.append("部分歌词不在当前语言模型的可对齐区间，已保留已有锚点")
    if rejected_ranges:
        warnings.append(f"{rejected_ranges} 个 SOFA 区间未通过质量门，未写入其低质量结果")
    vocal_line_count = sum(
        not preprocess_lyric_line(str(line.get("text", ""))).is_metadata
        for line in lines
    )
    rejected_lines = max(0, vocal_line_count - len(accepted))
    if rejected_lines:
        warnings.append(f"{rejected_lines} 行未通过强制对齐检查，将尝试在相邻锚点间回填")

    sanitized = sanitize_monotonic_alignments(
        lines,
        list(accepted.values()),
        duration_ms=duration_ms if duration_ms > 0 else None,
    )
    ordered_results = [
        {
            "id": str(item["id"]),
            "startMs": int(item["startMs"]),
            "endMs": int(item["endMs"]),
            "confidence": float(item["confidence"]),
        }
        for item in sanitized
    ]
    return ordered_results, warnings, True
