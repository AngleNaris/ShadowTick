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
MAX_DICTIONARY_BYTES = 16 * 1024**2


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


def _find_dictionary_member(
    archive: zipfile.ZipFile,
    filename: str,
) -> zipfile.ZipInfo:
    members = [
        member
        for member in archive.infolist()
        if not member.is_dir()
        and Path(member.filename).name.casefold() == filename.casefold()
        and 0 < member.file_size <= MAX_DICTIONARY_BYTES
    ]
    if len(members) != 1:
        raise ValueError(f"SOFA 归档中缺少唯一词典：{filename}")
    return members[0]


def _load_export_command():
    if getattr(sys, "frozen", False):
        sofa_root = Path(getattr(sys, "_MEIPASS")) / "SOFA"
    else:
        sofa_root = Path(__file__).resolve().parents[1] / "vendor" / "SOFA"
    sys.path.insert(0, str(sofa_root))
    return importlib.import_module("export_onnx").export


def prepare_sofa(
    source_path: Path,
    output_root: Path,
    emit: Callable[[dict], None],
    expected_model_sha256: str = EXPECTED_MODEL_SHA256,
    expected_config_sha256: str = EXPECTED_CONFIG_SHA256,
    dictionary_member: str = "",
    expected_dictionary_sha256: str = "",
) -> None:
    if not source_path.is_file():
        raise ValueError("SOFA checkpoint 文件不存在")
    output_root.mkdir(parents=True, exist_ok=True)
    work_root = Path(tempfile.mkdtemp(prefix=".sofa-prepare-", dir=output_root.parent))
    try:
        checkpoint_path = work_root / "model.ckpt"
        emit({"type": "progress", "progress": 10, "message": "正在提取 SOFA checkpoint"})
        dictionary_path = work_root / "dictionary.txt"
        if source_path.suffix.casefold() == ".ckpt":
            if not 0 < source_path.stat().st_size <= MAX_CHECKPOINT_BYTES:
                raise ValueError("SOFA checkpoint 大小无效")
            shutil.copyfile(source_path, checkpoint_path)
        else:
            with zipfile.ZipFile(source_path) as archive:
                member = _find_checkpoint_member(archive)
                with archive.open(member) as source, checkpoint_path.open("wb") as destination:
                    shutil.copyfileobj(source, destination, length=1024 * 1024)
                if dictionary_member:
                    member = _find_dictionary_member(archive, dictionary_member)
                    with archive.open(member) as source, dictionary_path.open("wb") as destination:
                        shutil.copyfileobj(source, destination, length=1024 * 1024)

        emit({"type": "progress", "progress": 25, "message": "正在导出 SOFA ONNX 模型"})
        model_path = work_root / "model.onnx"
        export_command = _load_export_command()
        export_command.callback(ckpt_path=str(checkpoint_path), onnx_path=str(model_path))
        config_path = work_root / "config.yaml"

        emit({"type": "progress", "progress": 90, "message": "正在校验 SOFA ONNX 模型"})
        if _sha256(model_path) != expected_model_sha256.upper():
            raise ValueError("SOFA ONNX 模型校验失败")
        if _sha256(config_path) != expected_config_sha256.upper():
            raise ValueError("SOFA 配置校验失败")
        if dictionary_member and (
            not dictionary_path.is_file()
            or _sha256(dictionary_path) != expected_dictionary_sha256.upper()
        ):
            raise ValueError("SOFA 词典校验失败")

        os.replace(config_path, output_root / "config.yaml")
        os.replace(model_path, output_root / "model.onnx")
        if dictionary_member:
            os.replace(dictionary_path, output_root / "dictionary.txt")
        emit({"type": "result", "message": "SOFA 模型已准备完成"})
    finally:
        shutil.rmtree(work_root, ignore_errors=True)


def emit_json(message: dict) -> None:
    sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()
