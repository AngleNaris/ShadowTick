from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from shadowtick_ai.pipeline import _transcribe_words, _transcription_context


class TranscriptionPipelineTests(unittest.TestCase):
    def test_detects_supported_languages_from_lyric_characters(self) -> None:
        cases = [
            ("愿我成为你的星辰", "zh"),
            ("We are falling through the starlight", "en"),
            ("夜空に星が光っている", "ja"),
            ("별빛 아래 너와 내가 있어", "ko"),
            ("星光闪耀 star", None),
        ]

        for lyrics, expected in cases:
            with self.subTest(lyrics=lyrics):
                language, prompt = _transcription_context([{"text": lyrics}])
                self.assertEqual(language, expected)
                self.assertEqual(prompt, lyrics)

    def test_chinese_lyrics_supply_language_prompt_and_disable_vad(self) -> None:
        calls: list[dict] = []

        class FakeWhisperModel:
            def __init__(self, *args, **kwargs) -> None:
                pass

            def transcribe(self, *args, **kwargs):
                calls.append(kwargs)
                return iter(()), SimpleNamespace(duration=1.0)

        language, prompt = _transcription_context(
            [{"text": "愿我成为你的星辰"}]
        )
        with patch.dict(
            sys.modules,
            {"faster_whisper": SimpleNamespace(WhisperModel=FakeWhisperModel)},
        ):
            _transcribe_words(
                Path("unused.wav"),
                "cpu",
                "int8",
                "unused-model",
                language=language,
                initial_prompt=prompt,
            )

        self.assertEqual(calls[0]["language"], "zh")
        self.assertEqual(calls[0]["initial_prompt"], "愿我成为你的星辰")
        self.assertFalse(calls[0]["vad_filter"])


if __name__ == "__main__":
    unittest.main()
