"""ZIP export plugin that merges every locally available chapter.

jmcomic's built-in ``zip`` plugin only packs the chapters downloaded in the
current run, so downloading chapter 3 in a second run would overwrite a ZIP
that previously held chapter 1 with a single-chapter archive.  ``jm_zip``
reuses :func:`collect_merged_groups` to pack all chapters found on disk (in
album order), giving the same "download more chapters later and everything
stays in one archive" behaviour as the PDF / EPUB exporters.
"""

from __future__ import annotations

import logging
import os
import zipfile
from typing import Any, Sequence

from .export_utils import (
    album_root_dir,
    collect_merged_groups,
    natural_key,
    normalize_groups,
    original_dirs_for,
)

logger = logging.getLogger("jm_engine.zip_export")


def build_zip_bytes(
    groups: Sequence[Any],
    *,
    album_dir: str | None = None,
) -> bytes | None:
    """Build a ZIP archive from per-chapter image groups.

    Entries are stored as ``<chapter folder>/<image file>`` using paths
    relative to ``album_dir`` when possible, otherwise the chapter label.
    Returns ``None`` when no readable image exists.
    """
    import io

    buffer = io.BytesIO()
    written = 0
    seen: set[str] = set()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for order, (label, paths) in enumerate(normalize_groups(groups), start=1):
            valid = [path for path in paths if os.path.isfile(path)]
            if not valid:
                continue
            folder = ""
            if album_dir:
                try:
                    relative = os.path.relpath(os.path.dirname(valid[0]), album_dir)
                except ValueError:
                    relative = ""
                if relative and not relative.startswith("..") and relative != ".":
                    folder = relative.replace("\\", "/")
            if not folder:
                folder = _safe_name(label) or f"chapter-{order:03d}"
            for path in valid:
                arcname = f"{folder}/{os.path.basename(path)}"
                if arcname in seen:
                    continue
                seen.add(arcname)
                archive.write(path, arcname)
                written += 1
    if not written:
        return None
    return buffer.getvalue()


def _safe_name(value: str) -> str:
    cleaned = "".join("_" if ch in '<>:"/\\|?*' else ch for ch in (value or "")).strip()
    return cleaned[:80]


def _register_plugin():
    from jmcomic import JmModuleConfig
    from jmcomic.jm_plugin import JmOptionPlugin

    class ZipExportPlugin(JmOptionPlugin):
        plugin_key = "jm_zip"

        def invoke(
            self,
            photo=None,
            album=None,
            downloader=None,
            zip_dir=None,
            filename_rule=None,
            dir_rule=None,
            delete_original_file=False,
            **kwargs,
        ):
            if album is None:
                self.log("jm_zip 仅支持整本导出", "wrong_usage")
                return

            if filename_rule is None:
                filename_rule = self.default_export_filename_rule(True)

            self.downloader = downloader
            self.delete_original_file = delete_original_file

            zip_filepath = self.decide_filepath(
                album, None, filename_rule, "zip", zip_dir, dir_rule
            )
            groups = collect_merged_groups(
                self.option, album, downloader, self._scan_images
            )
            all_paths = [path for _label, paths in groups for path in paths]
            if not all_paths:
                self.log("所有文件夹都不存在图片，无法生成zip", "error")
                return

            album_dir = album_root_dir(self.option, album, downloader)
            data = build_zip_bytes(groups, album_dir=album_dir)
            if not data:
                return

            with open(zip_filepath, "wb") as file:
                file.write(data)

            if downloader is not None:
                downloader.record_export_filepath(album, zip_filepath)
            self.log(f"{album.alias_cn()}压缩成功！[{album}] → [{zip_filepath}]", "finish")

            deletion_targets = all_paths + original_dirs_for(groups)
            self.execute_deletion(deletion_targets)

        def _scan_images(self, album, photo):
            if album is None:
                raw_dirs = [self.option.decide_image_save_dir(photo, ensure_exists=False)]
            else:
                raw_dirs = [self.option.decide_image_save_dir(p, ensure_exists=False) for p in album]
            img_dir_ls = [d for d in dict.fromkeys(raw_dirs) if os.path.isdir(d)]
            img_path_ls: list[str] = []
            seen: set[str] = set()
            for img_dir in img_dir_ls:
                try:
                    names = sorted(os.listdir(img_dir), key=natural_key)
                except OSError:
                    continue
                for name in names:
                    path = os.path.join(img_dir, name)
                    if os.path.isfile(path) and not name.startswith(".") and path not in seen:
                        seen.add(path)
                        img_path_ls.append(path)
            return img_path_ls, img_dir_ls, raw_dirs

    JmModuleConfig.register_plugin(ZipExportPlugin)
    return ZipExportPlugin


_PLUGIN_CLASS = None


def ensure_plugin_registered():
    """Register the ``jm_zip`` plugin once (idempotent)."""
    global _PLUGIN_CLASS
    if _PLUGIN_CLASS is None:
        _PLUGIN_CLASS = _register_plugin()
    return _PLUGIN_CLASS


def build_zip_feature(
    *,
    zip_dir: str,
    filename_rule: str,
    delete_original_file: bool,
):
    """Create the jmcomic Feature that exports the album ZIP."""
    ensure_plugin_registered()
    from jmcomic import PluginFeature

    return PluginFeature(
        "jm_zip",
        zip_dir=zip_dir,
        filename_rule=filename_rule,
        delete_original_file=delete_original_file,
    )
