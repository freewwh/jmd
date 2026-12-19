# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for the JMComic Desk sidecar engine (onedir, Windows first)."""

from pathlib import Path

from PyInstaller.utils.hooks import collect_all, get_package_paths

ROOT = Path(SPECPATH).resolve()

datas = []
binaries = []
hiddenimports = [
    "jm_engine.backend",
    "jm_engine.mock_backend",
]

# jmcomic, curl_cffi (impersonate TLS) and pikepdf (PDF export) ship native
# libraries and data files that PyInstaller cannot discover on its own.
for package in ("jmcomic", "curl_cffi", "pikepdf"):
    pkg_datas, pkg_binaries, pkg_hidden = collect_all(package)
    datas += pkg_datas
    binaries += pkg_binaries
    hiddenimports += pkg_hidden

# delvewheel-style dependency folders are loaded dynamically at runtime.
for package, libs_folder in (("curl_cffi", "curl_cffi.libs"), ("pikepdf", "pikepdf.libs")):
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
