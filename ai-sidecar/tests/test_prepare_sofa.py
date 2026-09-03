from __future__ import annotations

import io
import unittest
import zipfile

from shadowtick_ai.prepare_sofa import _find_checkpoint_member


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


if __name__ == "__main__":
    unittest.main()
