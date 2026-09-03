from pathlib import Path
import shutil
import subprocess


ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "build"
SOURCE = BUILD / "icon.svg"


def resolve_magick() -> str:
    executable = shutil.which("magick")
    bundled = Path(r"C:\Program Files\ImageMagick-7.1.2-Q16-HDRI\magick.exe")
    if executable:
        return executable
    if bundled.is_file():
        return str(bundled)
    raise RuntimeError("ImageMagick is required to generate Windows icon assets")


def main() -> None:
    if not SOURCE.is_file():
        raise FileNotFoundError(f"Missing icon source: {SOURCE}")

    magick = resolve_magick()
    subprocess.run(
        [magick, str(SOURCE), "-background", "none", "-resize", "1024x1024", str(BUILD / "icon.png")],
        check=True,
    )
    subprocess.run(
        [
            magick,
            str(SOURCE),
            "-background",
            "none",
            "-define",
            "icon:auto-resize=256,128,64,48,32,24,16",
            str(BUILD / "icon.ico"),
        ],
        check=True,
    )
    print(f"Created {BUILD / 'icon.png'}")
    print(f"Created {BUILD / 'icon.ico'}")


if __name__ == "__main__":
    main()
