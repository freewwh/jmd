"""PDF export with optional seamless long-page layout and chapter bookmarks.

jmcomic's built-in ``img2pdf`` plugin puts exactly one image on each PDF
page using the image's own DPI metadata.  In practice that means:

* readers draw a gap between consecutive pages, which is visible as a dark
  strip on dark themes (and looks like a seam when scrolling);
* pages can differ in size when source images carry different pixel
  dimensions or DPI metadata, so the gap/edges jitter from page to page.

This module registers a drop-in replacement plugin (``jm_pdf``) that is used
by :func:`jm_engine.config.build_export_features`:

``standard``
    One image per page.  The page size is derived from the pixel size with a
    fixed DPI, so pages stay consistent regardless of embedded DPI metadata.
    The PDF asks viewers to open in continuous single-column fit-width mode.

``seamless``
    Every chapter's pages are stitched vertically into tall sheets, so there
    is no gap at all inside a sheet: scrolling reads like a long strip.  A
    sheet is split only when it would exceed a safe rendering height, which
    reduces a 30-page chapter to one or two seams instead of thirty.  Sheets
    are encoded in memory, so no temporary files or folders are created.

Both layouts write one PDF outline (bookmark) entry per chapter so readers
can jump straight to any chapter from their sidebar.
"""

from __future__ import annotations

import io
import logging
import os
from collections import Counter
from typing import Any, Sequence

from .export_utils import (
    author_text,
    collect_chapter_groups,
    collect_merged_groups,
    load_rgb,
    normalize_groups,
    original_dirs_for,
    probe_size,
)

logger = logging.getLogger("jm_engine.pdf_export")

PDF_LAYOUTS = ("standard", "seamless")
BASE_DPI = 96.0
# PDF specification limit: 14400 pt (= 200 in) per page side.
MAX_PAGE_HEIGHT_PT = 14400.0
# Keep stitched pages within a range that PDF viewers render smoothly
# (about 14 typical 1700 px tall manga pages per sheet).
MAX_SHEET_HEIGHT_PX = 24000
JPEG_QUALITY = 92


def normalize_pdf_layout(value: Any) -> str:
    layout = str(value or "standard").strip().lower()
    return layout if layout in PDF_LAYOUTS else "standard"


def _normalized_layout_fun(dpi: float):
    """Layout functor that ignores embedded DPI and fills the page exactly."""

    def layout_fun(width_px: int, height_px: int, _ndpi: Any):
        width_pt = width_px * 72.0 / dpi
        height_pt = height_px * 72.0 / dpi
        return width_pt, height_pt, width_pt, height_pt

    return layout_fun


def _pdf_kwargs(*, dpi: float, title: str | None, author: str | None) -> dict[str, Any]:
    import img2pdf

    kwargs: dict[str, Any] = {
        "layout_fun": _normalized_layout_fun(dpi),
        # Open as one continuous vertical column, fitted to the window width.
        "viewer_page_layout": img2pdf.PageLayout.onecolumn,
        "viewer_magnification": img2pdf.Magnification.fith,
        "creator": "JMComic Desk",
    }
    if title:
        kwargs["title"] = title
    if author:
        kwargs["author"] = author
    return kwargs


def _target_width(sizes: Sequence[tuple[int, int]]) -> int:
    """Most common page width in a chapter (ties resolved toward the wider)."""
    counts = Counter(width for width, _height in sizes)
    return max(counts, key=lambda width: (counts[width], width))


def plan_sheets(
    sizes: Sequence[tuple[int, int] | None],
    target_width: int,
    max_height: int = MAX_SHEET_HEIGHT_PX,
) -> list[list[tuple[int, int, int]]]:
    """Group pages into sheets of ``(index, draw_width, draw_height)``.

    Pages are scaled to ``target_width`` and stacked with zero gap.  A page
    taller than ``max_height`` on its own still gets its own sheet.
    """
    sheets: list[list[tuple[int, int, int]]] = []
    current: list[tuple[int, int, int]] = []
    current_height = 0
    for index, size in enumerate(sizes):
        if size is None:
            continue
        width, height = size
        draw_height = max(1, round(height * target_width / width))
        if current and current_height + draw_height > max_height:
            sheets.append(current)
            current = []
            current_height = 0
        current.append((index, target_width, draw_height))
        current_height += draw_height
    if current:
        sheets.append(current)
    return sheets


def _stitch_sheet(
    paths: Sequence[str],
    entries: Sequence[tuple[int, int, int]],
    target_width: int,
) -> bytes:
    """Stitch one sheet and return JPEG bytes (kept in memory)."""
    from PIL import Image

    sheet_height = sum(draw_height for _index, _draw_width, draw_height in entries)
    canvas = Image.new("RGB", (target_width, sheet_height), (255, 255, 255))
    try:
        offset = 0
        for index, draw_width, draw_height in entries:
            image = load_rgb(paths[index])
            try:
                if image.size != (draw_width, draw_height):
                    resized = image.resize((draw_width, draw_height), Image.Resampling.LANCZOS)
                    image.close()
                    image = resized
                canvas.paste(image, (0, offset))
            finally:
                image.close()
            offset += draw_height
        buffer = io.BytesIO()
        canvas.save(buffer, "JPEG", quality=JPEG_QUALITY, subsampling=0)
        return buffer.getvalue()
    finally:
        canvas.close()


def stitch_chapter_sheets(
    paths: Sequence[str],
    *,
    max_height: int = MAX_SHEET_HEIGHT_PX,
) -> list[tuple[str | bytes, int]]:
    """Stitch one chapter into long sheets held in memory.

    Returns ``[(image_source, sheet_height_px), ...]`` where ``image_source``
    is JPEG bytes for stitched sheets, or the original path when a chapter
    has a single readable page (avoids a needless JPEG re-encode).  Unreadable
    images are skipped.
    """
    sizes = [probe_size(path) for path in paths]
    valid = [(index, size) for index, size in enumerate(sizes) if size is not None]
    if not valid:
        return []
    if len(valid) == 1:
        index, size = valid[0]
        return [(paths[index], size[1])]

    target_width = _target_width([size for _index, size in valid])
    sheets = plan_sheets(sizes, target_width, max_height)
    result: list[tuple[str | bytes, int]] = []
    for entries in sheets:
        data = _stitch_sheet(paths, entries, target_width)
        result.append((data, sum(draw_height for _i, _w, draw_height in entries)))
    return result


def _convert_with_fallback(sources: Sequence[str | bytes], **kwargs: Any) -> bytes:
    import img2pdf

    try:
        return img2pdf.convert(list(sources), **kwargs)
    except Exception as exc:
        logger.warning("batch PDF conversion failed, retrying image by image: %s", exc)
        valid: list[str | bytes] = []
        for source in sources:
            try:
                img2pdf.convert([source], **kwargs)
                valid.append(source)
            except Exception as item_exc:
                name = source if isinstance(source, str) else "<stitched sheet>"
                logger.warning("skip invalid image %s: %s", name, item_exc)
        if not valid or len(valid) == len(sources):
            raise
        return img2pdf.convert(valid, **kwargs)


def add_pdf_outline(pdf_bytes: bytes, entries: Sequence[tuple[str, int]]) -> bytes:
    """Add one bookmark per chapter; ``entries`` holds ``(title, page_index)``.

    Uses pypdf's incremental writer so the original PDF stream stays byte for
    byte intact and only a small update section (objects + xref + startxref)
    is appended.  pypdf is pure Python, so the same code runs on desktop and
    inside the Android Chaquopy runtime.
    """
    usable = [(title, index) for title, index in entries if title and index >= 0]
    if not usable:
        return pdf_bytes
    from pypdf import PdfReader, PdfWriter

    reader = PdfReader(io.BytesIO(pdf_bytes))
    page_count = len(reader.pages)
    writer = PdfWriter(io.BytesIO(pdf_bytes), incremental=True)
    added = False
    for title, page_index in usable:
        if page_index >= page_count:
            continue
        writer.add_outline_item(title=str(title), page_number=page_index)
        added = True
    if not added:
        return pdf_bytes
    output = io.BytesIO()
    writer.write(output)
    return output.getvalue()


def convert_groups_to_pdf(
    groups: Sequence[Any],
    *,
    layout: str = "standard",
    title: str | None = None,
    author: str | None = None,
) -> bytes | None:
    """Build PDF bytes from per-chapter image path groups.

    ``groups`` is ``[(chapter_title, [image_path, ...]), ...]`` (plain path
    lists are still accepted).  Chapter boundaries are preserved so stitched
    sheets never merge pages from different chapters, and each chapter gets a
    PDF bookmark pointing at its first page.  Returns ``None`` when no
    readable image exists.
    """
    layout = normalize_pdf_layout(layout)
    readable: list[tuple[str, list[str]]] = []
    for label, paths in normalize_groups(groups):
        valid = [path for path in paths if probe_size(path) is not None]
        if valid:
            readable.append((label, valid))
    if not readable:
        return None

    outline: list[tuple[str, int]] = []
    if layout == "standard":
        flat: list[str | bytes] = []
        page_index = 0
        for label, paths in readable:
            outline.append((label, page_index))
            page_index += len(paths)
            flat.extend(paths)
        kwargs = _pdf_kwargs(dpi=BASE_DPI, title=title, author=author)
        pdf_bytes = _convert_with_fallback(flat, **kwargs)
    else:
        pages: list[tuple[str | bytes, int]] = []
        page_index = 0
        for label, paths in readable:
            sheets = stitch_chapter_sheets(paths)
            if not sheets:
                continue
            outline.append((label, page_index))
            page_index += len(sheets)
            pages.extend(sheets)
        if not pages:
            return None
        max_height = max(height for _source, height in pages)
        # Scale page coordinates so the tallest sheet stays inside the PDF
        # page-size limit while every sheet keeps the same DPI (same width).
        dpi = max(BASE_DPI, max_height * 72.0 / MAX_PAGE_HEIGHT_PT)
        kwargs = _pdf_kwargs(dpi=dpi, title=title, author=author)
        pdf_bytes = _convert_with_fallback([source for source, _height in pages], **kwargs)

    return add_pdf_outline(pdf_bytes, outline)


def _register_plugin():
    from jmcomic import JmModuleConfig
    from jmcomic.jm_plugin import Img2pdfPlugin

    class PdfExportPlugin(Img2pdfPlugin):
        """Replacement for jmcomic's ``img2pdf`` plugin with layout control."""

        plugin_key = "jm_pdf"

        def invoke(
            self,
            photo=None,
            album=None,
            downloader=None,
            pdf_dir=None,
            filename_rule=None,
            dir_rule=None,
            delete_original_file=False,
            layout="standard",
            encrypt=None,
            **kwargs,
        ):
            if photo is None and album is None:
                self.log("jm_pdf 必须运行在 after_photo 或 after_album 时", "wrong_usage")

            if filename_rule is None:
                filename_rule = self.default_export_filename_rule(album is not None)

            self.downloader = downloader
            self.delete_original_file = delete_original_file

            pdf_filepath = self.decide_filepath(album, photo, filename_rule, "pdf", pdf_dir, dir_rule)
            password, _ = self.decide_password(encrypt, pdf_filepath)

            result = self.write_pdf(pdf_filepath, album, photo, layout, password)
            if not result:
                return
            img_path_ls, img_dir_ls = result

            detail = album or photo
            if downloader is not None:
                downloader.record_export_filepath(detail, pdf_filepath)
            self.log(f"{detail.alias_cn()}合并PDF成功！[{detail}] → [{pdf_filepath}]", "finish")

            img_path_ls += sorted(
                img_dir_ls, key=lambda item: len(os.path.abspath(item)), reverse=True
            )
            self.execute_deletion(img_path_ls)

        def _chapter_groups(self, album, photo) -> list[tuple[str, list[str]]]:
            if album is not None:
                return collect_merged_groups(
                    self.option, album, self.downloader, self.collect_export_images
                )
            return collect_chapter_groups(
                self.downloader, album, photo, self.collect_export_images
            )

        def write_pdf(self, pdf_filepath, album, photo, layout, password):
            groups = self._chapter_groups(album, photo)
            all_paths = [path for _label, paths in groups for path in paths]
            if not all_paths:
                self.log("所有文件夹都不存在图片，无法生成pdf", "error")
                return None

            detail = album or photo
            title = (getattr(detail, "name", None) or "").strip() or None
            pdf_bytes = convert_groups_to_pdf(
                groups,
                layout=layout,
                title=title,
                author=author_text(album) if album is not None else None,
            )
            if not pdf_bytes:
                return None

            with open(pdf_filepath, "wb") as file:
                file.write(pdf_bytes)

            if password is not None:
                self.encrypt_pdf(pdf_filepath, password)

            # Delete every image that went into the PDF (including chapters
            # downloaded by earlier runs) so merged exports stay consistent.
            return all_paths, original_dirs_for(groups)

    JmModuleConfig.register_plugin(PdfExportPlugin)
    return PdfExportPlugin


_PLUGIN_CLASS = None


def ensure_plugin_registered():
    """Register the ``jm_pdf`` plugin once (idempotent)."""
    global _PLUGIN_CLASS
    if _PLUGIN_CLASS is None:
        _PLUGIN_CLASS = _register_plugin()
    return _PLUGIN_CLASS


def build_pdf_feature(
    *,
    pdf_dir: str,
    filename_rule: str,
    delete_original_file: bool,
    layout: str = "standard",
):
    """Create the jmcomic Feature that exports the album PDF."""
    ensure_plugin_registered()
    from jmcomic import PluginFeature

    return PluginFeature(
        "jm_pdf",
        pdf_dir=pdf_dir,
        filename_rule=filename_rule,
        delete_original_file=delete_original_file,
        layout=normalize_pdf_layout(layout),
    )
