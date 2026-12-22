"""Real jmcomic-backed engine implementation."""

from __future__ import annotations

import asyncio
import base64
import logging
import os
import platform
import tempfile
import time
from functools import partial
from typing import Any

import jmcomic
from jmcomic import JmAsyncDownloader

from .config import (
    build_export_features,
    build_option,
    normalize_client_config,
    normalize_download_options,
)
from .library_reader import extract_archive_pages
from .protocol import EmitFn, EngineError, friendly_error, parse_album_input

logger = logging.getLogger("jm_engine.backend")

ENGINE_VERSION = "0.2.0"


def _image_mime(data: bytes) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return "image/jpeg"


def read_cached_cover(cache_dir: str, album_id: str) -> str | None:
    """Return the cached cover as a data URL, or ``None`` when not cached."""
    cover_path = os.path.join(cache_dir, f"cover_{album_id}.bin")
    try:
        if not os.path.isfile(cover_path):
            return None
        with open(cover_path, "rb") as file:
            data = file.read(2_500_000)
        if not data:
            return None
        return f"data:{_image_mime(data)};base64,{base64.b64encode(data).decode('ascii')}"
    except OSError:
        return None


def _string_list(value: Any) -> list[str]:
    if not value:
        return []
    if isinstance(value, str):
        return [value]
    return [str(item) for item in value if str(item).strip()]


def serialize_search_page(
    result: Any, *, query: str, page: int, cache_dir: str
) -> dict[str, Any]:
    """Serialize a ``JmSearchPage`` for the download desk search panel."""
    items: list[dict[str, Any]] = []
    for album_id, info in getattr(result, "content", []) or []:
        if not isinstance(info, dict):
            info = getattr(info, "src_dict", {}) or {}
        category = info.get("category")
        category_title = None
        if isinstance(category, dict):
            category_title = str(category.get("title") or "").strip() or None
        elif category:
            category_title = str(category).strip() or None
        album_id = str(album_id)
        items.append(
            {
                "id": album_id,
                "title": str(info.get("name") or "").strip() or f"JM{album_id}",
                "author": str(info.get("author") or "").strip() or None,
                "tags": _string_list(info.get("tags"))[:8],
                "category": category_title,
                "coverDataUrl": read_cached_cover(cache_dir, album_id),
            }
        )
    total = int(getattr(result, "total", 0) or 0)
    page_size = int(getattr(result, "page_size", 0) or 0)
    page_count = int(getattr(result, "page_count", 0) or 0)
    return {
        "query": query,
        "page": page,
        "total": total,
        "pageSize": page_size,
        "pageCount": page_count,
        "items": items,
    }


def serialize_album(album: Any, cover_data_url: str | None) -> dict[str, Any]:
    chapters = []
    for episode in getattr(album, "episode_list", []) or []:
        try:
            photo_id = str(episode[0])
            index = int(episode[1])
            title = str(episode[2])
        except (IndexError, TypeError, ValueError):
            continue
        chapters.append({"id": photo_id, "index": index, "title": title})

    return {
        "id": str(album.id),
        "title": (album.name or f"JM{album.id}").strip(),
        "authors": _string_list(getattr(album, "authors", None)),
        "tags": _string_list(getattr(album, "tags", None)),
        "description": (getattr(album, "description", "") or "").strip(),
        "pageCount": int(getattr(album, "page_count", 0) or 0),
        "chapterCount": len(chapters),
        "chapters": chapters,
        "coverDataUrl": cover_data_url,
        "views": str(getattr(album, "views", "") or "") or None,
        "likes": str(getattr(album, "likes", "") or "") or None,
        "pubDate": getattr(album, "pub_date", None),
        "updateDate": getattr(album, "update_date", None),
    }


def remove_stale_stub_dirs(option: Any, album: Any) -> None:
    """Remove empty chapter directories left by jmcomic's episode-stub mkdir.

    Older runs created a directory from each album episode stub before
    ``check_photo`` refreshed the chapter title, leaving empty directories
    such as ``1-`` or ``2-第2話`` next to the real ``2-专辑名-第2話`` folders.
    Only directories derived from the stub rule that are still empty are
    removed; anything containing files is left untouched.
    """
    for index in range(len(getattr(album, "episode_list", []) or [])):
        try:
            stub = album.getindex(index)
            path = os.path.normpath(option.decide_image_save_dir(stub, ensure_exists=False))
        except Exception:
            continue
        try:
            if os.path.isdir(path) and not os.listdir(path):
                os.rmdir(path)
                logger.info("removed stale empty directory: %s", path)
        except OSError as exc:
            logger.warning("failed to remove stale directory %s: %s", path, exc)


class ProgressAsyncDownloader(JmAsyncDownloader):
    """Async downloader that reports aggregated, throttled progress events."""

    def __init__(
        self,
        option,
        *,
        task_id: str,
        emit: EmitFn,
        selected_photo_ids: set[str],
        total_images: int,
        total_photos: int,
        has_export: bool,
        export_message: str = "正在导出 PDF / ZIP…",
        **kwargs,
    ):
        super().__init__(option, **kwargs)
        self._task_id = task_id
        self._emit = emit
        self._selected_photo_ids = selected_photo_ids
        self._total_images = max(0, int(total_images))
        self._total_photos = max(0, int(total_photos))
        self._has_export = has_export
        self._export_message = export_message
        self._images_done = 0
        self._photos_done = 0
        self._failed_images = 0
        self._skipped_images = 0
        self._current_chapter: str | None = None
        self._current_image: str | None = None
        self._started = time.monotonic()
        self._last_emit = 0.0
        try:
            photo_workers = int(option.download.threading.photo)
        except Exception:
            photo_workers = 2
        # Bounds the detail refresh done before jmcomic computes a chapter's
        # save directory (see download_by_photo_detail).
        self._detail_semaphore = asyncio.Semaphore(max(1, photo_workers))

    def do_filter(self, detail):
        if getattr(detail, "is_album", lambda: False)() and self._selected_photo_ids:
            selected = []
            for index, episode in enumerate(getattr(detail, "episode_list", []) or []):
                if str(episode[0]) in self._selected_photo_ids:
                    selected.append(detail[index])
            if selected:
                return selected
        return super().do_filter(detail)

    def _payload(self, status: str, message: str | None = None) -> dict[str, Any]:
        elapsed = max(0.001, time.monotonic() - self._started)
        images_per_sec = self._images_done / elapsed
        eta = None
        if self._total_images > self._images_done and images_per_sec > 0.001:
            eta = int((self._total_images - self._images_done) / images_per_sec)
        if status == "exporting":
            percent = 99.0
        elif self._total_images > 0:
            percent = min(100.0, self._images_done / self._total_images * 100.0)
        else:
            percent = 0.0
        return {
            "taskId": self._task_id,
            "status": status,
            "imagesDone": self._images_done,
            "imagesTotal": self._total_images,
            "photosDone": self._photos_done,
            "photosTotal": self._total_photos,
            "percent": round(percent, 2),
            "imagesPerSec": round(images_per_sec, 2),
            "etaSec": eta,
            "currentChapter": self._current_chapter,
            "currentImage": self._current_image,
            "failedImages": self._failed_images,
            "skippedImages": self._skipped_images,
            "message": message,
        }

    async def _emit_progress(self, status: str = "downloading", message: str | None = None, force: bool = False):
        now = time.monotonic()
        if not force and now - self._last_emit < 0.12:
            return
        self._last_emit = now
        await self._emit("task.progress", self._payload(status, message))

    async def download_by_photo_detail(self, photo):
        # jmcomic decides and creates `photo.save_path` from the album's episode
        # stub (title is the short episode name, sometimes empty) BEFORE
        # `check_photo()` refreshes the full chapter detail (title becomes e.g.
        # "AlbumName-第2話"). Images are then written to a second directory
        # computed from the refreshed title, leaving the first one empty.
        # Refresh the detail before any directory is created so only the final
        # directory exists.
        if getattr(photo, "page_arr", None) is None or getattr(photo, "data_original_domain", None) is None:
            async with self._detail_semaphore:
                await self.client.check_photo(photo)
        await super().download_by_photo_detail(photo)

    async def before_album(self, album):
        await super().before_album(album)
        await self._emit_progress("downloading", "开始下载图片", force=True)

    async def before_photo(self, photo):
        await super().before_photo(photo)
        self._current_chapter = getattr(photo, "indextitle", None) or getattr(photo, "name", None)
        await self._emit_progress("downloading", force=True)

    async def before_image(self, image, img_save_path):
        await super().before_image(image, img_save_path)
        self._current_image = getattr(image, "filename", None)
        # jmcomic marks images that already exist on disk and hit the download
        # cache; they are skipped without any network request (after_image is
        # still called). Track them so the UI can report re-downloads.
        if getattr(image, "exists", False) and getattr(image, "cache", False):
            self._skipped_images += 1

    async def after_image(self, image, img_save_path):
        await super().after_image(image, img_save_path)
        self._images_done += 1
        await self._emit_progress("downloading")

    async def after_photo(self, photo):
        await super().after_photo(photo)
        self._photos_done += 1
        await self._emit_progress("downloading", force=True)

    async def on_image_failed(self, image, error):
        await super().on_image_failed(image, error)
        self._failed_images += 1
        logger.warning("image failed: %s -> %s", getattr(image, "download_url", "?"), error)
        await self._emit_progress("downloading", "部分图片下载失败，正在继续其余内容", force=True)

    async def after_album(self, album):
        if self._has_export:
            await self._emit_progress("exporting", self._export_message, force=True)
        await super().after_album(album)


class RealBackend:
    def __init__(self, emit: EmitFn):
        self._emit = emit
        self._controls: dict[str, Any] = {}
        self._tasks: dict[str, asyncio.Task] = {}

    async def health(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return {
            "name": "JMComic Engine",
            "version": ENGINE_VERSION,
            "protocol": 1,
            "jmcomicVersion": getattr(jmcomic, "__version__", "unknown"),
            "pythonVersion": platform.python_version(),
            "capabilities": ["preview", "search", "download", "cancel", "pdf", "epub", "zip", "library"],
            "mock": False,
        }

    async def search_album(self, params: dict[str, Any]) -> dict[str, Any]:
        query = str(params.get("query") or "").strip()
        if not query:
            raise EngineError("INVALID_INPUT", "请输入要搜索的标题关键词。")
        try:
            page = max(1, int(params.get("page") or 1))
        except (TypeError, ValueError):
            page = 1
        try:
            main_tag = int(params.get("mainTag") or 0)
        except (TypeError, ValueError):
            main_tag = 0
        client_cfg = normalize_client_config(params)
        cache_dir = str(params.get("cacheDir") or params.get("cache_dir") or tempfile.gettempdir())
        os.makedirs(cache_dir, exist_ok=True)
        option = build_option(client_cfg)

        async with option.new_jm_async_client() as client:
            searchers = {
                0: client.search_site,
                1: client.search_work,
                2: client.search_author,
                3: client.search_tag,
            }
            searcher = searchers.get(main_tag)
            if searcher is None:
                raise EngineError("INVALID_OPTIONS", "未知的搜索类型。")
            result = await searcher(query, page=page)
        return serialize_search_page(result, query=query, page=page, cache_dir=cache_dir)

    async def library_archive_pages(self, params: dict[str, Any]) -> dict[str, Any]:
        archive_path = str(params.get("archivePath") or params.get("archive_path") or "").strip()
        if not archive_path:
            raise EngineError("INVALID_REQUEST", "缺少压缩包路径。")
        cache_dir = str(params.get("cacheDir") or params.get("cache_dir") or tempfile.gettempdir())
        try:
            return extract_archive_pages(archive_path, cache_dir)
        except FileNotFoundError:
            raise EngineError("FILE_NOT_FOUND", "压缩包不存在，可能已被移动或删除。")
        except (ValueError, OSError) as exc:
            raise EngineError("ARCHIVE_ERROR", "无法读取该压缩包，文件可能已损坏。", str(exc))

    async def preview_album(self, params: dict[str, Any]) -> dict[str, Any]:
        album_id = parse_album_input(str(params.get("input") or ""))
        client_cfg = normalize_client_config(params)
        cache_dir = str(params.get("cacheDir") or params.get("cache_dir") or tempfile.gettempdir())
        os.makedirs(cache_dir, exist_ok=True)
        option = build_option(client_cfg)

        async with option.new_jm_async_client() as client:
            album = await client.get_album_detail(album_id)
            cover = await self._load_cover(client, str(album.id), cache_dir)
        return serialize_album(album, cover)

    async def _load_cover(self, client: Any, album_id: str, cache_dir: str) -> str | None:
        cover_path = os.path.join(cache_dir, f"cover_{album_id}.bin")
        try:
            if not os.path.exists(cover_path) or os.path.getsize(cover_path) == 0:
                # jmcomic picks the image writer from the target suffix and
                # rejects unknown ones such as ".bin", so download to a
                # temporary image path and move it into the cache slot.
                temp_path = f"{cover_path}.download.jpg"
                try:
                    await client.download_album_cover(album_id, temp_path, size="_3x4")
                    os.replace(temp_path, cover_path)
                finally:
                    if os.path.exists(temp_path):
                        try:
                            os.remove(temp_path)
                        except OSError:
                            pass
            with open(cover_path, "rb") as file:
                data = file.read(2_500_000)
            if not data:
                return None
            mime = _image_mime(data)
            return f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"
        except Exception as exc:  # Cover failure should never block preview.
            logger.warning("cover fetch failed for %s: %s", album_id, exc)
            return None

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
        client_cfg = normalize_client_config(options)
        control = jmcomic.DownloadControl()
        self._controls[task_id] = control
        task = asyncio.create_task(
            self._run_download(task_id, album_id, selected, options, client_cfg, control)
        )
        self._tasks[task_id] = task
        task.add_done_callback(lambda _task: self._cleanup_task(task_id))
        return {"taskId": task_id, "accepted": True}

    async def cancel(self, params: dict[str, Any]) -> dict[str, Any]:
        task_id = str(params.get("taskId") or params.get("task_id") or "").strip()
        control = self._controls.get(task_id)
        if control is None:
            return {"taskId": task_id, "cancelled": False}
        control.cancel("用户取消下载")
        return {"taskId": task_id, "cancelled": True}

    def _cleanup_task(self, task_id: str) -> None:
        self._controls.pop(task_id, None)
        self._tasks.pop(task_id, None)

    async def _emit_cancelled(self, task_id: str, started: float) -> None:
        await self._emit(
            "task.cancelled",
            {
                "taskId": task_id,
                "message": "已取消下载，已完成的图片会保留在本地。",
                "durationSec": round(time.monotonic() - started, 2),
            },
        )

    async def _run_download(
        self,
        task_id: str,
        album_id: str,
        selected_chapters: list[str],
        options: dict[str, Any],
        client_cfg: dict[str, Any],
        control: Any,
    ) -> None:
        started = time.monotonic()
        try:
            await self._emit(
                "task.progress",
                {
                    "taskId": task_id,
                    "status": "resolving",
                    "imagesDone": 0,
                    "imagesTotal": 0,
                    "photosDone": 0,
                    "photosTotal": len(selected_chapters),
                    "percent": 0.0,
                    "imagesPerSec": 0.0,
                    "etaSec": None,
                    "currentChapter": None,
                    "currentImage": None,
                    "failedImages": 0,
                    "message": "正在读取漫画信息…",
                },
            )

            option = build_option(client_cfg, options)
            selected_ids: list[str] = []
            total_images = 0

            async with option.new_jm_async_client() as client:
                album = await client.get_album_detail(album_id)
                if control.is_cancelled:
                    await self._emit_cancelled(task_id, started)
                    return
                all_ids = [str(episode[0]) for episode in (album.episode_list or [])]
                if selected_chapters:
                    wanted = set(selected_chapters)
                    selected_ids = [pid for pid in all_ids if pid in wanted]
                if not selected_ids:
                    selected_ids = all_ids
                if not selected_ids:
                    raise EngineError("EMPTY_ALBUM", "该作品没有可下载的章节。")

                semaphore = asyncio.Semaphore(4)

                async def resolve(photo_id: str):
                    async with semaphore:
                        return await client.get_photo_detail(photo_id, False)

                pending = [asyncio.create_task(resolve(photo_id)) for photo_id in selected_ids]
                resolved = 0
                try:
                    for future in asyncio.as_completed(pending):
                        if control.is_cancelled:
                            for item in pending:
                                item.cancel()
                            await self._emit_cancelled(task_id, started)
                            return
                        photo = await future
                        resolved += 1
                        total_images += len(photo)
                        await self._emit(
                            "task.progress",
                            {
                                "taskId": task_id,
                                "status": "resolving",
                                "imagesDone": 0,
                                "imagesTotal": total_images,
                                "photosDone": 0,
                                "photosTotal": len(selected_ids),
                                "percent": round(min(4.0, resolved / len(selected_ids) * 4.0), 2),
                                "imagesPerSec": 0.0,
                                "etaSec": None,
                                "currentChapter": None,
                                "currentImage": None,
                                "failedImages": 0,
                                "message": f"正在解析章节 {resolved}/{len(selected_ids)}",
                            },
                        )
                finally:
                    for item in pending:
                        if not item.done():
                            item.cancel()
                    await asyncio.gather(*pending, return_exceptions=True)

            if control.is_cancelled:
                await self._emit_cancelled(task_id, started)
                return

            remove_stale_stub_dirs(option, album)
            features = build_export_features(options)
            export_targets = [
                name
                for enabled, name in (
                    (options["export_pdf"], "PDF"),
                    (options["export_epub"], "EPUB"),
                    (options["export_zip"], "ZIP"),
                )
                if enabled
            ]
            export_message = f"正在导出 {' / '.join(export_targets)}…"
            if options["export_pdf"] and options["pdf_layout"] == "seamless":
                export_message = f"正在拼接无缝长页并导出 {' / '.join(export_targets)}…"
            downloader = partial(
                ProgressAsyncDownloader,
                task_id=task_id,
                emit=self._emit,
                selected_photo_ids=set(selected_ids),
                total_images=total_images,
                total_photos=len(selected_ids),
                has_export=bool(features),
                export_message=export_message,
            )
            result = await jmcomic.download_album_async(
                album_id,
                option=option,
                downloader=downloader,
                extra=features,
                control=control,
                check_exception=False,
                login=False,
            )

            failed_images = len(getattr(result.downloader, "download_failed_image", []) or [])
            failed_photos = len(getattr(result.downloader, "download_failed_photo", []) or [])
            skipped_images = int(getattr(result.downloader, "_skipped_images", 0) or 0)
            manifest = result.manifest
            image_files = list(getattr(manifest, "image_filepath_list", []) or [])
            export_dict = getattr(manifest, "export_filepath_dict", {}) or {}
            export_files = [
                os.path.normpath(str(path))
                for paths in export_dict.values()
                for path in paths
            ]
            output_dir = os.path.normpath(
                str(getattr(result.detail, "save_path", None) or options["download_dir"])
            )
            status = "completed_with_errors" if (failed_images or failed_photos) else "completed"
            skipped_note = f"；{skipped_images} 张已存在，已跳过" if skipped_images else ""
            message = (
                f"下载完成{skipped_note}"
                if status == "completed"
                else f"下载完成，但有 {failed_images} 张图片、{failed_photos} 个章节失败{skipped_note}"
            )
            await self._emit(
                "task.completed",
                {
                    "taskId": task_id,
                    "status": status,
                    "outputDir": output_dir,
                    "exportFiles": export_files,
                    "imagesDownloaded": len(image_files),
                    "failedImages": failed_images,
                    "failedPhotos": failed_photos,
                    "skippedImages": skipped_images,
                    "durationSec": round(time.monotonic() - started, 2),
                    "message": message,
                },
            )
        except jmcomic.DownloadCancelledException:
            await self._emit_cancelled(task_id, started)
        except asyncio.CancelledError:
            await self._emit_cancelled(task_id, started)
        except Exception as exc:
            logger.exception("download task %s failed", task_id)
            error = friendly_error(exc)
            await self._emit("task.failed", {"taskId": task_id, "error": error.to_dict()})

    async def close(self) -> None:
        for control in list(self._controls.values()):
            try:
                control.cancel("引擎正在关闭")
            except Exception:
                pass
        tasks = [task for task in self._tasks.values() if not task.done()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()
        self._controls.clear()
