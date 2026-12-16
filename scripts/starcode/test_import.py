"""Run the same empty and populated input through the renderer's real parser."""
import json
import subprocess


def test_lyrics_import():
    result = subprocess.run(
        ["node", "scripts/starcode/parse-fixture.mjs"],
        capture_output=True, check=True, encoding="utf-8",
    )
    assert json.loads(result.stdout) == [[], ["第一句", "第二句"]]
