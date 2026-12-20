"""In-memory mock backend for UI development, screenshots and protocol tests."""

from __future__ import annotations

import asyncio
import base64
import os
import time
import zipfile
from typing import Any
from urllib.parse import quote

from .config import normalize_download_options
from .protocol import EmitFn, EngineError, parse_album_input

MOCK_CHAPTER_TITLES = [
    "潮汐车站",
    "玻璃海",
    "第七码头",
    "慢速流星",
    "无声邮局",
    "归航",
]
MOCK_CHAPTER_PAGES = [8, 7, 8, 7, 8, 8]
MOCK_DESCRIPTION = (
    "在群星之间送信的邮差，沿着旧航线拜访六座漂浮城市。"
    "每一封信都指向一段被遗忘的往事，也把他带向更远的归途。"
)
MOCK_SEARCH_CATALOG = [
    ("350234", "星海邮差", "林川", ["科幻", "公路", "治愈"], "短篇"),
    ("350235", "星海邮差 · 番外集", "林川", ["科幻", "日常"], "短篇"),
    ("422866", "夏日頌歌", "白川遥", ["青春", "音乐"], "连载"),
    ("310311", "潮汐车站", "森下明", ["奇幻", "悬疑"], "连载"),
    ("360188", "玻璃海来信", "叶澄", ["治愈", "奇幻"], "短篇"),
    ("371920", "无声邮局", "林川", ["悬疑", "都市"], "连载"),
]


def _mock_cover(title: str, album_id: str) -> str:
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="480" height="640" viewBox="0 0 480 640">
<rect width="480" height="640" fill="#EFE6D6"/>
<rect x="28" y="28" width="424" height="584" fill="none" stroke="#1E1B18" stroke-width="2"/>
<circle cx="330" cy="176" r="92" fill="#B4472C"/>
<path d="M28 420 C 140 356, 250 472, 452 388 L452 612 L28 612 Z" fill="#1E1B18"/>
<path d="M28 468 C 150 410, 272 512, 452 440" fill="none" stroke="#EFE6D6" stroke-width="3"/>
<path d="M28 498 C 160 446, 280 538, 452 474" fill="none" stroke="#EFE6D6" stroke-width="2"/>
<text x="58" y="112" font-family="Georgia, 'Songti SC', serif" font-size="18" letter-spacing="4" fill="#1E1B18">JM · DEMO EDITION</text>
<text x="58" y="318" font-family="Georgia, 'Songti SC', 'SimSun', serif" font-size="58" font-weight="600" fill="#1E1B18">{title}</text>
<text x="60" y="360" font-family="'Segoe UI', sans-serif" font-size="20" fill="#6A6157">星海之间，见字如面</text>
<text x="58" y="584" font-family="'Segoe UI', sans-serif" font-size="18" letter-spacing="2" fill="#EFE6D6">JM{album_id} / SIX CHAPTERS</text>
</svg>"""
    return "data:image/svg+xml;base64," + base64.b64encode(svg.encode("utf-8")).decode("ascii")


def _write_minimal_epub(path: str, title: str = "JMComic Desk 演示") -> None:
    container = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="OEBPS/content.opf" '
        'media-type="application/oebps-package+xml"/></rootfiles></container>'
    )
    opf = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        '<dc:identifier id="bookid">urn:uuid:00000000-0000-4000-8000-000000000000</dc:identifier>'
        f"<dc:title>{title}</dc:title><dc:language>zh-CN</dc:language>"
        '<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>'
        '<meta property="rendition:layout">pre-paginated</meta></metadata>'
        '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
        '<item id="page1" href="page1.xhtml" media-type="application/xhtml+xml"/></manifest>'
        '<spine><itemref idref="page1"/></spine></package>'
    )
    nav = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">'
        '<head><meta charset="utf-8"/><title>目录</title></head><body><nav epub:type="toc" id="toc">'
        '<ol><li><a href="page1.xhtml">演示章节</a></li></ol></nav></body></html>'
    )
    page = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><meta charset="utf-8"/>'
        '<title>演示页面</title><meta name="viewport" content="width=1200, height=1700"/></head>'
        "<body><p>JMComic Desk 演示模式导出文件</p></body></html>"
    )
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        archive.writestr("META-INF/container.xml", container, compress_type=zipfile.ZIP_DEFLATED)
        archive.writestr("OEBPS/content.opf", opf, compress_type=zipfile.ZIP_DEFLATED)
        archive.writestr("OEBPS/nav.xhtml", nav, compress_type=zipfile.ZIP_DEFLATED)
        archive.writestr("OEBPS/page1.xhtml", page, compress_type=zipfile.ZIP_DEFLATED)


def _write_minimal_pdf(path: str) -> None:
    content = "BT /F1 18 Tf 56 760 Td (JMComic Desk - demo export) Tj ET"
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        f"<< /Length {len(content)} >>\nstream\n{content}\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    output = "%PDF-1.4\n"
    offsets = [0]
    for index, body in enumerate(objects, start=1):
        offsets.append(len(output.encode("ascii")))
        output += f"{index} 0 obj\n{body}\nendobj\n"
    xref_pos = len(output.encode("ascii"))
    output += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n"
    for offset in offsets[1:]:
        output += f"{offset:010d} 00000 n \n"
    output += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n"
    )
    with open(path, "w", encoding="ascii") as file:
        file.write(output)


class MockBackend:
    def __init__(self, emit: EmitFn):
        self._emit = emit
        self._tasks: dict[str, asyncio.Task] = {}
        self._cancelled: set[str] = set()

    async def health(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return {
            "name": "JMComic Engine (mock)",
            "version": "0.1.0-mock",
            "protocol": 1,
            "jmcomicVersion": "mock",
            "pythonVersion": "mock",
            "capabilities": ["preview", "search", "download", "cancel", "pdf", "epub", "zip", "library"],
            "mock": True,
        }

    async def search_album(self, params: dict[str, Any]) -> dict[str, Any]:
        query = str(params.get("query") or "").strip()
        if not query:
            raise EngineError("INVALID_INPUT", "请输入要搜索的标题关键词。")
        try:
            page = max(1, int(params.get("page") or 1))
        except (TypeError, ValueError):
            page = 1
        main_tag = int(params.get("mainTag") or 0)
        await asyncio.sleep(0.4)
        needle = query.casefold()
        matches = []
        for album_id, title, author, tags, category in MOCK_SEARCH_CATALOG:
            haystack = " ".join([title, author, *tags]).casefold()
            if main_tag == 1 and needle not in title.casefold():
                continue
            if main_tag == 2 and needle not in author.casefold():
                continue
            if main_tag == 3 and not any(needle in tag.casefold() for tag in tags):
                continue
            if main_tag == 0 and needle not in haystack:
                continue
            matches.append(
                {
                    "id": album_id,
                    "title": title,
                    "author": author,
                    "tags": list(tags),
                    "category": category,
                    "coverDataUrl": _mock_cover(title, album_id),
                }
            )
        page_size = 4
        total = len(matches)
        start = (page - 1) * page_size
        return {
            "query": query,
            "page": page,
            "total": total,
            "pageSize": page_size,
            "pageCount": (total + page_size - 1) // page_size,
            "items": matches[start : start + page_size],
        }

    async def library_archive_pages(self, params: dict[str, Any]) -> dict[str, Any]:
        raise EngineError("UNSUPPORTED", "演示模式不支持读取压缩包，请直接使用书架中的演示章节。")

    async def preview_album(self, params: dict[str, Any]) -> dict[str, Any]:
        raw = str(params.get("input") or "")
        album_id = parse_album_input(raw)
        if album_id == "0":
            raise EngineError("ALBUM_NOT_FOUND", "未找到该漫画或章节，请检查编号是否正确。")
        await asyncio.sleep(0.45)
        chapters = []
        for index, title in enumerate(MOCK_CHAPTER_TITLES, start=1):
            chapters.append(
                {
                    "id": f"{album_id}{index:02d}",
                    "index": index,
                    "title": title,
                }
            )
        return {
            "id": album_id,
            "title": "星海邮差",
            "authors": ["林川"],
            "tags": ["科幻", "公路", "治愈", "短篇"],
            "description": MOCK_DESCRIPTION,
            "pageCount": sum(MOCK_CHAPTER_PAGES),
            "chapterCount": len(chapters),
            "chapters": chapters,
            "coverDataUrl": _mock_cover("星海邮差", album_id),
            "views": "12.4K",
            "likes": "986",
            "pubDate": "2026-11-02",
            "updateDate": "2026-12-14",
        }

    async def download(self, params: dict[str, Any]) -> dict[str, Any]:
        task_id = str(params.get("taskId") or params.get("task_id") or "").strip()
        if not task_id:
            raise EngineError("INVALID_REQUEST", "缺少任务编号。")
        existing = self._tasks.get(task_id)
        if existing is not None and not existing.done():
            raise EngineError("TASK_EXISTS", "该下载任务已经在运行。")
        album_id = parse_album_input(str(params.get("input") or ""))
        selected = [str(item) for item in (params.get("selectedChapters") or [])]
        options = normalize_download_options(params.get("options") or {})
        self._cancelled.discard(task_id)
        task = asyncio.create_task(self._run(task_id, album_id, selected, options))
        self._tasks[task_id] = task
        task.add_done_callback(lambda _task: self._tasks.pop(task_id, None))
        return {"taskId": task_id, "accepted": True}

    async def cancel(self, params: dict[str, Any]) -> dict[str, Any]:
        task_id = str(params.get("taskId") or params.get("task_id") or "").strip()
        task = self._tasks.get(task_id)
        if task is None or task.done():
            return {"taskId": task_id, "cancelled": False}
        self._cancelled.add(task_id)
        return {"taskId": task_id, "cancelled": True}

    async def _progress(self, task_id: str, **fields: Any) -> None:
        payload = {
            "taskId": task_id,
            "status": "downloading",
            "imagesDone": 0,
            "imagesTotal": 0,
            "photosDone": 0,
            "photosTotal": 0,
            "percent": 0.0,
            "imagesPerSec": 0.0,
            "etaSec": None,
            "currentChapter": None,
            "currentImage": None,
            "failedImages": 0,
            "message": None,
        }
        payload.update(fields)
        await self._emit("task.progress", payload)

    async def _run(self, task_id: str, album_id: str, selected: list[str], options: dict[str, Any]) -> None:
        started = time.monotonic()
        try:
            chapters = [
                {
                    "id": f"{album_id}{index:02d}",
                    "index": index,
                    "title": title,
                    "pages": MOCK_CHAPTER_PAGES[index - 1],
                }
                for index, title in enumerate(MOCK_CHAPTER_TITLES, start=1)
            ]
            if selected:
                wanted = set(selected)
                chapters = [chapter for chapter in chapters if chapter["id"] in wanted]
            if not chapters:
                chapters = chapters[:1]
            total_images = sum(chapter["pages"] for chapter in chapters)
            photos_total = len(chapters)

            resolved = 0
            running_total = 0
            for chapter in chapters:
                if task_id in self._cancelled:
                    await self._emit_cancelled(task_id, started)
                    return
                await asyncio.sleep(0.09)
                resolved += 1
                running_total += chapter["pages"]
                await self._progress(
                    task_id,
                    status="resolving",
                    imagesTotal=running_total,
                    photosTotal=photos_total,
                    percent=round(min(4.0, resolved / photos_total * 4.0), 2),
                    message=f"正在解析章节 {resolved}/{photos_total}",
                )

            await self._progress(
                task_id,
                status="downloading",
                imagesTotal=total_images,
                photosTotal=photos_total,
                percent=4.0,
                message="开始下载图片",
            )

            done = 0
            photos_done = 0
            for chapter in chapters:
                for page in range(1, chapter["pages"] + 1):
                    if task_id in self._cancelled:
                        await self._emit_cancelled(task_id, started)
                        return
                    await asyncio.sleep(0.065)
                    done += 1
                    elapsed = max(0.001, time.monotonic() - started)
                    speed = done / elapsed
                    eta = int((total_images - done) / speed) if speed > 0.001 and done < total_images else 0
                    await self._progress(
                        task_id,
                        status="downloading",
                        imagesDone=done,
                        imagesTotal=total_images,
                        photosDone=photos_done,
                        photosTotal=photos_total,
                        percent=round(4.0 + 95.0 * done / total_images, 2),
                        imagesPerSec=round(speed, 2),
                        etaSec=eta,
                        currentChapter=f"第{chapter['index']}话 {chapter['title']}",
                        currentImage=f"{page:03d}.jpg",
                    )
                photos_done += 1

            export_files: list[str] = []
            if options["export_pdf"] or options["export_epub"] or options["export_zip"]:
                await self._progress(
                    task_id,
                    status="exporting",
                    imagesDone=done,
                    imagesTotal=total_images,
                    photosDone=photos_done,
                    photosTotal=photos_total,
                    percent=99.5,
                    imagesPerSec=0.0,
                    etaSec=0,
                    currentChapter=None,
                    currentImage=None,
                    message="正在导出 PDF / EPUB / ZIP…",
                )
                await asyncio.sleep(0.8)

            output_dir = os.path.join(options["download_dir"], f"[JM{album_id}] 星海邮差")
            os.makedirs(output_dir, exist_ok=True)
            with open(os.path.join(output_dir, "演示模式说明.txt"), "w", encoding="utf-8") as file:
                file.write("这是 JMComic Desk 演示模式生成的文件，不是真实下载内容。\n")
            base_name = f"[JM{album_id}]星海邮差"
            if options["export_pdf"]:
                pdf_path = os.path.join(options["download_dir"], base_name + ".pdf")
                _write_minimal_pdf(pdf_path)
                export_files.append(pdf_path)
            if options["export_epub"]:
                epub_path = os.path.join(options["download_dir"], base_name + ".epub")
                _write_minimal_epub(epub_path)
                export_files.append(epub_path)
            if options["export_zip"]:
                zip_path = os.path.join(options["download_dir"], base_name + ".zip")
                with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as archive:
                    archive.writestr("README.txt", "JMComic Desk 演示模式导出文件\n")
                export_files.append(zip_path)

            await self._emit(
                "task.completed",
                {
                    "taskId": task_id,
                    "status": "completed",
                    "outputDir": output_dir,
                    "exportFiles": export_files,
                    "imagesDownloaded": total_images,
                    "failedImages": 0,
                    "failedPhotos": 0,
                    "skippedImages": 0,
                    "durationSec": round(time.monotonic() - started, 2),
                    "message": "下载完成（演示模式）",
                },
            )
        except asyncio.CancelledError:
            await self._emit_cancelled(task_id, started)
        except Exception as exc:
            await self._emit(
                "task.failed",
                {
                    "taskId": task_id,
                    "error": {"code": "MOCK_ERROR", "message": "演示模式任务失败。", "detail": str(exc)},
                },
            )

    async def _emit_cancelled(self, task_id: str, started: float) -> None:
        await self._emit(
            "task.cancelled",
            {
                "taskId": task_id,
                "message": "已取消下载，已完成的图片会保留在本地。",
                "durationSec": round(time.monotonic() - started, 2),
            },
        )

    async def close(self) -> None:
        tasks = [task for task in self._tasks.values() if not task.done()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()
        self._cancelled.clear()
