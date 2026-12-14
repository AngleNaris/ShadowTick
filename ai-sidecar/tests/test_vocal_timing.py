from __future__ import annotations

import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import numpy as np
import textgrid

from shadowtick_ai import sofa
from shadowtick_ai.matching import TimedWord


def anchor(i, start, end, confidence=0.9):
    return dict(id=str(i), lineIndex=i, startMs=start, endMs=end, confidence=confidence)


class VocalTimingTests(unittest.TestCase):
    """Exercise real windowing, TextGrid parsing, merging and monotonic cleanup."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.windows = []
        self.confidence = 0.75
        self.silent = False
        self.bad_token = None
        self.lengths = {}
        self.vocabulary = {
            "xing", "he", "hai", "lang", "jiang", "shui", "gui", "lai",
            "feng", "sheng", "deng", "huo", "qiu", "tian", "ye", "kong",
        }

    def model(self, language):
        words = {"follow", "the", "moon"} if language == "en" else self.vocabulary
        return self.root, self.root / "model.onnx", None, "Dictionary", words

    def infer(self, ranges, folder, *_args):
        grid_dir = folder / "TextGrid"
        grid_dir.mkdir(parents=True)
        for window in ranges:
            self.windows.append(window)
            duration = (window.end_ms - window.start_ms) / 1000
            grid = textgrid.TextGrid(maxTime=duration)
            tier = textgrid.IntervalTier(name="words", maxTime=duration)
            samples = np.zeros(round(duration * 16_000), dtype="<i2")
            for i, tokens in zip(window.line_indexes, window.tokens_by_line):
                start = self.onsets[i] - window.start_ms
                length = self.lengths.get(i, 600)
                self.assertGreaterEqual(start, 0)
                self.assertLessEqual(start + length, round(duration * 1000))
                for j, token in enumerate(tokens):
                    mark = "wrong" if self.bad_token == i and j == 0 else token
                    tier.add((start + j * length / len(tokens)) / 1000,
                             (start + (j + 1) * length / len(tokens)) / 1000, mark)
                if not self.silent:
                    samples[start * 16:(start + length) * 16] = 4000
            grid.append(tier)
            grid.write(str(grid_dir / f"{window.name}.TextGrid"))
            with wave.open(str(folder / f"{window.name}.wav"), "wb") as audio:
                audio.setparams((1, 2, 16_000, 0, "NONE", ""))
                audio.writeframes(samples.tobytes())
        return {w.name: self.confidence for w in ranges}

    def align(self, lyrics, anchors, onsets, words=None):
        self.onsets = onsets
        lines = [{"id": str(i), "text": text} for i, text in enumerate(lyrics)]
        with patch.object(sofa, "_resolve_sofa_model", side_effect=self.model), \
             patch.object(sofa, "_infer_ranges", side_effect=self.infer):
            rows, _, _ = sofa.refine_with_sofa(
                self.root / "voice.wav", lines, anchors, max(onsets) + 3_000,
                self.root, "ffmpeg", words=words or [TimedWord("星河", 1, 2)],
            )
        return rows

    def test_acoustic_starts_replace_early_anchors_without_global_offset(self):
        anchors = [anchor(i, start, start + 2_000) for i, start in enumerate((1000, 4000, 7000, 10000))]
        onsets = [1350, 4600, 7850, 10000]
        rows = self.align(["星河", "海浪", "归来", "江水"], anchors, onsets)
        self.assertEqual([r["startMs"] for r in rows], onsets)
        self.assertEqual([r["endMs"] for r in rows], [a["endMs"] for a in anchors])
        self.assertEqual(anchors[0]["startMs"], 1000)

    def test_legato_without_pause_retains_the_word_timestamp_evidence(self):
        self.lengths[0] = 3000
        rows = self.align(["星河", "海浪"], [anchor(0, 1000, 3400), anchor(1, 3400, 5400)], [1200, 4200])
        self.assertEqual(rows[1]["startMs"], 3800)

    def test_nonfinite_confidence_cannot_move_an_anchor(self):
        self.confidence = float("nan")
        rows = self.align(["星河"], [anchor(0, 1000, 3000)], [1600])
        self.assertEqual(rows[0]["startMs"], 1000)

    def test_overlong_first_syllable_requires_sustained_restart(self):
        levels = np.r_[np.ones(30) * 3000, np.zeros(35), np.ones(20) * 3000]
        self.assertEqual(sofa._vocal_restart(levels), 1300)
        levels[65:] = 0
        levels[70] = 3000
        self.assertIsNone(sofa._vocal_restart(levels))

    def test_stretched_word_after_interlude_does_not_steal_the_quiet_verse(self):
        chorus = ["星河", "海浪", "归来", "江水"]
        lyrics = chorus + ["风声", "灯火", "秋天", "夜空"] + chorus * 2
        starts = [1000, 4000, 7000, 10000, 32600, 36600, 40600, 44600,
                  51000, 54000, 57000, 60000, 81000, 84000, 87000, 90000]
        anchors = [anchor(i, t, t + 2000) for i, t in enumerate(starts) if not 4 <= i <= 7]
        anchors.insert(4, anchor(7, 36_500, 50_000, 0.45))
        words = [
            TimedWord("江水", 10, 12), TimedWord("误", 32, 33),
            TimedWord("识", 36.5, 48.5), TimedWord("空", 48.5, 50),
        ]
        rows = self.align(lyrics, anchors, starts, words)
        self.assertEqual([r["startMs"] for r in rows], starts)
        verse = next(w for w in self.windows if 4 in w.line_indexes)
        self.assertGreaterEqual(verse.start_ms, 31_000)
        self.assertNotIn(3, verse.line_indexes)
        self.assertEqual(verse.unreliable_index, 7)
        self.assertEqual(len([r for r in rows if lyrics[int(r["id"])] in chorus]), 12)

    def language_break(self, *, pause):
        lines = [{"id": str(i), "text": text} for i, text in enumerate(
            ["星河", "Follow the moon", "海浪", "秋天"]
        )]
        accepted = {"0": anchor(0, 1000, 3000), "3": anchor(3, 19000, 21000)}
        self.onsets = [1000, 9000, 15000, 19000]
        levels = np.full(800, 2000.0)
        if pause:
            levels[50:300] = 0
        levels[570:600] = 0
        with patch.object(sofa, "_resolve_sofa_model", side_effect=self.model), \
             patch.object(sofa, "_infer_ranges", side_effect=self.infer), \
             patch.object(sofa, "_extract_segment"), \
             patch.object(sofa, "_frame_rms", return_value=levels):
            return sofa._recover_language_break(
                lines, accepted, self.root / "voice.wav", self.root, "ffmpeg", self.model("zh"),
            )

    def test_bilingual_lines_after_a_pause_use_separate_model_windows(self):
        recovered = self.language_break(pause=True)
        self.assertEqual([r["startMs"] for r in recovered], [9000, 15000])
        self.assertEqual([w.tokens_by_line for w in self.windows],
                         [(("follow", "the", "moon"),), (("hai", "lang"),)])

    def test_bilingual_gap_without_a_long_pause_is_not_forced(self):
        self.assertEqual(self.language_break(pause=False), [])
        self.assertEqual(self.windows, [])

    def test_bilingual_gap_needs_both_acoustic_confirmations(self):
        self.bad_token = 2
        self.assertEqual(self.language_break(pause=True), [])
        self.assertEqual(len(self.windows), 2)

    def outro(self):
        starts = [1000, 4500, 8200, 12000, 16100, 19900, 23700, 24900, 30000]
        anchors = [anchor(0, 1000, 3000), anchor(3, 21100, 22300),
                   anchor(5, 23900, 25100), anchor(7, 28300, 30700)]
        rows = self.align(["星河"] + ["Follow the moon"] * 8, anchors, starts)
        return rows, starts

    def test_partial_english_repeats_are_recovered_in_order_from_the_vocal(self):
        rows, starts = self.outro()
        self.assertEqual([row["startMs"] for row in rows], starts)
        self.assertTrue(any(w.line_indexes == (6, 7) for w in self.windows))
        self.assertTrue(all(a["endMs"] <= b["startMs"] for a, b in zip(rows, rows[1:])))

    def test_no_repeated_timestamps_are_invented_over_silence(self):
        self.silent = True
        rows, _ = self.outro()
        self.assertEqual([r["startMs"] for r in rows], [1000, 21100, 23900, 28300])

    def test_wrong_token_rejects_the_entire_repeat_run(self):
        self.bad_token = 4
        rows, _ = self.outro()
        self.assertEqual([r["id"] for r in rows], ["0", "3", "5", "7"])

    def test_missing_english_model_preserves_existing_partial_matches(self):
        original = self.model

        def only_mandarin(language):
            if language == "en":
                raise RuntimeError("English model unavailable")
            return original(language)

        with patch.object(self, "model", side_effect=only_mandarin):
            rows, _ = self.outro()
        self.assertEqual([r["startMs"] for r in rows], [1000, 21100, 23900, 28300])

    def test_failed_second_pass_does_not_apply_the_coarse_repeat_run(self):
        original = self.infer

        def reject_one_part(ranges, folder, *args):
            scores = original(ranges, folder, *args)
            if len(ranges) > 1:
                scores[ranges[-1].name] = 0.1
            return scores

        with patch.object(self, "infer", side_effect=reject_one_part):
            rows, _ = self.outro()
        self.assertTrue(any(w.line_indexes == (6, 7) for w in self.windows))
        self.assertEqual([r["startMs"] for r in rows], [1000, 21100, 23900, 28300])


if __name__ == "__main__":
    unittest.main()
