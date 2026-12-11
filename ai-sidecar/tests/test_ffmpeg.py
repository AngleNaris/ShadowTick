from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from shadowtick_ai import ffmpeg


class FFmpegResolutionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="shadowtick-ffmpeg-")))
        self.local = self.root / "AppData" / "Local"
        self.registry = self.local / "THE SHADOW" / "Library" / "runtimes" / "registry.json"
        self.registry.parent.mkdir(parents=True)
        self.bad = self.make_candidate("Python312/Scripts")
        self.later = self.make_candidate("System Tools")
        self.enterContext(patch.dict(os.environ, {
            "LOCALAPPDATA": str(self.local),
            "PATH": os.pathsep.join((f'"{self.bad.parent}"', str(self.later.parent))),
        }, clear=True))
        self.enterContext(patch.object(ffmpeg.sys, "platform", "win32"))
        self.builtin = self.make_candidate("app/resources/ffmpeg")
        self.enterContext(patch.object(ffmpeg, "_bundled_ffmpeg", return_value=(self.builtin,)))
        self.probe = self.enterContext(patch.object(ffmpeg.subprocess, "run", side_effect=self.run_probe))

    def make_candidate(self, directory: str) -> Path:
        executable = self.root / directory / "ffmpeg.exe"
        executable.parent.mkdir(parents=True)
        executable.touch()
        return executable

    def run_probe(self, command: list[str], **kwargs) -> subprocess.CompletedProcess:
        self.assertEqual(command[1:], ["-hide_banner", "-version"])
        self.assertEqual(kwargs["timeout"], 3)
        if command[0] == str(self.bad):
            return subprocess.CompletedProcess(command, 1, b"Unrecognized option -hide_banner")
        return subprocess.CompletedProcess(command, 0, b"ffmpeg version 9.0\n")

    def write_registry(self, data: object, *, manifest: Path | None = None) -> None:
        (manifest or self.registry).write_text(json.dumps(data), encoding="utf-8-sig")

    def assert_selected(self, expected: Path, *probed: Path) -> None:
        self.assertEqual(ffmpeg._resolve_ffmpeg(), str(expected))
        self.assertEqual([call.args[0][0] for call in self.probe.call_args_list], list(map(str, probed)))

    def test_explicit_override_takes_precedence(self) -> None:
        override = self.make_candidate("Override")
        shared = self.make_candidate("Shared FFmpeg")
        self.write_registry({"env": {"SHADOW_RUNTIME_FFMPEG": str(shared)}})
        os.environ.update(SHADOWTICK_FFMPEG=str(override), SHADOW_RUNTIME_FFMPEG=str(shared))
        self.assert_selected(override, override)

    def test_shared_env_beats_registry_bundle_and_bad_path(self) -> None:
        shared = self.make_candidate("Shared FFmpeg")
        registered = self.make_candidate("Registered")
        self.write_registry({"env": {"SHADOW_RUNTIME_FFMPEG": str(registered)}})
        os.environ.update(SHADOWTICK_FFMPEG=str(self.bad), SHADOW_RUNTIME_FFMPEG=str(shared))
        self.assert_selected(shared, self.bad, shared)

    def test_registry_env_beats_bundle_and_bad_path(self) -> None:
        registered = self.make_candidate("Registered")
        self.write_registry({"schemaVersion": 1, "env": {"SHADOW_RUNTIME_FFMPEG": str(registered)}})
        os.environ.update(SHADOW_RUNTIME_FFMPEG=str(self.root / "missing.exe"))
        self.assert_selected(registered, registered)

    def test_registry_executable_is_used_when_flat_export_is_not_absolute(self) -> None:
        registered = self.make_candidate("Registered")
        self.write_registry({
            "env": {"SHADOW_RUNTIME_FFMPEG": "bin/ffmpeg.exe"},
            "runtimes": {"ffmpeg": {"executables": {"ffmpeg": str(registered)}}},
        })
        self.assert_selected(registered, registered)

    def test_manifest_overrides_default_registry(self) -> None:
        custom = self.root / "custom.json"
        registered = self.make_candidate("Registered")
        self.write_registry({"env": {"SHADOW_RUNTIME_FFMPEG": str(registered)}}, manifest=custom)
        self.write_registry({"env": {"SHADOW_RUNTIME_FFMPEG": str(self.builtin)}})
        os.environ["SHADOW_RUNTIMES_MANIFEST"] = str(custom)
        self.assert_selected(registered, registered)

    def test_malformed_registry_falls_back_to_bundled_copy(self) -> None:
        self.registry.write_text("{", encoding="utf-8")
        self.assert_selected(self.builtin, self.builtin)

    def test_bad_path_candidate_is_skipped_for_later_real_ffmpeg(self) -> None:
        self.builtin.unlink()
        self.write_registry({"runtimes": {"ffmpeg": {"executables": []}}})
        self.assert_selected(self.later, self.bad, self.later)

    def test_timeout_and_non_ffmpeg_version_text_do_not_block_path_fallback(self) -> None:
        self.builtin.unlink()
        slow = self.make_candidate("Slow")
        os.environ["PATH"] = str(slow.parent) + os.pathsep + os.environ["PATH"]
        self.probe.side_effect = [
            subprocess.TimeoutExpired(str(slow), 3),
            subprocess.CompletedProcess([str(self.bad)], 0, b"Panda3D version 1.10\n"),
            subprocess.CompletedProcess([str(self.later)], 0, b"ffmpeg version 9.0\n"),
        ]
        self.assert_selected(self.later, slow, self.bad, self.later)

    def test_no_working_candidates_gives_actionable_error(self) -> None:
        self.builtin.unlink()
        self.later.unlink()
        with self.assertRaisesRegex(RuntimeError, "SHADOWTICK_FFMPEG"):
            ffmpeg._resolve_ffmpeg()

    def test_unix_registry_paths(self) -> None:
        os.environ.pop("LOCALAPPDATA")
        data = self.root / "xdg"
        suffix = Path("THE SHADOW/Library/runtimes/registry.json")
        with patch.object(Path, "home", return_value=self.root):
            with patch.object(ffmpeg.sys, "platform", "darwin"):
                self.assertEqual(list(ffmpeg._registry_paths()), [self.root / "Library/Application Support" / suffix])
            with patch.object(ffmpeg.sys, "platform", "linux"):
                self.assertEqual(list(ffmpeg._registry_paths()), [self.root / ".local/share" / suffix])
                os.environ["XDG_DATA_HOME"] = str(data)
                self.assertEqual(list(ffmpeg._registry_paths()), [data / suffix])
