from __future__ import annotations

import io
import sys
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from shadowtick_ai.__main__ import main
from shadowtick_ai.prepare_sofa import (
    _find_checkpoint_member,
    _find_dictionary_member,
)


class PrepareSofaTests(unittest.TestCase):
    def test_accepts_one_checkpoint_and_rejects_ambiguous_archive(self) -> None:
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("release/model.ckpt", b"checkpoint")
        with zipfile.ZipFile(buffer) as archive:
            self.assertEqual(_find_checkpoint_member(archive).filename, "release/model.ckpt")

        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("a.ckpt", b"a")
            archive.writestr("b.ckpt", b"b")
        with zipfile.ZipFile(buffer) as archive:
            with self.assertRaisesRegex(ValueError, "仅包含一个"):
                _find_checkpoint_member(archive)

    def test_finds_language_dictionary_by_filename(self) -> None:
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            archive.writestr("release/japanese-dictionary.txt", b"a\ta")
        with zipfile.ZipFile(buffer) as archive:
            self.assertEqual(
                _find_dictionary_member(archive, "japanese-dictionary.txt").filename,
                "release/japanese-dictionary.txt",
            )

    def test_prepare_cli_accepts_legacy_source_and_output_arguments(self) -> None:
        with (
            mock.patch.object(
                sys,
                "argv",
                ["shadowtick-ai", "--prepare-sofa", "source.zip", "output"],
            ),
            mock.patch("shadowtick_ai.prepare_sofa.prepare_sofa") as prepare,
        ):
            main()

        prepare.assert_called_once()
        self.assertEqual(prepare.call_args.args[:2], (Path("source.zip"), Path("output")))
        self.assertEqual(len(prepare.call_args.args), 3)


if __name__ == "__main__":
    unittest.main()
