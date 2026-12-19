#!/usr/bin/env python3
"""Assemble the portable Windows zip from the Tauri/PyInstaller build outputs.

Usage (from the repository root, after `npm run build:engine` and `npm run tauri build`):

    python scripts/package_portable.py

Output:

    release/JMComic Desk_<version>_x64-portable.zip

The archive root folder contains the app exe, the frozen engine directory, an
empty `portable.flag` (enables portable mode) and a short README for users.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_APP = ROOT / "src-tauri" / "target" / "release" / "jmcomic-desk.exe"
DEFAULT_ENGINE = ROOT / "engine" / "dist" / "jm-engine"
DEFAULT_OUT = ROOT / "release"

GUIDE_TEMPLATE = """JMComic Desk {version} 便携版（Windows x64）

1. 解压到任意可写目录后，直接双击 jmcomic-desk.exe 运行，无需安装。
2. 请保持 engine 文件夹与 jmcomic-desk.exe 位于同一目录，不要单独移动或删除。
3. 同目录存在 portable.flag 时启用便携模式：
   - data\\      设置（settings.json）与任务记录（tasks.json）
   - cache\\     封面等缓存
   - logs\\      日志目录
   - downloads\\ 默认下载目录
   - webview\\   WebView2 运行时数据（界面缓存）
   以上目录会在首次启动时自动创建，不写入 AppData。
4. 删除 portable.flag 后，应用改用系统用户目录保存设置与任务，默认下载到「下载\\JMComic Desk」。
5. 便携版依赖系统已安装的 WebView2 Runtime；Windows 11 及新版 Windows 10 通常已自带，若窗口空白请先安装微软官方 WebView2 Runtime。
6. 本工具仅用于下载你拥有合法授权的内容。
"""


def fail(message: str) -> "NoReturn":  # type: ignore[name-defined]
    print(f"[package_portable] ERROR: {message}", file=sys.stderr, flush=True)
    raise SystemExit(1)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, default=DEFAULT_APP, help="path to jmcomic-desk.exe")
    parser.add_argument("--engine-dir", type=Path, default=DEFAULT_ENGINE, help="path to engine/dist/jm-engine")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT, help="directory for the zip")
    parser.add_argument("--version", default=None, help="override version (default: package.json)")
    args = parser.parse_args()

    version = args.version
    if not version:
        try:
            version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
        except (OSError, KeyError, json.JSONDecodeError) as error:
            fail(f"cannot read version from package.json: {error}")

    app = args.app.resolve()
    engine_dir = args.engine_dir.resolve()
    if not app.is_file():
        fail(f"missing app exe: {app}\nRun `npm run tauri build` first.")
    if not (engine_dir / "jm-engine.exe").is_file():
        fail(f"missing packaged engine: {engine_dir}\nRun `npm run build:engine` first.")

    folder = f"JMComic Desk_{version}_x64-portable"
    out_dir = args.out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    zip_path = out_dir / f"{folder}.zip"
    if zip_path.exists():
        zip_path.unlink()

    with tempfile.TemporaryDirectory(prefix="jmcomic-portable-") as tmp:
        stage = Path(tmp) / folder
        stage.mkdir()
        shutil.copy2(app, stage / "jmcomic-desk.exe")
        shutil.copytree(engine_dir, stage / "engine")
        (stage / "portable.flag").write_bytes(b"")
        (stage / "使用说明.txt").write_text(
            GUIDE_TEMPLATE.format(version=version), encoding="utf-8", newline="\r\n"
        )

        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            for file in sorted(stage.rglob("*")):
                if file.is_file():
                    archive.write(file, file.relative_to(Path(tmp)).as_posix())

    size = zip_path.stat().st_size / 1024 / 1024
    print(f"[package_portable] output: {zip_path}")
    print(f"[package_portable] size: {size:.1f} MiB")


if __name__ == "__main__":
    main()
