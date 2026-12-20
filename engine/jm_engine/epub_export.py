"""EPUB 3 (fixed-layout) export plugin.

Each chapter becomes a table-of-contents entry and every manga page becomes
one pre-paginated XHTML page sized to the image, so page-turn readers show
one page at a time without gaps.  JPEG/PNG/GIF images are embedded as-is;
other formats (WebP, BMP, ...) are converted to JPEG with Pillow.
Everything is assembled in memory with the standard library, so no extra
dependencies and no temporary files are needed.
"""

from __future__ import annotations

import io
import logging
import os
import uuid
import zipfile
from datetime import datetime, timezone
from typing import Any, Sequence
from xml.sax.saxutils import escape

from .export_utils import (
    author_text,
    collect_chapter_groups,
    collect_merged_groups,
    load_rgb,
    normalize_groups,
    original_dirs_for,
    probe_size,
)

logger = logging.getLogger("jm_engine.epub_export")

EPUB_MIMETYPE = "application/epub+zip"
_CORE_IMAGE_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
}
_JPEG_QUALITY = 92

_CONTAINER_XML = """<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"""


def _page_xhtml(title: str, image_href: str, width: int, height: int, alt: str, language: str) -> str:
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<!DOCTYPE html>\n"
        f'<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"'
        f' xml:lang="{escape(language)}" lang="{escape(language)}">\n'
        "<head>\n"
        '  <meta charset="utf-8"/>\n'
        f"  <title>{escape(title)}</title>\n"
        f'  <meta name="viewport" content="width={width}, height={height}"/>\n'
        "  <style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden}"
        "img{display:block;width:100%;height:100%;object-fit:contain}</style>\n"
        "</head>\n"
        f'<body><img src="{escape(image_href)}" alt="{escape(alt)}"/></body>\n'
        "</html>\n"
    )


def _nav_xhtml(nav_points: Sequence[tuple[str, str]], title: str, language: str) -> str:
    items = "\n".join(
        f'      <li><a href="{escape(href)}">{escape(label)}</a></li>'
        for label, href in nav_points
    )
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<!DOCTYPE html>\n"
        f'<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"'
        f' xml:lang="{escape(language)}" lang="{escape(language)}">\n'
        "<head>\n"
        '  <meta charset="utf-8"/>\n'
        f"  <title>{escape(title)}</title>\n"
        "</head>\n"
        "<body>\n"
        '  <nav epub:type="toc" id="toc">\n'
        "    <h1>目录</h1>\n"
        "    <ol>\n"
        f"{items}\n"
        "    </ol>\n"
        "  </nav>\n"
        "</body>\n"
        "</html>\n"
    )


def _toc_ncx(nav_points: Sequence[tuple[str, str]], title: str, identifier: str) -> str:
    points = "\n".join(
        f'    <navPoint id="navPoint-{order}" playOrder="{order}">'
        f"<navLabel><text>{escape(label)}</text></navLabel>"
        f'<content src="{escape(href)}"/></navPoint>'
        for order, (label, href) in enumerate(nav_points, start=1)
    )
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">\n'
        "  <head>\n"
        f'    <meta name="dtb:uid" content="{escape(identifier)}"/>\n'
        '    <meta name="dtb:depth" content="1"/>\n'
        '    <meta name="dtb:totalPageCount" content="0"/>\n'
        '    <meta name="dtb:maxPageNumber" content="0"/>\n'
        "  </head>\n"
        f"  <docTitle><text>{escape(title)}</text></docTitle>\n"
        "  <navMap>\n"
        f"{points}\n"
        "  </navMap>\n"
        "</ncx>\n"
    )


def _package_opf(
    *,
    title: str,
    language: str,
    identifier: str,
    author: str | None,
    modified: str,
    manifest_items: Sequence[str],
    spine_items: Sequence[str],
) -> str:
    creator = f"    <dc:creator>{escape(author)}</dc:creator>\n" if author else ""
    manifest = "\n".join(f"    {item}" for item in manifest_items)
    spine = "\n".join(f"    {item}" for item in spine_items)
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"'
        f' unique-identifier="bookid" xml:lang="{escape(language)}">\n'
        '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n'
        f'    <dc:identifier id="bookid">{escape(identifier)}</dc:identifier>\n'
        f"    <dc:title>{escape(title)}</dc:title>\n"
        f"    <dc:language>{escape(language)}</dc:language>\n"
        f"{creator}"
        f'    <meta property="dcterms:modified">{modified}</meta>\n'
        '    <meta property="rendition:layout">pre-paginated</meta>\n'
        '    <meta property="rendition:orientation">auto</meta>\n'
        '    <meta property="rendition:spread">none</meta>\n'
        "  </metadata>\n"
        "  <manifest>\n"
        f"{manifest}\n"
        "  </manifest>\n"
        '  <spine toc="ncx">\n'
        f"{spine}\n"
        "  </spine>\n"
        "</package>\n"
    )


def _stored(archive: zipfile.ZipFile, name: str, data: bytes | str) -> None:
    info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_STORED
    info.external_attr = 0o644 << 16
    archive.writestr(info, data)


def _image_payload(path: str) -> tuple[bytes, str, int, int]:
    """Return ``(image_bytes, extension, width, height)`` for embedding."""
    extension = os.path.splitext(path)[1].lower()
    if extension in _CORE_IMAGE_TYPES:
        size = probe_size(path)
        if size is not None:
            with open(path, "rb") as file:
                data = file.read()
            return data, (".jpg" if extension == ".jpeg" else extension), size[0], size[1]
    image = load_rgb(path)
    try:
        width, height = image.size
        buffer = io.BytesIO()
        image.save(buffer, "JPEG", quality=_JPEG_QUALITY, subsampling=0)
        return buffer.getvalue(), ".jpg", width, height
    finally:
        image.close()


def build_epub_bytes(
    groups: Sequence[Any],
    *,
    title: str | None = None,
    author: str | None = None,
    language: str = "zh-CN",
    identifier: str | None = None,
) -> bytes | None:
    """Build a fixed-layout EPUB 3 file from per-chapter image groups.

    ``groups`` is ``[(chapter_title, [image_path, ...]), ...]`` (plain path
    lists are still accepted).  Returns ``None`` when no readable image
    exists.
    """
    chapters: list[tuple[str, list[str]]] = []
    for label, paths in normalize_groups(groups):
        valid = [path for path in paths if probe_size(path) is not None]
        if valid:
            chapters.append((label, valid))
    if not chapters:
        return None

    book_title = (title or "").strip() or "JMComic Desk"
    book_id = identifier or f"urn:uuid:{uuid.uuid4()}"
    modified = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    manifest: list[str] = [
        '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
        '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    ]
    spine: list[str] = []
    nav_points: list[tuple[str, str]] = []

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        # The mimetype entry must be first and stored without compression.
        info = zipfile.ZipInfo("mimetype", date_time=(1980, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_STORED
        info.external_attr = 0o644 << 16
        archive.writestr(info, EPUB_MIMETYPE)
        archive.writestr("META-INF/container.xml", _CONTAINER_XML, zipfile.ZIP_DEFLATED)

        for chapter_index, (label, paths) in enumerate(chapters, start=1):
            chapter_start: str | None = None
            for page_index, path in enumerate(paths, start=1):
                data, extension, width, height = _image_payload(path)
                image_href = f"images/c{chapter_index:03d}/p{page_index:04d}{extension}"
                image_id = f"img-{chapter_index:03d}-{page_index:04d}"
                _stored(archive, f"OEBPS/{image_href}", data)

                page_href = f"text/c{chapter_index:03d}-p{page_index:04d}.xhtml"
                page_id = f"page-{chapter_index:03d}-{page_index:04d}"
                page_title = f"{label} · 第{page_index}页"
                page_html = _page_xhtml(
                    page_title,
                    f"../{image_href}",
                    width,
                    height,
                    f"{label} 第{page_index}页",
                    language,
                )
                archive.writestr(f"OEBPS/{page_href}", page_html, zipfile.ZIP_DEFLATED)

                manifest.append(
                    f'<item id="{image_id}" href="{image_href}" media-type="{_media_type(extension)}"/>'
                )
                manifest.append(
                    f'<item id="{page_id}" href="{page_href}" media-type="application/xhtml+xml"/>'
                )
                spine.append(f'<itemref idref="{page_id}"/>')
                if chapter_start is None:
                    chapter_start = page_href
            if chapter_start is not None:
                nav_points.append((label, chapter_start))

        archive.writestr("OEBPS/nav.xhtml", _nav_xhtml(nav_points, book_title, language), zipfile.ZIP_DEFLATED)
        archive.writestr("OEBPS/toc.ncx", _toc_ncx(nav_points, book_title, book_id), zipfile.ZIP_DEFLATED)
        archive.writestr(
            "OEBPS/content.opf",
            _package_opf(
                title=book_title,
                language=language,
                identifier=book_id,
                author=author,
                modified=modified,
                manifest_items=manifest,
                spine_items=spine,
            ),
            zipfile.ZIP_DEFLATED,
        )
    return buffer.getvalue()


def _media_type(extension: str) -> str:
    if extension == ".png":
        return "image/png"
    if extension == ".gif":
        return "image/gif"
    return "image/jpeg"


def _register_plugin():
    from jmcomic import JmModuleConfig
    from jmcomic.jm_plugin import JmOptionPlugin

    class EpubExportPlugin(JmOptionPlugin):
        plugin_key = "jm_epub"

        def invoke(
            self,
            photo=None,
            album=None,
            downloader=None,
            epub_dir=None,
            filename_rule=None,
            dir_rule=None,
            delete_original_file=False,
            **kwargs,
        ):
            if photo is None and album is None:
                self.log("jm_epub 必须运行在 after_photo 或 after_album 时", "wrong_usage")

            if filename_rule is None:
                filename_rule = self.default_export_filename_rule(album is not None)

            self.downloader = downloader
            self.delete_original_file = delete_original_file

            epub_filepath = self.decide_filepath(
                album, photo, filename_rule, "epub", epub_dir, dir_rule
            )
            if album is not None:
                groups = collect_merged_groups(
                    self.option, album, self.downloader, self._scan_images
                )
            else:
                groups = collect_chapter_groups(
                    self.downloader, album, photo, self._scan_images
                )
            all_paths = [path for _label, paths in groups for path in paths]
            if not all_paths:
                self.log("所有文件夹都不存在图片，无法生成epub", "error")
                return

            detail = album or photo
            title = (getattr(detail, "name", None) or "").strip() or None
            identity = (
                f"jmcomic-desk:album:{album.id}"
                if album is not None
                else f"jmcomic-desk:photo:{getattr(photo, 'photo_id', 'unknown')}"
            )
            data = build_epub_bytes(
                groups,
                title=title,
                author=author_text(album) if album is not None else None,
                identifier=f"urn:uuid:{uuid.uuid5(uuid.NAMESPACE_URL, identity)}",
            )
            if not data:
                return

            with open(epub_filepath, "wb") as file:
                file.write(data)

            if downloader is not None:
                downloader.record_export_filepath(detail, epub_filepath)
            self.log(f"{detail.alias_cn()}导出EPUB成功！[{detail}] → [{epub_filepath}]", "finish")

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
                    names = sorted(os.listdir(img_dir))
                except OSError:
                    continue
                for name in names:
                    path = os.path.join(img_dir, name)
                    if os.path.isfile(path) and not name.startswith(".") and path not in seen:
                        seen.add(path)
                        img_path_ls.append(path)
            return img_path_ls, img_dir_ls, raw_dirs

    JmModuleConfig.register_plugin(EpubExportPlugin)
    return EpubExportPlugin


_PLUGIN_CLASS = None


def ensure_plugin_registered():
    """Register the ``jm_epub`` plugin once (idempotent)."""
    global _PLUGIN_CLASS
    if _PLUGIN_CLASS is None:
        _PLUGIN_CLASS = _register_plugin()
    return _PLUGIN_CLASS


def build_epub_feature(
    *,
    epub_dir: str,
    filename_rule: str,
    delete_original_file: bool,
):
    """Create the jmcomic Feature that exports the album EPUB."""
    ensure_plugin_registered()
    from jmcomic import PluginFeature

    return PluginFeature(
        "jm_epub",
        epub_dir=epub_dir,
        filename_rule=filename_rule,
        delete_original_file=delete_original_file,
    )
