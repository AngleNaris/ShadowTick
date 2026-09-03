from __future__ import annotations

import tempfile
import unittest
from unittest import mock
from pathlib import Path

import textgrid

from shadowtick_ai.sofa import (
    MAX_RANGE_DURATION_MS,
    MAX_RANGE_LINES,
    _AlignmentRange,
    _build_alignment_ranges,
    _read_sofa_alignments,
    _to_english_tokens,
    _to_japanese_tokens,
    _to_korean_tokens,
    _to_pinyin_tokens,
    refine_with_sofa,
)


class SofaRangeTests(unittest.TestCase):
    def test_language_tokenizers_match_model_contracts(self) -> None:
        self.assertEqual(
            _to_english_tokens("We don't stop", {"we", "don't", "stop"}),
            ("we", "don't", "stop"),
        )
        self.assertEqual(
            _to_japanese_tokens(
                "がっこう",
                {"a", "ga", "cl", "ko", "u", "N"},
            ),
            ("ga", "cl", "ko", "u"),
        )
        self.assertEqual(
            _to_korean_tokens(
                "별빛",
                {"b", "y", "eo", "L", "i", "T"},
            ),
            ("b", "y", "eo", "L", "b", "i", "T"),
        )

    def test_language_tokenizers_reject_partial_mappings(self) -> None:
        self.assertEqual(
            _to_english_tokens("We don't stop", {"we", "don't"}),
            (),
        )
        self.assertEqual(
            _to_japanese_tokens("がっこう", {"ga", "cl", "u"}),
            (),
        )
        self.assertEqual(
            _to_korean_tokens("별빛", {"b", "y", "eo", "L", "i"}),
            (),
        )

    def test_pinyin_tokenizer_ignores_punctuation(self) -> None:
        self.assertEqual(
            _to_pinyin_tokens("星河，", {"xing", "he"}),
            ("xing", "he"),
        )

    def test_anchor_ranges_cover_each_line_once(self) -> None:
        lines = [
            {"id": "a", "text": "星河"},
            {"id": "b", "text": "潮水"},
            {"id": "c", "text": "黑暗"},
            {"id": "d", "text": "未来"},
        ]
        anchors = [
            {"id": "b", "lineIndex": 1, "startMs": 10_000},
            {"id": "d", "lineIndex": 3, "startMs": 30_000},
        ]
        ranges, skipped = _build_alignment_ranges(
            lines,
            anchors,
            40_000,
            {"xing", "he", "chao", "shui", "hei", "an", "wei", "lai"},
        )

        self.assertEqual(skipped, 0)
        self.assertEqual(
            [alignment_range.line_indexes for alignment_range in ranges],
            [(0,), (1, 2), (3,)],
        )

    def test_activity_bounds_trim_intro_and_outro(self) -> None:
        lines = [
            {"id": "a", "text": "星河"},
            {"id": "b", "text": "未来"},
            {"id": "c", "text": "宇宙"},
        ]
        anchors = [
            {"id": "b", "lineIndex": 1, "startMs": 40_000},
        ]
        ranges, _ = _build_alignment_ranges(
            lines,
            anchors,
            90_000,
            {"xing", "he", "wei", "lai", "yu", "zhou"},
            activity_start_ms=28_000,
            activity_end_ms=70_000,
        )

        self.assertEqual(ranges[0].start_ms, 28_000)
        self.assertEqual(ranges[-1].end_ms, 70_000)

    def test_long_prefix_is_split_instead_of_skipped(self) -> None:
        lines = [
            {"id": str(index), "text": "星河"}
            for index in range(33)
        ]
        anchors = [
            {"id": "31", "lineIndex": 31, "startMs": 127_000},
        ]
        ranges, skipped = _build_alignment_ranges(
            lines,
            anchors,
            140_000,
            {"xing", "he"},
        )

        self.assertEqual(skipped, 0)
        self.assertEqual(
            [alignment_range.line_indexes for alignment_range in ranges],
            [tuple(range(15)), tuple(range(15, 31)), (31, 32)],
        )
        self.assertEqual(
            [
                line_index
                for alignment_range in ranges
                for line_index in alignment_range.line_indexes
            ],
            list(range(33)),
        )
        self.assertTrue(
            all(
                alignment_range.end_ms - alignment_range.start_ms
                <= MAX_RANGE_DURATION_MS
                and len(alignment_range.line_indexes) <= MAX_RANGE_LINES
                for alignment_range in ranges
            )
        )

    def test_textgrid_words_map_back_to_lines(self) -> None:
        alignment_range = _AlignmentRange(
            name="range-0000",
            start_ms=1_000,
            end_ms=3_000,
            line_indexes=(0, 1),
            tokens_by_line=(("xing", "he"), ("wei",)),
        )
        lines = [
            {"id": "a", "text": "星河"},
            {"id": "b", "text": "未来"},
        ]
        with tempfile.TemporaryDirectory() as temp:
            segment_dir = Path(temp)
            grid_dir = segment_dir / "TextGrid"
            grid_dir.mkdir()
            grid = textgrid.TextGrid(maxTime=2.0)
            words = textgrid.IntervalTier(name="words", maxTime=2.0)
            words.add(0.1, 0.4, "xing")
            words.add(0.4, 0.8, "he")
            words.add(1.0, 1.4, "wei")
            grid.append(words)
            grid.write(str(grid_dir / "range-0000.TextGrid"))

            result = _read_sofa_alignments(
                alignment_range,
                segment_dir,
                0.8,
                lines,
            )

        self.assertEqual(
            result,
            [
                {
                    "id": "a",
                    "startMs": 1_100,
                    "endMs": 1_800,
                    "confidence": 0.8,
                },
                {
                    "id": "b",
                    "startMs": 2_000,
                    "endMs": 2_400,
                    "confidence": 0.8,
                },
            ],
        )

    def test_low_confidence_range_is_rejected(self) -> None:
        alignment_range = _AlignmentRange(
            name="range-0000",
            start_ms=0,
            end_ms=1_000,
            line_indexes=(0,),
            tokens_by_line=(("xing",),),
        )
        self.assertEqual(
            _read_sofa_alignments(
                alignment_range,
                Path("missing"),
                0.2,
                [{"id": "a", "text": "星"}],
            ),
            [],
        )

    def test_missing_sofa_model_keeps_whisper_anchors(self) -> None:
        anchors = [
            {
                "id": "a",
                "lineIndex": 0,
                "startMs": 1_000,
                "endMs": 2_000,
                "confidence": 0.8,
            }
        ]
        with tempfile.TemporaryDirectory() as temp:
            with mock.patch.dict(
                "os.environ",
                {
                    "SHADOWTICK_SOFA_ROOT": temp,
                    "SHADOWTICK_SOFA_ONNX": "",
                },
            ):
                results, warnings, used_sofa = refine_with_sofa(
                    Path(temp) / "vocals.wav",
                    [{"id": "a", "text": "星河"}],
                    anchors,
                    3_000,
                    Path(temp),
                    "ffmpeg",
                )

        self.assertEqual(results, [
            {
                "id": "a",
                "startMs": 1_000,
                "endMs": 2_000,
                "confidence": 0.8,
            }
        ])
        self.assertEqual(
            warnings,
            ["普通话 SOFA 模型未安装，仅保留可信的 Whisper 锚点"],
        )
        self.assertFalse(used_sofa)


if __name__ == "__main__":
    unittest.main()
