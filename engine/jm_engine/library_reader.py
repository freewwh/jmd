"""Prepare exported ZIP / EPUB archives for the in-app reader.

The desktop app reads raw chapter folders directly from disk.  When the user
deleted the original images and kept only an exported archive, the archive is
extracted once into the cache directory (keyed by path, size and mtime) and the
resulting image paths are handed to the reader, preserving chapter order.
"""

from __future__ import annotations

import hashlib
import html
import logging
import os
import re
import zipfile
from typing import Any

from .export_utils import (
    IMAGE_EXTENSIONS,
    label_from_folder,
    natural_key,
    parse_chapter_folder,
)

logger = logging.getLogger("jm_engine.library_reader")

_NAV_LINK = re.compile(
    r'<a[^>]*href="(?:[^"]*/)?(c\d+)[^"]*"[^>]*>(.*?)</a>', re.IGNORECASE | re.DOTALL
)
_TAG = re.compile(r"<[^>]+>")


def _cache_key(path: str) -> str:
    stat = os.stat(path)
    raw = f"{os.path.abspath(path)}|{stat.st_size}|{stat.st_mtime_ns}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def _is_image(name: str) -> bool:
    return os.path.splitext(name)[1].lower() in IMAGE_EXTENSIONS


def _clean_entry(name: str) -> str | None:
    normalized = name.replace("\\", "/")
    while normalized.startswith("./"):
        normalized = normalized[2:]
    normalized = normalized.lstrip("/")
    if not normalized or normalized.endswith("/"):
        return None
    parts = normalized.split("/")
    if any(part.startswith(".") for part in parts) or parts[0] == "__MACOSX":
        return None
    return normalized


def _zip_chapters(archive: zipfile.ZipFile) -> list[dict[str, Any]]:
    groups: dict[str, list[str]] = {}
    for info in archive.infolist():
        if info.is_dir():
            continue
        name = _clean_entry(info.filename)
        if not name or not _is_image(name):
            continue
        folder = name.split("/")[0] if "/" in name else ""
        groups.setdefault(folder, []).append(name)

    chapters: list[dict[str, Any]] = []
    for folder, names in groups.items():
        if folder:
            index, title = parse_chapter_folder(folder)
            label = label_from_folder(index, title)
        else:
            label = "压缩包内容"
        chapters.append(
            {
                "title": label,
                "order": (folder == "", natural_key(folder)),
                "entries": sorted(names, key=natural_key),
            }
        )
    chapters.sort(key=lambda item: item["order"])
    return chapters


def _epub_nav_labels(archive: zipfile.ZipFile, names: set[str]) -> dict[str, str]:
    labels: dict[str, str] = {}
    nav_name = next(
        (name for name in ("OEBPS/nav.xhtml", "nav.xhtml") if name in names),
        None,
    )
    if nav_name is None:
        nav_name = next((name for name in names if name.lower().endswith("nav.xhtml")), None)
    if nav_name is None:
        return labels
    try:
        text = archive.read(nav_name).decode("utf-8", errors="replace")
    except Exception as exc:  # pragma: no cover - defensive
        logger.warning("failed to read %s: %s", nav_name, exc)
        return labels
    for match in _NAV_LINK.finditer(text):
        chapter_id = match.group(1).lower()
        label = html.unescape(_TAG.sub("", match.group(2))).strip()
        if label and chapter_id not in labels:
            labels[chapter_id] = label
    return labels


def _epub_chapters(archive: zipfile.ZipFile) -> list[dict[str, Any]]:
    names = {info.filename.replace("\\", "/") for info in archive.infolist() if not info.is_dir()}
    labels = _epub_nav_labels(archive, names)
    groups: dict[str, list[str]] = {}
    for name in names:
        cleaned = _clean_entry(name)
        if not cleaned or not _is_image(cleaned):
            continue
        marker = "/images/"
        if marker not in f"/{cleaned}":
            continue
        parent = cleaned.rsplit("/", 1)[0]
        chapter_key = parent.rsplit("/", 1)[-1]
        groups.setdefault(chapter_key, []).append(cleaned)

    chapters: list[dict[str, Any]] = []
    for chapter_key, entries in groups.items():
        label = labels.get(chapter_key.lower()) or label_from_folder(
            *_chapter_index(chapter_key)
        )
        chapters.append(
            {
                "title": label,
                "order": natural_key(chapter_key),
                "entries": sorted(entries, key=natural_key),
            }
        )
    chapters.sort(key=lambda item: item["order"])
    return chapters


def _chapter_index(chapter_key: str) -> tuple[int | None, str]:
    match = re.search(r"(\d+)", chapter_key)
    if match:
        return int(match.group(1)), ""
    return None, chapter_key


def extract_archive_pages(archive_path: str, cache_dir: str) -> dict[str, Any]:
    """Extract the images of an exported ZIP / EPUB into ``cache_dir``.

    Returns ``{"archivePath", "kind", "cacheDir", "chapters": [{"title",
    "pages": [{"path", "name"}]}]}``.  Extracted files are reused across calls
    until the archive changes.
    """
    archive_path = os.path.abspath(archive_path)
    if not os.path.isfile(archive_path):
        raise FileNotFoundError(archive_path)
    extension = os.path.splitext(archive_path)[1].lower()
    if extension not in (".zip", ".epub"):
        raise ValueError(f"unsupported archive: {extension}")

    out_dir = os.path.join(os.path.abspath(cache_dir), "reader", _cache_key(archive_path))
    os.makedirs(out_dir, exist_ok=True)

    with zipfile.ZipFile(archive_path) as archive:
        chapters = (
            _epub_chapters(archive) if extension == ".epub" else _zip_chapters(archive)
        )
        result_chapters: list[dict[str, Any]] = []
        for chapter_index, chapter in enumerate(chapters, start=1):
            pages: list[dict[str, Any]] = []
            for page_index, entry in enumerate(chapter["entries"], start=1):
                extension_name = os.path.splitext(entry)[1].lower()
                target = os.path.join(
                    out_dir, f"{chapter_index:03d}-{page_index:04d}{extension_name}"
                )
                try:
                    info = archive.getinfo(entry)
                    if not (os.path.isfile(target) and os.path.getsize(target) == info.file_size):
                        with archive.open(entry) as source, open(target, "wb") as sink:
                            while True:
                                chunk = source.read(1024 * 1024)
                                if not chunk:
                                    break
                                sink.write(chunk)
                    pages.append({"path": target, "name": os.path.basename(entry)})
                except Exception as exc:  # skip corrupt entries, keep the rest readable
                    logger.warning("failed to extract %s from %s: %s", entry, archive_path, exc)
            if pages:
                result_chapters.append({"title": chapter["title"], "pages": pages})

    return {
        "archivePath": archive_path,
        "kind": extension.lstrip("."),
        "cacheDir": out_dir,
        "chapters": result_chapters,
    }
