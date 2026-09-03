from __future__ import annotations

import hashlib
import importlib
import json
import os
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Callable


EXPECTED_MODEL_SHA256 = "025AE5C6C86F2AFCE4F4A2877550BA33E0E2BEF9121F16B993BD323A0B9957CC"
EXPECTED_CONFIG_SHA256 = "7DB9458104ED0511713A77962B9D580EEB894FDBA16F00708FF9B639ED37536D"
MAX_CHECKPOINT_BYTES = 2 * 1024**3


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest().upper()


def _find_checkpoint_member(archive: zipfile.ZipFile) -> zipfile.ZipInfo:
    checkpoints = [
        member
        for member in archive.infolist()
        if not member.is_dir()
        and member.filename.lower().endswith(".ckpt")
        and 0 < member.file_size <= MAX_CHECKPOINT_BYTES
    ]
    if len(checkpoints) != 1:
        raise ValueError("SOFA 归档中必须包含且仅包含一个 checkpoint")
    return checkpoints[0]


def _load_export_command():
    if getattr(sys, "frozen", False):
        sofa_root = Path(getattr(sys, "_MEIPASS")) / "SOFA"
    else:
        sofa_root = Path(__file__).resolve().parents[1] / "vendor" / "SOFA"
    sys.path.insert(0, str(sofa_root))
    return importlib.import_module("export_onnx").export


def prepare_sofa(
    archive_path: Path,
    output_root: Path,
    emit: Callable[[dict], None],
) -> None:
    if not archive_path.is_file():
        raise ValueError("SOFA checkpoint 归档不存在")
    output_root.mkdir(parents=True, exist_ok=True)
    work_root = Path(tempfile.mkdtemp(prefix=".sofa-prepare-", dir=output_root.parent))
    try:
        checkpoint_path = work_root / "model.ckpt"
        emit({"type": "progress", "progress": 10, "message": "正在提取 SOFA checkpoint"})
        with zipfile.ZipFile(archive_path) as archive:
            member = _find_checkpoint_member(archive)
            with archive.open(member) as source, checkpoint_path.open("wb") as destination:
                shutil.copyfileobj(source, destination, length=1024 * 1024)

        emit({"type": "progress", "progress": 25, "message": "正在导出 SOFA ONNX 模型"})
        model_path = work_root / "model.onnx"
        export_command = _load_export_command()
        export_command.callback(ckpt_path=str(checkpoint_path), onnx_path=str(model_path))
        config_path = work_root / "config.yaml"

        emit({"type": "progress", "progress": 90, "message": "正在校验 SOFA ONNX 模型"})
        if _sha256(model_path) != EXPECTED_MODEL_SHA256:
            raise ValueError("SOFA ONNX 模型校验失败")
        if _sha256(config_path) != EXPECTED_CONFIG_SHA256:
            raise ValueError("SOFA 配置校验失败")

        os.replace(config_path, output_root / "config.yaml")
        os.replace(model_path, output_root / "model.onnx")
        emit({"type": "result", "message": "SOFA 模型已准备完成"})
    finally:
        shutil.rmtree(work_root, ignore_errors=True)


def emit_json(message: dict) -> None:
    sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()
