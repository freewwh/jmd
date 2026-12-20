"""Shared helpers for PDF / EPUB / ZIP export plugins."""

from __future__ import annotations

import logging
import os
import re
from typing import Any, Callable, Sequence

logger = logging.getLogger("jm_engine.export")

_EXIF_ORIENTATION = 0x0112
_SWAPPED_ORIENTATIONS = {5, 6, 7, 8}
_CHAPTER_PREFIX = re.compile(r"^\s*第\s*[0-9零一二三四五六七八九十百千]+\s*[话話回卷集章]")
_FOLDER_INDEX = re.compile(r"^\s*(\d+)\s*(?:[-_.、]\s*(.*))?$")
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif"}


def natural_key(value: str) -> list[Any]:
    """Sort key that orders ``2`` before ``10`` inside file/folder names."""
    parts = re.split(r"(\d+)", value)
    return [int(part) if part.isdigit() else part.lower() for part in parts]


def chapter_label(photo: Any, fallback_index: int | None = None) -> str:
    """Human readable chapter title for bookmarks and tables of contents."""
    index = getattr(photo, "index", None) or getattr(photo, "album_index", None) or fallback_index
    name = str(getattr(photo, "name", "") or "").strip()
    if not name:
        return f"第{index}话" if index else "正文"
    if _CHAPTER_PREFIX.match(name):
        return name
    return f"第{index}话 {name}" if index else name


def author_text(album: Any) -> str | None:
    authors = getattr(album, "authors", None)
    if not authors:
        return None
    if isinstance(authors, str):
        return authors.strip() or None
    names = [str(item).strip() for item in authors if str(item).strip()]
    return ", ".join(names) or None


def probe_size(path: str) -> tuple[int, int] | None:
    """Return the displayed (EXIF-oriented) pixel size, or None if unreadable."""
    from PIL import Image

    try:
        with Image.open(path) as image:
            width, height = image.size
            orientation = image.getexif().get(_EXIF_ORIENTATION, 1)
    except Exception as exc:
        logger.warning("skip unreadable image %s: %s", path, exc)
        return None
    if width <= 0 or height <= 0:
        return None
    if orientation in _SWAPPED_ORIENTATIONS:
        width, height = height, width
    return width, height


def load_rgb(path: str):
    """Load an image upright, opaque RGB, detached from the file handle."""
    from PIL import Image, ImageOps

    with Image.open(path) as raw:
        raw.load()
        image = ImageOps.exif_transpose(raw)
        if image.mode == "RGB":
            return image.copy()
        if image.mode in ("RGBA", "LA", "PA") or (
            image.mode == "P" and "transparency" in image.info
        ):
            rgba = image.convert("RGBA")
            canvas = Image.new("RGB", rgba.size, (255, 255, 255))
            canvas.paste(rgba, mask=rgba.getchannel("A"))
            rgba.close()
            return canvas
        return image.convert("RGB")


def collect_chapter_groups(
    downloader: Any,
    album: Any,
    photo: Any,
    fallback_collect: Callable[[Any, Any], tuple[list[str], list[str], list[str]]],
) -> list[tuple[str, list[str]]]:
    """Collect ``[(chapter_title, [image_path, ...]), ...]`` in reading order.

    Prefers the downloader's own success records (ordered by chapter index and
    page index); falls back to jmcomic's directory scan when the plugin is
    invoked outside a download run.
    """
    if downloader is not None and hasattr(downloader, "download_success_dict"):
        if album is not None:
            photo_dict = downloader.download_success_dict.get(album, {}) or {}
            ordered = sorted(photo_dict.items(), key=lambda item: getattr(item[0], "index", 0))
        else:
            img_tuples = downloader.download_success_dict.get(photo.from_album, {}).get(photo, [])
            ordered = [(photo, img_tuples)] if img_tuples else []

        groups: list[tuple[str, list[str]]] = []
        seen: set[str] = set()
        for order, (target, img_list) in enumerate(ordered, start=1):
            paths: list[str] = []
            for _img, image in sorted(
                img_list, key=lambda item: (item[1].index, item[1].save_path)
            ):
                path = image.save_path
                if os.path.isfile(path) and path not in seen:
                    seen.add(path)
                    paths.append(path)
            if paths:
                groups.append((chapter_label(target, order), paths))
        if groups:
            return groups

    paths, _dirs, _raw = fallback_collect(album, photo)
    if not paths:
        return []
    detail = album or photo
    title = str(getattr(detail, "name", "") or "").strip() or "正文"
    return [(title, paths)]


def normalize_groups(
    groups: Sequence[Any],
) -> list[tuple[str, list[str]]]:
    """Accept ``[(title, paths), ...]`` or legacy ``[paths, ...]`` input."""
    normalized: list[tuple[str, list[str]]] = []
    for index, group in enumerate(groups, start=1):
        if isinstance(group, tuple) and len(group) == 2 and isinstance(group[1], (list, tuple)):
            title, paths = str(group[0] or "").strip(), list(group[1])
        else:
            title, paths = f"第{index}话", list(group)
        normalized.append((title or f"第{index}话", paths))
    return normalized


def list_image_files(folder: str) -> list[str]:
    """Return readable image files directly inside ``folder`` in page order."""
    try:
        names = os.listdir(folder)
    except OSError:
        return []
    result: list[str] = []
    for name in sorted(names, key=natural_key):
        if name.startswith("."):
            continue
        path = os.path.join(folder, name)
        if os.path.isfile(path) and os.path.splitext(name)[1].lower() in IMAGE_EXTENSIONS:
            result.append(path)
    return result


def album_root_dir(option: Any, album: Any, downloader: Any = None) -> str:
    """Directory that holds every chapter folder of ``album``."""
    save_path = getattr(album, "save_path", None)
    if save_path:
        return str(save_path)
    try:
        return str(option.dir_rule.decide_album_root_dir(album))
    except Exception:
        detail = getattr(downloader, "detail", None)
        if detail is not None and getattr(detail, "save_path", None):
            return str(detail.save_path)
        raise


def label_from_folder(index: int | None, title: str) -> str:
    """Human readable chapter label derived from a chapter folder name."""
    title = (title or "").strip()
    if not title:
        return f"第{index}话" if index else "正文"
    if _CHAPTER_PREFIX.match(title):
        return title
    return f"第{index}话 {title}" if index else title


def parse_chapter_folder(name: str) -> tuple[int | None, str]:
    """Split a chapter folder name into ``(index, title)``.

    Handles both naming presets: ``2-夏日頌歌-第2話`` (title) and ``2`` (id).
    """
    match = _FOLDER_INDEX.match(name.strip())
    if not match:
        return None, name.strip()
    return int(match.group(1)), (match.group(2) or "").strip()


def collect_merged_groups(
    option: Any,
    album: Any,
    downloader: Any,
    fallback_collect: Callable[[Any, Any], tuple[list[str], list[str], list[str]]],
) -> list[tuple[str, list[str]]]:
    """Collect every chapter of ``album`` that exists locally, in reading order.

    Chapters downloaded in the *current* run come from the downloader's success
    records.  Chapters downloaded by earlier runs are discovered by scanning the
    album folder on disk, so exporting after downloading a few new chapters
    rebuilds a single PDF / EPUB / ZIP that contains the whole album instead of
    overwriting the previous export with only the latest selection.
    """
    album_dir = album_root_dir(option, album, downloader)
    current_groups: list[tuple[int | None, str, list[str]]] = []
    covered_indices: set[int] = set()
    covered_dirs: set[str] = set()

    if downloader is not None and hasattr(downloader, "download_success_dict"):
        photo_dict = downloader.download_success_dict.get(album, {}) or {}
        for photo, img_list in sorted(
            photo_dict.items(), key=lambda item: getattr(item[0], "index", 0) or 0
        ):
            index = getattr(photo, "index", None)
            try:
                index = int(index) if index is not None else None
            except (TypeError, ValueError):
                index = None
            if index is not None:
                covered_indices.add(index)
            try:
                chapter_dir = getattr(photo, "save_path", None) or option.decide_image_save_dir(
                    photo, ensure_exists=False
                )
            except Exception:
                chapter_dir = None
            if chapter_dir:
                covered_dirs.add(os.path.normcase(os.path.abspath(chapter_dir)))
            paths: list[str] = []
            seen: set[str] = set()
            for _img, image in sorted(
                img_list, key=lambda item: (getattr(item[1], "index", 0), getattr(item[1], "save_path", ""))
            ):
                path = image.save_path
                if os.path.isfile(path) and path not in seen:
                    seen.add(path)
                    paths.append(path)
            if paths:
                current_groups.append((index, chapter_label(photo, index), paths))

    disk_groups: list[tuple[int | None, str, list[str]]] = []
    if os.path.isdir(album_dir):
        entries: list[tuple[int | None, str, str]] = []
        for name in os.listdir(album_dir):
            folder = os.path.join(album_dir, name)
            if not os.path.isdir(folder):
                continue
            index, title = parse_chapter_folder(name)
            entries.append((index, title, folder))
        entries.sort(key=lambda item: (item[0] is None, item[0] or 0, natural_key(item[1])))
        for index, title, folder in entries:
            if index is not None and index in covered_indices:
                continue
            if os.path.normcase(os.path.abspath(folder)) in covered_dirs:
                continue
            paths = list_image_files(folder)
            if paths:
                disk_groups.append((index, label_from_folder(index, title), paths))

    merged = current_groups + disk_groups
    if merged:
        merged.sort(key=lambda item: (item[0] is None, item[0] or 0))
        return [(label, paths) for _index, label, paths in merged]

    # No downloader records and nothing on disk: fall back to jmcomic scanning.
    return collect_chapter_groups(downloader, album, None, fallback_collect)


def original_dirs_for(groups: Sequence[Any]) -> list[str]:
    """Chapter directories that hold the images of ``groups`` (deepest first)."""
    dirs: list[str] = []
    seen: set[str] = set()
    for _label, paths in normalize_groups(groups):
        for path in paths:
            parent = os.path.dirname(path)
            key = os.path.normcase(os.path.abspath(parent))
            if key not in seen:
                seen.add(key)
                dirs.append(parent)
    dirs.sort(key=lambda item: len(os.path.abspath(item)), reverse=True)
    return dirs
