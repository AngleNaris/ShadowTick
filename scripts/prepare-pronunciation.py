"""Fetch fixed NLTK assets at setup time, never during inference."""
from pathlib import Path
import httpx
import zipfile
import sys

root = Path(sys.executable).parent.parent / "nltk_data"
for folder, name in [("corpora", "cmudict"), ("taggers", "averaged_perceptron_tagger")]:
    target = root / folder / (name + ".zip")
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.is_file():
        response = httpx.get(f"https://raw.githubusercontent.com/nltk/nltk_data/gh-pages/packages/{folder}/{name}.zip", follow_redirects=True, timeout=60)
        response.raise_for_status()
        target.write_bytes(response.content)
    with zipfile.ZipFile(target) as archive:
        archive.extractall(target.parent)
print("Offline pronunciation assets ready")
