# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for the JMComic Desk sidecar engine (onedir, Windows first)."""

import json
from pathlib import Path

from PyInstaller.utils.hooks import collect_all, get_package_paths
from PyInstaller.utils.win32.versioninfo import (
    FixedFileInfo,
    StringFileInfo,
    StringStruct,
    StringTable,
    VarFileInfo,
    VarStruct,
    VSVersionInfo,
)

ROOT = Path(SPECPATH).resolve()

# Windows version resource for jm-engine.exe (shown in file properties and
# used by security software for publisher identification).
_VERSION = str(json.loads((ROOT.parent / "package.json").read_text(encoding="utf-8")).get("version", "0.0.0"))
_VERSION_NUM = [int(part) for part in _VERSION.split("-")[0].split(".")[:3]]
while len(_VERSION_NUM) < 4:
    _VERSION_NUM.append(0)
VERSION_INFO = VSVersionInfo(
    ffi=FixedFileInfo(
        filevers=tuple(_VERSION_NUM[:4]),
        prodvers=tuple(_VERSION_NUM[:4]),
        mask=0x3F,
        flags=0x0,
        OS=0x40004,
        fileType=0x1,
        subtype=0x0,
        date=(0, 0),
    ),
    kids=[
        StringFileInfo(
            [
                StringTable(
                    "080404B0",
                    [
                        StringStruct("CompanyName", "jmd"),
                        StringStruct("FileDescription", "JMComic Desk Engine"),
                        StringStruct("FileVersion", _VERSION),
                        StringStruct("InternalName", "jm-engine"),
                        StringStruct("LegalCopyright", "Copyright (C) 2026 jmd"),
                        StringStruct("OriginalFilename", "jm-engine.exe"),
                        StringStruct("ProductName", "JMComic Desk"),
                        StringStruct("ProductVersion", _VERSION),
                    ],
                )
            ]
        ),
        VarFileInfo([VarStruct("Translation", [0x0804, 1200])]),
    ],
)

datas = []
binaries = []
hiddenimports = [
    "jm_engine.android_webp",
    "jm_engine.backend",
    "jm_engine.export_utils",
    "jm_engine.epub_export",
    "jm_engine.library_reader",
    "jm_engine.mock_backend",
    "jm_engine.pdf_export",
    "jm_engine.zip_export",
]

# jmcomic and curl_cffi (impersonate TLS) ship native libraries and data files
# that PyInstaller cannot discover on its own. PDF bookmarks use pure-Python
# pypdf, so pikepdf is no longer bundled.
for package in ("jmcomic", "curl_cffi"):
    pkg_datas, pkg_binaries, pkg_hidden = collect_all(package)
    datas += pkg_datas
    binaries += pkg_binaries
    hiddenimports += pkg_hidden

# delvewheel-style dependency folders are loaded dynamically at runtime.
for package, libs_folder in (("curl_cffi", "curl_cffi.libs"),):
    base, _pkg_dir = get_package_paths(package)
    libs_dir = Path(base) / libs_folder
    if libs_dir.is_dir():
        for dll in sorted(libs_dir.glob("*.dll")):
            binaries.append((str(dll), libs_folder))

a = Analysis(
    [str(ROOT / "jm_bridge.py")],
    pathex=[str(ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "unittest",
        "pydoc",
        "doctest",
        "test",
        "PyQt5",
        "PyQt6",
        "PySide2",
        "PySide6",
        "matplotlib",
        "numpy",
        "scipy",
        "pandas",
        "pikepdf",
        "android",
        "java",
    ],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="jm-engine",
    version=VERSION_INFO,
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="jm-engine",
)
