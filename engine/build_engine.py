#!/usr/bin/env python3
"""Build and smoke-test the JMComic Desk engine sidecar.

Usage (from the repository root, Windows):

    engine/.venv/Scripts/python.exe engine/build_engine.py

Output:

    engine/dist/jm-engine/jm-engine.exe   (consumed by Tauri bundle.resources)
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST_DIR = ROOT / "dist"
WORK_DIR = ROOT / "build"
SPEC_FILE = ROOT / "jm_engine.spec"
NAME = "jm-engine"


def fail(message: str) -> "NoReturn":  # type: ignore[name-defined]
    print(f"[build_engine] ERROR: {message}", file=sys.stderr, flush=True)
    raise SystemExit(1)


def ensure_pyinstaller() -> None:
    try:
        import PyInstaller  # noqa: F401
    except ImportError:
        fail(
            "PyInstaller is not installed in this interpreter. Run:\n"
            "  uv pip install --python engine/.venv/Scripts/python.exe -r engine/requirements-build.txt"
        )


def clean() -> None:
    for path in (DIST_DIR / NAME, WORK_DIR / NAME):
        if path.exists():
            shutil.rmtree(path, ignore_errors=True)


def build() -> None:
    command = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--distpath",
        str(DIST_DIR),
        "--workpath",
        str(WORK_DIR),
        str(SPEC_FILE),
    ]
    print("[build_engine] " + " ".join(command), flush=True)
    result = subprocess.run(command, cwd=str(ROOT))
    if result.returncode != 0:
        fail(f"PyInstaller exited with code {result.returncode}")


def smoke_test() -> None:
    """Start the frozen sidecar in mock mode and verify the JSONL handshake."""
    exe = DIST_DIR / NAME / f"{NAME}.exe"
    if not exe.is_file():
        fail(f"missing packaged engine: {exe}")

    print("[build_engine] smoke testing packaged engine (--mock)…", flush=True)
    process = subprocess.Popen(
        [str(exe), "--mock"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    assert process.stdin is not None and process.stdout is not None
    try:
        process.stdin.write(json.dumps({"id": "health-1", "method": "engine.health", "params": {}}) + "\n")
        process.stdin.write(json.dumps({"id": "shutdown-1", "method": "engine.shutdown", "params": {}}) + "\n")
        process.stdin.flush()

        health: dict | None = None
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            line = process.stdout.readline()
            if not line:
                break
            line = line.strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except json.JSONDecodeError:
                fail(f"engine wrote non-JSON to stdout: {line[:200]!r}")
            if message.get("id") == "health-1":
                health = message
                break

        if not health or not health.get("ok"):
            stderr = ""
            try:
                process.kill()
                stderr = process.stderr.read() if process.stderr else ""
            except Exception:
                pass
            fail(f"health handshake failed: {health!r}\n{stderr[-1500:]}")

        result = health.get("result", {})
        print(
            "[build_engine] health ok: "
            f"name={result.get('name')} version={result.get('version')} "
            f"jmcomic={result.get('jmcomicVersion')} python={result.get('pythonVersion')}",
            flush=True,
        )
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
    finally:
        if process.poll() is None:
            process.kill()


def report() -> None:
    target = DIST_DIR / NAME
    total = sum(file.stat().st_size for file in target.rglob("*") if file.is_file())
    print(f"[build_engine] output: {target}")
    print(f"[build_engine] size: {total / 1024 / 1024:.1f} MiB")


def main() -> None:
    ensure_pyinstaller()
    clean()
    build()
    smoke_test()
    report()


if __name__ == "__main__":
    main()
