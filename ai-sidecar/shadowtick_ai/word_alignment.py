"""Align the supplied lyric units inside one fixed line, without inventing timings."""
from __future__ import annotations

import csv
from array import array
import math
import re
import tempfile
import wave
from pathlib import Path

import textgrid

from .sofa import (
    MIN_SOFA_CONFIDENCE, _extract_segment, _resolve_sofa_model,
    _run_sofa_inference, _to_sofa_tokens,
)


def validate_word_request(request: dict) -> tuple[dict, list[dict]]:
    lines = request.get("lines")
    if not isinstance(lines, list) or len(lines) != 1:
        raise ValueError("逐字草稿行数无效")
    line = lines[0]
    if not isinstance(line, dict) or not isinstance(line.get('id'), str) or not isinstance(line.get('text'), str) or len(line['text']) > 20_000:
        raise ValueError("歌词行无效")
    start, end, duration = (line.get("startMs"), line.get("endMs"), request.get("durationMs"))
    if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in (start, end, duration)):
        raise ValueError("逐字对齐时间无效")
    if not 0 <= start < end <= duration or end - start > 120_000:
        raise ValueError("请先确定本行时间，单行最长支持 120 秒")
    units = line.get("units")
    if not isinstance(units, list) or not 1 <= len(units) <= 500:
        raise ValueError("逐字单元数量无效")
    if any(not isinstance(u, dict) or not isinstance(u.get("id"), str) or not isinstance(u.get("text"), str) or not u["text"] for u in units):
        raise ValueError("逐字单元无效")
    if len({u["id"] for u in units}) != len(units) or "".join(u["text"] for u in units) != line.get("text"):
        raise ValueError("逐字单元与原文不一致")
    return line, units


def validate_word_lines(request: dict) -> list[tuple[dict, list[dict]]]:
    lines = request.get("lines")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 20_000:
        raise ValueError("逐字草稿行数无效")
    result = []
    for line in lines:
        single = dict(request, lines=[line])
        result.append(validate_word_request(single))
    if len({line['id'] for line, _ in result}) != len(result):
        raise ValueError("逐字草稿行 ID 重复")
    return result


def word_language(text: str) -> str:
    # Explicit script selection also supports one-character lines; mixed scripts
    # that the chosen dictionary cannot map are rejected rather than approximated.
    if re.search(r"\d", text):
        raise ValueError("请将数字改为实际演唱文字后生成逐字草稿")
    if re.search(r"[A-Za-z]", text) and re.search(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]", text):
        raise ValueError("混合语言歌词请拆行后生成，或使用手动打点")
    if re.search(r"[\u3040-\u30ff]", text):
        return "ja"
    if re.search(r"[\uac00-\ud7af]", text):
        return "ko"
    if re.search(r"[\u3400-\u9fff]", text):
        return "zh"
    if re.search(r"[A-Za-z]", text):
        return "en"
    raise ValueError("当前歌词语言暂不支持 AI 逐字对齐")


def read_word_intervals(grid_path: Path, units: list[dict], groups: list[tuple[str, ...]], duration: float, confidence: float) -> list[dict]:
    if len(units) != len(groups) or any(not group for group in groups):
        raise ValueError("模型返回单元不完整")
    if not math.isfinite(confidence) or not MIN_SOFA_CONFIDENCE <= confidence <= 1:
        raise ValueError("逐字对齐可信度不足，请检查本行区间或手动打点")
    grid = textgrid.TextGrid.fromFile(str(grid_path))
    tier = next((tier for tier in grid.tiers if tier.name.lower() == "words"), None)
    intervals = [i for i in getattr(tier, "intervals", []) if i.mark.strip().upper() not in {"", "SP", "AP"}]
    tokens = [t for group in groups for t in group]
    if [i.mark.strip() for i in intervals] != tokens:
        raise ValueError("模型返回单元与原文不匹配，未生成替代时间")
    result, cursor, previous_end = [], 0, 0
    for unit, group in zip(units, groups):
        matched = intervals[cursor:cursor + len(group)]
        cursor += len(group)
        start, end = round(matched[0].minTime * 1000), round(matched[-1].maxTime * 1000)
        if not previous_end <= start < end <= duration:
            raise ValueError("模型返回重叠或越界的字点，请调整本行区间后重试")
        result.append({"id": unit["id"], "text": unit["text"], "startMs": start, "endMs": end, "source": "ai", "review": True})
        previous_end = end
    return result


def align_word_request(request: dict, emit) -> dict:
    from .pipeline import _progress, _resolve_ffmpeg, _resolve_separator_runtime, _separate_vocals
    from .pronunciation import contextual_groups, extend_english_dictionary

    validated = validate_word_lines(request)
    media = Path(request.get("mediaPath", ""))
    if not media.is_file():
        raise ValueError("媒体文件路径无效")
    request_id = request["requestId"]
    batch = len(validated) > 1
    results, failures = [], []

    def fail(line, error):
        if not batch:
            raise error
        failures.append({"id": line["id"], "error": str(error)})

    ffmpeg = _resolve_ffmpeg()
    with tempfile.TemporaryDirectory(prefix="shadowtick-word-ai-") as temp:
        work = Path(temp)
        languages = {}
        for line, units in validated:
            try:
                languages.setdefault(word_language(line["text"]), []).append((line, units))
            except Exception as error:
                fail(line, error)

        prepared = []
        for language, rows in languages.items():
            try:
                root, model, dictionary, g2p, vocabulary = _resolve_sofa_model(language)
                language_work = work / language
                language_work.mkdir()
                if language == "en":
                    dictionary, vocabulary = extend_english_dictionary(
                        dictionary, [line["text"] for line, _ in rows], language_work, model.with_name("config.yaml"))
            except Exception as error:
                for line, _ in rows:
                    fail(line, error)
                continue
            for line, units in rows:
                try:
                    groups = contextual_groups(units, language, vocabulary, _to_sofa_tokens)
                    unsupported = [unit["text"] for unit, group in zip(units, groups) if not group]
                    if len(groups) != len(units) or unsupported:
                        raise ValueError(f"发音词典无法处理「{'、'.join(unsupported)}」，请检查演唱文字或手动打点")
                    prepared.append((line, units, groups, language, root, model, dictionary, g2p))
                except Exception as error:
                    fail(line, error)

        if not prepared:
            return {"aligned": [], "results": [], "failures": failures, "backend": "sofa-batch"}

        start_ms = min(item[0]["startMs"] for item in prepared)
        end_ms = max(item[0]["endMs"] for item in prepared)
        _progress(emit, request_id, 5, "正在提取音频；本次任务共用人声分离结果")
        clip = work / "source.wav"
        _extract_segment(ffmpeg, media, clip, start_ms, end_ms)

        def check_audio(path):
            with wave.open(str(path), 'rb') as audio:
                samples = array('h', audio.readframes(audio.getnframes()))
            if not samples or max(map(abs, samples)) < 32:
                raise ValueError("当前行区间没有可用声音，请检查行时间和媒体")

        check_audio(clip)
        separator_runtime, _ = _resolve_separator_runtime()
        vocal, warnings, _ = _separate_vocals(clip, work / "vocals", separator_runtime, ffmpeg)
        runtime = {}
        for index, (line, units, groups, language, root, model, dictionary, g2p) in enumerate(prepared):
            _progress(emit, request_id, 48 + round(49 * index / len(prepared)),
                      f"正在对齐逐字 {index + 1}/{len(prepared)} · {line['text']}")
            try:
                segments = work / f"segment-{index}" / "current"
                segments.mkdir(parents=True)
                _extract_segment(ffmpeg, vocal, segments / "line.wav",
                                 line["startMs"] - start_ms, line["endMs"] - start_ms)
                check_audio(segments / "line.wav")
                (segments / "line.lab").write_text(" ".join(t for group in groups for t in group), encoding="utf-8")
                _run_sofa_inference(root, model, segments.parent, dictionary, g2p, runtime=runtime)
                with (segments / "confidence" / "confidence.csv").open(encoding="utf-8", newline="") as handle:
                    confidence = next((float(row["confidence"]) for row in csv.DictReader(handle) if row["name"] == "line"), 0)
                words = read_word_intervals(segments / "TextGrid" / "line.TextGrid", units, groups,
                                           line["endMs"] - line["startMs"], confidence)
                result = {"id": line["id"], "words": words}
                results.append(result)
                if batch:
                    emit({"type": "word-result", "requestId": request_id, **result})
            except Exception as error:
                fail(line, error)

        _progress(emit, request_id, 98, f"逐字候选完成：{len(results)} 行成功，{len(failures)} 行失败")
        if not batch:
            return {"aligned": [], "words": results[0]["words"], "backend": f"sofa-{prepared[0][3]}",
                    "language": prepared[0][3], "warnings": warnings}
        return {"aligned": [], "results": results, "failures": failures, "backend": "sofa-batch", "warnings": warnings}
