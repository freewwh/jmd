from __future__ import annotations

import asyncio
import io
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jm_engine.config import (  # noqa: E402
    build_export_features,
    build_option_yaml,
    normalize_client_config,
    normalize_download_options,
)
from jm_engine.mock_backend import MockBackend  # noqa: E402
from jm_engine.epub_export import build_epub_bytes, build_epub_feature  # noqa: E402
from jm_engine.export_utils import (  # noqa: E402
    collect_merged_groups,
    label_from_folder,
    parse_chapter_folder,
)
from jm_engine.library_reader import extract_archive_pages  # noqa: E402
from jm_engine.pdf_export import (  # noqa: E402
    MAX_PAGE_HEIGHT_PT,
    build_pdf_feature,
    convert_groups_to_pdf,
    normalize_pdf_layout,
    plan_sheets,
    stitch_chapter_sheets,
)
from jm_engine.protocol import EngineError, parse_album_input  # noqa: E402
from jm_engine.zip_export import build_zip_bytes, build_zip_feature  # noqa: E402


class ParseInputTests(unittest.TestCase):
    def test_accepts_plain_and_prefixed_ids(self):
        self.assertEqual(parse_album_input("350234"), "350234")
        self.assertEqual(parse_album_input(" JM 350234 "), "350234")
        self.assertEqual(parse_album_input("jm350234"), "350234")
        self.assertEqual(parse_album_input("作品 350234"), "350234")

    def test_accepts_album_urls(self):
        self.assertEqual(parse_album_input("https://18comic.vip/album/350234/"), "350234")
        self.assertEqual(parse_album_input("https://example.com/album/422866?from=share"), "422866")

    def test_rejects_photo_url_and_empty(self):
        with self.assertRaises(EngineError) as ctx:
            parse_album_input("https://18comic.vip/photo/350234/")
        self.assertEqual(ctx.exception.code, "UNSUPPORTED_LINK")
        with self.assertRaises(EngineError) as ctx2:
            parse_album_input("   ")
        self.assertEqual(ctx2.exception.code, "INVALID_INPUT")


class OptionTests(unittest.TestCase):
    def test_clamps_concurrency_and_formats(self):
        opts = normalize_download_options(
            {
                "downloadDir": "C:/tmp/jm-test",
                "imageFormat": "jpg",
                "imageConcurrency": 99,
                "photoConcurrency": 0,
                "namingPreset": "title",
            }
        )
        self.assertEqual(opts["image_suffix"], ".jpg")
        self.assertEqual(opts["image_concurrency"], 20)
        self.assertEqual(opts["photo_concurrency"], 1)
        self.assertIn("{Atitle}", opts["dir_rule"])

    def test_delete_original_is_safe_with_multiple_exports(self):
        opts = normalize_download_options(
            {
                "downloadDir": "C:/tmp/jm-test",
                "exportPdf": True,
                "exportZip": True,
                "keepOriginals": False,
            }
        )
        self.assertFalse(opts["delete_original"])
        single = normalize_download_options(
            {
                "downloadDir": "C:/tmp/jm-test",
                "exportPdf": True,
                "keepOriginals": False,
            }
        )
        self.assertTrue(single["delete_original"])

    def test_proxy_validation(self):
        client = normalize_client_config({"proxyMode": "none"})
        self.assertIsNone(client["proxy"])
        client = normalize_client_config({"proxyMode": "custom", "proxyUrl": "127.0.0.1:7890"})
        self.assertEqual(client["proxy"], "127.0.0.1:7890")
        with self.assertRaises(EngineError):
            normalize_client_config({"proxyMode": "custom", "proxyUrl": "not a proxy"})

    def test_option_yaml_contains_expected_values(self):
        client = normalize_client_config({"clientImpl": "html", "proxyMode": "system"})
        opts = normalize_download_options(
            {
                "downloadDir": "C:/tmp/jm-test",
                "imageFormat": "png",
                "exportPdf": True,
                "keepOriginals": True,
                "imageConcurrency": 6,
                "photoConcurrency": 2,
            }
        )
        text = build_option_yaml(client, opts)
        self.assertIn("impl: html", text)
        self.assertIn("suffix: .png", text)
        self.assertIn("image: 6", text)
        self.assertIn("photo: 2", text)
        self.assertIn("cache: level_option", text)
        feature = build_export_features(opts)
        self.assertIsNotNone(feature)

    def test_pdf_layout_option(self):
        self.assertEqual(normalize_pdf_layout(None), "standard")
        self.assertEqual(normalize_pdf_layout("seamless"), "seamless")
        self.assertEqual(normalize_pdf_layout("bogus"), "standard")
        default = normalize_download_options({"downloadDir": "C:/tmp/jm-test", "exportPdf": True})
        self.assertEqual(default["pdf_layout"], "standard")
        seamless = normalize_download_options(
            {"downloadDir": "C:/tmp/jm-test", "exportPdf": True, "pdfLayout": "seamless"}
        )
        self.assertEqual(seamless["pdf_layout"], "seamless")
        feature = build_export_features(seamless)
        self.assertEqual(feature.plugin_key, "jm_pdf")
        self.assertEqual(feature.kwargs["layout"], "seamless")

    def test_epub_export_option(self):
        default = normalize_download_options({"downloadDir": "C:/tmp/jm-test"})
        self.assertFalse(default["export_epub"])
        opts = normalize_download_options(
            {"downloadDir": "C:/tmp/jm-test", "exportEpub": True, "keepOriginals": False}
        )
        self.assertTrue(opts["export_epub"])
        self.assertTrue(opts["delete_original"])
        feature = build_export_features(opts)
        self.assertEqual(feature.plugin_key, "jm_epub")
        # Two exporters must never delete originals.
        both = normalize_download_options(
            {
                "downloadDir": "C:/tmp/jm-test",
                "exportPdf": True,
                "exportEpub": True,
                "keepOriginals": False,
            }
        )
        self.assertFalse(both["delete_original"])
        chain = build_export_features(both).to_list()
        self.assertEqual([item.plugin_key for item in chain], ["jm_pdf", "jm_epub"])


class MockBackendTests(unittest.TestCase):
    def test_preview_and_download_events(self):
        async def scenario():
            events = []

            async def emit(event, data):
                events.append((event, data))

            backend = MockBackend(emit)
            album = await backend.preview_album({"input": "350234"})
            self.assertEqual(album["id"], "350234")
            self.assertEqual(album["chapterCount"], 6)
            self.assertTrue(album["coverDataUrl"].startswith("data:image/svg+xml;base64,"))

            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
                selected = [album["chapters"][0]["id"], album["chapters"][1]["id"]]
                await backend.download(
                    {
                        "taskId": "t1",
                        "input": "350234",
                        "selectedChapters": selected,
                        "options": {
                            "downloadDir": tmp,
                            "exportPdf": True,
                            "exportEpub": True,
                            "exportZip": True,
                            "keepOriginals": True,
                        },
                    }
                )
                for _ in range(100):
                    if any(e[0] in {"task.completed", "task.failed", "task.cancelled"} for e in events):
                        break
                    await asyncio.sleep(0.05)
                terminal = [e for e in events if e[0] in {"task.completed", "task.failed", "task.cancelled"}]
                self.assertTrue(terminal, "mock download did not reach a terminal state")
                self.assertEqual(terminal[-1][0], "task.completed")
                self.assertEqual(terminal[-1][1]["imagesDownloaded"], 15)
                exports = terminal[-1][1]["exportFiles"]
                self.assertTrue(any(path.endswith(".pdf") for path in exports))
                self.assertTrue(any(path.endswith(".epub") for path in exports))
                self.assertTrue(any(path.endswith(".zip") for path in exports))
                await backend.close()

        asyncio.run(scenario())


class DirectoryHygieneTests(unittest.TestCase):
    def _make_album(self, name="夏日頌歌", episodes=None):
        from jmcomic import JmAlbumDetail

        episodes = episodes or [("1001", "1", ""), ("1002", "2", "第2話")]
        return JmAlbumDetail(
            album_id="1231152",
            scramble_id="0",
            name=name,
            episode_list=episodes,
            page_count=10,
            pub_date="",
            update_date="",
            likes="",
            views="",
            comment_count=0,
            works=[],
            actors=[],
            authors=[],
            tags=[],
        )

    def test_removes_empty_stub_directories_only(self):
        from unittest.mock import patch

        from jm_engine.backend import remove_stale_stub_dirs
        from jm_engine.config import build_option

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            options = normalize_download_options({"downloadDir": tmp, "namingPreset": "title"})
            option = build_option(normalize_client_config({}), options)
            album = self._make_album()

            stub_empty = os.path.join(tmp, "[JM1231152] 夏日頌歌", "1-")
            stub_empty2 = os.path.join(tmp, "[JM1231152] 夏日頌歌", "2-第2話")
            real_dir = os.path.join(tmp, "[JM1231152] 夏日頌歌", "2-夏日頌歌-第2話")
            non_empty_stub = os.path.join(tmp, "[JM1231152] 夏日頌歌", "1-第1話")
            for path in (stub_empty, stub_empty2, real_dir, non_empty_stub):
                os.makedirs(path, exist_ok=True)
            with open(os.path.join(real_dir, "00001.webp"), "wb") as fh:
                fh.write(b"img")
            with open(os.path.join(non_empty_stub, "00001.webp"), "wb") as fh:
                fh.write(b"img")

            removed = []

            def fake_rmdir(path):
                removed.append(os.path.normcase(os.path.normpath(path)))

            # The sandbox blocks real rmdir on workspace dirs; assert the
            # selection logic instead of relying on the filesystem.
            with patch("jm_engine.backend.os.rmdir", side_effect=fake_rmdir):
                remove_stale_stub_dirs(option, album)

            self.assertIn(os.path.normcase(os.path.normpath(stub_empty)), removed)
            self.assertIn(os.path.normcase(os.path.normpath(stub_empty2)), removed)
            self.assertNotIn(os.path.normcase(os.path.normpath(real_dir)), removed)
            self.assertNotIn(os.path.normcase(os.path.normpath(non_empty_stub)), removed)

    def test_refreshes_photo_detail_before_computing_save_dir(self):
        from unittest.mock import patch

        from jm_engine.backend import ProgressAsyncDownloader
        from jmcomic import JmAsyncDownloader

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            options = normalize_download_options({"downloadDir": tmp, "namingPreset": "title"})
            from jm_engine.config import build_option

            option = build_option(normalize_client_config({}), options)
            album = self._make_album()
            photo = album.getindex(1)  # stub title is "第2話"

            class FakeClient:
                async def check_photo(self, target):
                    target.name = "夏日頌歌-第2話"
                    target.page_arr = ["00001.webp"]
                    target.data_original_domain = "https://example.invalid"

            async def fake_super(self, target):
                # At this point jmcomic would create the save directory from target.name.
                self.captured_name = target.name
                return None

            async def scenario():
                async def emit(event, data):
                    return None

                downloader = ProgressAsyncDownloader(
                    option,
                    task_id="t1",
                    emit=emit,
                    selected_photo_ids={"1002"},
                    total_images=1,
                    total_photos=1,
                    has_export=False,
                )
                downloader.client = FakeClient()
                with patch.object(JmAsyncDownloader, "download_by_photo_detail", fake_super):
                    await downloader.download_by_photo_detail(photo)
                return downloader.captured_name

            captured = asyncio.run(scenario())
            self.assertEqual(captured, "夏日頌歌-第2話")


class PdfExportTests(unittest.TestCase):
    @staticmethod
    def _make_images(folder: str, count: int, size=(600, 850), dpi=None) -> list[str]:
        from PIL import Image

        os.makedirs(folder, exist_ok=True)
        paths = []
        for index in range(count):
            path = os.path.join(folder, f"{index:03d}.jpg")
            save_kwargs = {"quality": 90}
            if dpi:
                save_kwargs["dpi"] = dpi
            Image.new("RGB", size, (235, 235, 235)).save(path, "JPEG", **save_kwargs)
            paths.append(path)
        return paths

    @staticmethod
    def _outline(pdf) -> list[tuple[str, int]]:
        result = []
        with pdf.open_outline() as outline:
            for item in outline.root:
                destination = item.destination
                if destination is None and item.action is not None:
                    # pypdf writes bookmarks as /A GoTo actions (/D array).
                    destination = item.action.get("/D")
                target = destination[0]
                page_index = next(
                    index
                    for index, page in enumerate(pdf.pages)
                    if page.obj.objgen == target.objgen
                )
                result.append((str(item.title), page_index))
        return result

    def test_standard_layout_ignores_embedded_dpi(self):
        import pikepdf

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            paths = self._make_images(os.path.join(tmp, "a"), 2, dpi=(72, 72))
            paths += self._make_images(os.path.join(tmp, "b"), 1, dpi=(300, 300))
            data = convert_groups_to_pdf([paths], layout="standard")
            self.assertIsNotNone(data)
            out = os.path.join(tmp, "standard.pdf")
            with open(out, "wb") as file:
                file.write(data)
            with pikepdf.open(out) as pdf:
                self.assertEqual(len(pdf.pages), 3)
                self.assertEqual(str(pdf.Root.get("/PageLayout")), "/OneColumn")
                for page in pdf.pages:
                    width = float(page.MediaBox[2]) - float(page.MediaBox[0])
                    height = float(page.MediaBox[3]) - float(page.MediaBox[1])
                    # 600 x 850 px at a fixed 96 DPI -> 450 x 637.5 pt
                    self.assertAlmostEqual(width, 450.0, places=2)
                    self.assertAlmostEqual(height, 637.5, places=2)
                self.assertEqual(self._outline(pdf), [("第1话", 0)])

    def test_seamless_layout_stitches_each_chapter_into_one_page(self):
        import pikepdf

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            chapter_a = self._make_images(os.path.join(tmp, "a"), 3)
            chapter_b = self._make_images(os.path.join(tmp, "b"), 2)
            data = convert_groups_to_pdf(
                [("第1话 出发", chapter_a), ("第2话 抵达", chapter_b)],
                layout="seamless",
                title="夏日頌歌",
            )
            self.assertIsNotNone(data)
            out = os.path.join(tmp, "seamless.pdf")
            with open(out, "wb") as file:
                file.write(data)
            with pikepdf.open(out) as pdf:
                self.assertEqual(len(pdf.pages), 2)
                self.assertEqual(str(pdf.Root.get("/PageLayout")), "/OneColumn")
                heights = []
                for page in pdf.pages:
                    width = float(page.MediaBox[2]) - float(page.MediaBox[0])
                    height = float(page.MediaBox[3]) - float(page.MediaBox[1])
                    self.assertAlmostEqual(width, 450.0, places=2)
                    heights.append(height)
                # 3 pages -> 2550 px -> 1912.5 pt, 2 pages -> 1700 px -> 1275 pt
                self.assertAlmostEqual(heights[0], 1912.5, places=2)
                self.assertAlmostEqual(heights[1], 1275.0, places=2)
                self.assertEqual(
                    self._outline(pdf), [("第1话 出发", 0), ("第2话 抵达", 1)]
                )

    def test_plan_sheets_chunks_tall_chapters(self):
        sizes = [(600, 850)] * 5
        sheets = plan_sheets(sizes, target_width=600, max_height=2000)
        self.assertEqual([len(sheet) for sheet in sheets], [2, 2, 1])
        # A single page taller than the limit still gets its own sheet.
        tall = plan_sheets([(600, 850), (600, 5000), (600, 850)], target_width=600, max_height=2000)
        self.assertEqual([len(sheet) for sheet in tall], [1, 1, 1])

    def test_stitched_sheets_stay_within_pdf_page_limit(self):
        import pikepdf

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            # 16 pages x 1700 px exceeds the default 24000 px sheet cap.
            paths = self._make_images(os.path.join(tmp, "a"), 16, size=(1200, 1700))
            sheets = stitch_chapter_sheets(paths)
            self.assertEqual(len(sheets), 2)
            for source, height in sheets:
                # Stitched sheets are kept in memory as JPEG bytes.
                self.assertIsInstance(source, bytes)
                self.assertTrue(source.startswith(b"\xff\xd8"))
                self.assertLessEqual(height, 24000)
            data = convert_groups_to_pdf([paths], layout="seamless")
            out = os.path.join(tmp, "long.pdf")
            with open(out, "wb") as file:
                file.write(data)
            with pikepdf.open(out) as pdf:
                self.assertEqual(len(pdf.pages), 2)
                for page in pdf.pages:
                    height = float(page.MediaBox[3]) - float(page.MediaBox[1])
                    self.assertLessEqual(height, MAX_PAGE_HEIGHT_PT + 0.01)

    def test_outline_tracks_chapter_start_pages_in_both_layouts(self):
        import pikepdf

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            # 16 pages in chapter 1 -> two seamless sheets; 2 pages in chapter 2.
            first = self._make_images(os.path.join(tmp, "a"), 16, size=(1200, 1700))
            second = self._make_images(os.path.join(tmp, "b"), 2, size=(1200, 1700))
            groups = [("第1话 起点", first), ("第2话 终点", second)]

            standard = convert_groups_to_pdf(groups, layout="standard")
            with pikepdf.open(io.BytesIO(standard)) as pdf:
                self.assertEqual(self._outline(pdf), [("第1话 起点", 0), ("第2话 终点", 16)])

            seamless = convert_groups_to_pdf(groups, layout="seamless")
            with pikepdf.open(io.BytesIO(seamless)) as pdf:
                self.assertEqual(self._outline(pdf), [("第1话 起点", 0), ("第2话 终点", 2)])

            # The pure-Python pypdf reader (used on Android) sees the same bookmarks.
            from pypdf import PdfReader

            reader = PdfReader(io.BytesIO(seamless))
            self.assertEqual(
                [(item.title, reader.get_destination_page_number(item)) for item in reader.outline],
                [("第1话 起点", 0), ("第2话 终点", 2)],
            )

    def test_pdf_outline_is_appended_incrementally(self):
        import img2pdf
        from pypdf import PdfReader

        from jm_engine.pdf_export import add_pdf_outline

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            paths = self._make_images(os.path.join(tmp, "a"), 2)
            base = img2pdf.convert(paths)
            updated = add_pdf_outline(base, [("第1话", 0)])
            # Original stream is preserved verbatim; only an update section is appended.
            self.assertTrue(updated.startswith(base))
            self.assertLess(len(updated) - len(base), 4096)
            reader = PdfReader(io.BytesIO(updated))
            self.assertEqual(len(reader.pages), 2)
            self.assertEqual(
                [(item.title, reader.get_destination_page_number(item)) for item in reader.outline],
                [("第1话", 0)],
            )

    def test_unreadable_images_are_skipped(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            paths = self._make_images(os.path.join(tmp, "a"), 2)
            broken = os.path.join(tmp, "a", "999.jpg")
            with open(broken, "wb") as file:
                file.write(b"not an image")
            data = convert_groups_to_pdf([paths + [broken]], layout="seamless")
            self.assertIsNotNone(data)
            self.assertIsNone(convert_groups_to_pdf([[broken]], layout="seamless"))

    def test_plugin_runs_through_jmcomic_feature(self):
        import pikepdf
        from PIL import Image
        from jmcomic import JmAlbumDetail, JmModuleConfig

        from jm_engine.config import build_option

        album = JmAlbumDetail(
            album_id="1231152",
            scramble_id="0",
            name="夏日頌歌",
            episode_list=[("1001", "1", ""), ("1002", "2", "第2話")],
            page_count=6,
            pub_date="",
            update_date="",
            likes="",
            views="",
            comment_count=0,
            works=[],
            actors=[],
            authors=["林川"],
            tags=[],
        )

        class FakeImage:
            def __init__(self, index, save_path):
                self.index = index
                self.save_path = save_path

        class FakeDownloader:
            def __init__(self, data):
                self.download_success_dict = data
                self.recorded = []

            def record_export_filepath(self, detail, filepath):
                self.recorded.append(filepath)

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            data = {}
            for photo_index in range(2):
                folder = os.path.join(tmp, f"ch{photo_index}")
                os.makedirs(folder)
                images = []
                for page in range(3):
                    path = os.path.join(folder, f"{page:03d}.jpg")
                    Image.new("RGB", (600, 850), (230, 230, 230)).save(path, "JPEG")
                    images.append((None, FakeImage(page, path)))
                data.setdefault(album, {})[album[photo_index]] = images

            option = build_option(
                normalize_client_config({}),
                normalize_download_options({"downloadDir": tmp, "namingPreset": "id"}),
            )
            feature = build_pdf_feature(
                pdf_dir=tmp,
                filename_rule="[JM{Aid}]{Atitle}",
                delete_original_file=False,
                layout="seamless",
            )
            downloader = FakeDownloader(data)
            option.invoke_plugin(
                pclass=JmModuleConfig.REGISTRY_PLUGIN["jm_pdf"],
                kwargs=feature.kwargs,
                extra={"album": album, "downloader": downloader},
                pinfo={"plugin": "jm_pdf"},
            )
            self.assertEqual(len(downloader.recorded), 1)
            pdf_path = downloader.recorded[0]
            self.assertTrue(os.path.isfile(pdf_path))
            with pikepdf.open(pdf_path) as pdf:
                self.assertEqual(len(pdf.pages), 2)
            # Originals stay when delete_original_file is False.
            self.assertTrue(os.path.isfile(os.path.join(tmp, "ch0", "000.jpg")))


class EpubExportTests(unittest.TestCase):
    @staticmethod
    def _make_chapter(folder: str, count: int, size=(600, 850), fmt="JPEG", ext=".jpg") -> list[str]:
        from PIL import Image

        os.makedirs(folder, exist_ok=True)
        paths = []
        for index in range(count):
            path = os.path.join(folder, f"{index:03d}{ext}")
            Image.new("RGB", size, (220, 220, 220)).save(path, fmt)
            paths.append(path)
        return paths

    def test_epub_structure_and_toc(self):
        import zipfile
        import xml.etree.ElementTree as ET

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            ch1 = self._make_chapter(os.path.join(tmp, "a"), 2)
            ch2 = self._make_chapter(os.path.join(tmp, "b"), 2, size=(700, 900), fmt="WEBP", ext=".webp")
            data = build_epub_bytes(
                [("第1话 序幕", ch1), ("第2话 终章", ch2)],
                title="夏日頌歌",
                author="林川",
                identifier="urn:uuid:11111111-2222-4333-8444-555555555555",
            )
            self.assertIsNotNone(data)
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                names = archive.namelist()
                self.assertEqual(names[0], "mimetype")
                self.assertEqual(archive.getinfo("mimetype").compress_type, zipfile.ZIP_STORED)
                self.assertEqual(archive.read("mimetype"), b"application/epub+zip")
                self.assertIn("META-INF/container.xml", names)

                for name in names:
                    if name.endswith((".xml", ".opf", ".xhtml", ".ncx")):
                        ET.fromstring(archive.read(name))

                opf = archive.read("OEBPS/content.opf").decode("utf-8")
                self.assertIn("<dc:title>夏日頌歌</dc:title>", opf)
                self.assertIn("<dc:creator>林川</dc:creator>", opf)
                self.assertIn("pre-paginated", opf)
                self.assertEqual(opf.count("<itemref "), 4)

                nav = archive.read("OEBPS/nav.xhtml").decode("utf-8")
                self.assertIn(">第1话 序幕</a>", nav)
                self.assertIn(">第2话 终章</a>", nav)
                self.assertIn('href="text/c002-p0001.xhtml"', nav)

                # Every page references an image that exists in the archive.
                pages = [name for name in names if name.startswith("OEBPS/text/")]
                self.assertEqual(len(pages), 4)
                for page in pages:
                    root = ET.fromstring(archive.read(page))
                    img = root.find(".//{http://www.w3.org/1999/xhtml}img")
                    self.assertIsNotNone(img)
                    src = img.attrib["src"]
                    resolved = os.path.normpath(os.path.join("OEBPS", "text", src)).replace("\\", "/")
                    self.assertIn(resolved, names)
                    self.assertTrue(src.endswith(".jpg"))

    def test_epub_returns_none_without_readable_images(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            broken = os.path.join(tmp, "bad.jpg")
            with open(broken, "wb") as file:
                file.write(b"not an image")
            self.assertIsNone(build_epub_bytes([("第1话", [broken])]))

    def test_epub_plugin_runs_through_jmcomic_feature(self):
        import zipfile
        from PIL import Image
        from jmcomic import JmAlbumDetail, JmModuleConfig

        from jm_engine.config import build_option

        album = JmAlbumDetail(
            album_id="1231152",
            scramble_id="0",
            name="夏日頌歌",
            episode_list=[("1001", "1", ""), ("1002", "2", "第2話")],
            page_count=4,
            pub_date="",
            update_date="",
            likes="",
            views="",
            comment_count=0,
            works=[],
            actors=[],
            authors=["林川"],
            tags=[],
        )

        class FakeImage:
            def __init__(self, index, save_path):
                self.index = index
                self.save_path = save_path

        class FakeDownloader:
            def __init__(self, data):
                self.download_success_dict = data
                self.recorded = []

            def record_export_filepath(self, detail, filepath):
                self.recorded.append(filepath)

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            data = {}
            for photo_index in range(2):
                folder = os.path.join(tmp, f"ch{photo_index}")
                os.makedirs(folder)
                images = []
                for page in range(2):
                    path = os.path.join(folder, f"{page:03d}.jpg")
                    Image.new("RGB", (600, 850), (230, 230, 230)).save(path, "JPEG")
                    images.append((None, FakeImage(page, path)))
                data.setdefault(album, {})[album[photo_index]] = images

            option = build_option(
                normalize_client_config({}),
                normalize_download_options({"downloadDir": tmp, "namingPreset": "id"}),
            )
            feature = build_epub_feature(
                epub_dir=tmp,
                filename_rule="[JM{Aid}]{Atitle}",
                delete_original_file=False,
            )
            downloader = FakeDownloader(data)
            option.invoke_plugin(
                pclass=JmModuleConfig.REGISTRY_PLUGIN["jm_epub"],
                kwargs=feature.kwargs,
                extra={"album": album, "downloader": downloader},
                pinfo={"plugin": "jm_epub"},
            )
            self.assertEqual(len(downloader.recorded), 1)
            epub_path = downloader.recorded[0]
            self.assertTrue(os.path.isfile(epub_path))
            with zipfile.ZipFile(epub_path) as archive:
                self.assertIn("OEBPS/content.opf", archive.namelist())
                nav = archive.read("OEBPS/nav.xhtml").decode("utf-8")
                self.assertIn(">第1话</a>", nav)
                self.assertIn(">第2話</a>", nav)
            self.assertTrue(os.path.isfile(os.path.join(tmp, "ch0", "000.jpg")))


class SearchTests(unittest.TestCase):
    def test_serialize_search_page_reads_fields_and_cached_cover(self):
        from jmcomic import JmSearchPage

        from jm_engine.backend import serialize_search_page

        page = JmSearchPage(
            [
                (
                    "350234",
                    {
                        "name": "星海邮差",
                        "author": "林川",
                        "tags": ["科幻", "治愈"],
                        "category": {"id": "1", "title": "短篇"},
                    },
                ),
                ("350235", {"name": "", "author": "", "tags": []}),
            ],
            12,
            2,
        )
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            with open(os.path.join(tmp, "cover_350234.bin"), "wb") as file:
                file.write(b"\xff\xd8\xff\xe0dummy-jpeg")
            data = serialize_search_page(page, query="星海", page=2, cache_dir=tmp)
        self.assertEqual(data["query"], "星海")
        self.assertEqual(data["total"], 12)
        self.assertEqual(data["pageCount"], 1)
        first, second = data["items"]
        self.assertEqual(first["id"], "350234")
        self.assertEqual(first["title"], "星海邮差")
        self.assertEqual(first["author"], "林川")
        self.assertEqual(first["category"], "短篇")
        self.assertEqual(first["tags"], ["科幻", "治愈"])
        self.assertTrue(first["coverDataUrl"].startswith("data:image/jpeg;base64,"))
        self.assertEqual(second["title"], "JM350235")
        self.assertIsNone(second["coverDataUrl"])

    def test_load_cover_downloads_via_image_suffix_and_caches(self):
        from PIL import Image

        from jm_engine.backend import RealBackend

        class FakeClient:
            def __init__(self):
                self.calls = []

            async def download_album_cover(self, album_id, save_path, size=""):
                suffix = os.path.splitext(save_path)[1].lower()
                if suffix not in {".jpg", ".jpeg", ".png", ".webp", ".gif"}:
                    raise ValueError(f"unknown file extension: {suffix}")
                self.calls.append((album_id, save_path, size))
                buffer = io.BytesIO()
                Image.new("RGB", (30, 40), (200, 100, 50)).save(buffer, "JPEG")
                with open(save_path, "wb") as file:
                    file.write(buffer.getvalue())

        async def scenario():
            backend = RealBackend(lambda *_: None)
            client = FakeClient()
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
                cover = await backend._load_cover(client, "350234", tmp)
                self.assertTrue(cover.startswith("data:image/jpeg;base64,"))
                self.assertEqual(os.listdir(tmp), ["cover_350234.bin"])
                again = await backend._load_cover(client, "350234", tmp)
                self.assertEqual(again, cover)
                self.assertEqual(len(client.calls), 1)

        asyncio.run(scenario())

    def test_mock_search_filters_and_paginates(self):
        async def scenario():
            async def emit(event, data):
                return None

            backend = MockBackend(emit)
            result = await backend.search_album({"query": "星海", "page": 1})
            self.assertEqual(result["total"], 2)
            self.assertTrue(all("星海" in item["title"] for item in result["items"]))
            by_author = await backend.search_album({"query": "林川", "mainTag": 2})
            self.assertGreaterEqual(by_author["total"], 3)
            paged = await backend.search_album({"query": "星海", "page": 2})
            self.assertEqual(paged["page"], 2)
            with self.assertRaises(EngineError):
                await backend.search_album({"query": "   "})

        asyncio.run(scenario())


class LoopbackBridgeTests(unittest.TestCase):
    @staticmethod
    def _connect(port: int, token: str):
        import socket

        sock = socket.create_connection(("127.0.0.1", port), timeout=5)
        sock.sendall((token + "\n").encode("utf-8"))
        sock.settimeout(5)
        return sock, sock.makefile("rb")

    @staticmethod
    def _rpc(sock, stream, payload: dict) -> dict:
        import json

        sock.sendall((json.dumps(payload) + "\n").encode("utf-8"))
        line = stream.readline()
        return json.loads(line) if line else {}

    def test_handshake_replacement_and_token_scoped_stop(self):
        import jm_bridge

        try:
            first_port = jm_bridge.start_server("token-one", mock=True)
            self.assertGreater(first_port, 0)

            bad_sock, bad_stream = self._connect(first_port, "token-wrong")
            try:
                try:
                    self.assertEqual(bad_stream.readline(), b"")
                except OSError:
                    pass
            finally:
                bad_stream.close()
                bad_sock.close()

            sock, stream = self._connect(first_port, "token-one")
            try:
                reply = self._rpc(
                    sock, stream, {"id": "r1", "method": "engine.health", "params": {}}
                )
                self.assertTrue(reply["ok"])
                self.assertTrue(reply["result"]["mock"])
            finally:
                stream.close()
                sock.close()

            # Same token and mode reuse the running server; a reconnecting
            # client opens a fresh session against it.
            self.assertEqual(jm_bridge.start_server("token-one", mock=True), first_port)
            sock_re, stream_re = self._connect(first_port, "token-one")
            reply = self._rpc(
                sock_re, stream_re, {"id": "r2", "method": "engine.health", "params": {}}
            )
            self.assertTrue(reply["ok"])

            # A different token replaces the bridge; the old client is
            # disconnected and its stale stop cannot tear down the new server.
            second_port = jm_bridge.start_server("token-two", mock=True)
            self.assertGreater(second_port, 0)
            try:
                self.assertEqual(stream_re.readline(), b"")
            except OSError:
                pass
            finally:
                stream_re.close()
                sock_re.close()

            sock2, stream2 = self._connect(second_port, "token-two")
            try:
                reply = self._rpc(
                    sock2, stream2, {"id": "r3", "method": "engine.health", "params": {}}
                )
                self.assertTrue(reply["ok"])
            finally:
                stream2.close()
                sock2.close()

            # A stale client cannot stop the newer bridge.
            self.assertFalse(jm_bridge.stop_server("token-one"))
            self.assertTrue(jm_bridge.stop_server("token-two"))
            self.assertFalse(jm_bridge.stop_server())
        finally:
            jm_bridge.stop_server()


class AndroidWebpTests(unittest.TestCase):
    def test_install_is_noop_on_desktop(self):
        from PIL import Image

        from jm_engine import android_webp

        self.assertFalse(android_webp.install())
        self.assertFalse(getattr(Image, "_jm_android_webp_patched", False))
        self.assertTrue(android_webp._is_webp_header(b"RIFF\x00\x00\x00\x00WEBPVP8 "))
        self.assertFalse(android_webp._is_webp_header(b"\xff\xd8\xff\xe0dummy-jpeg"))


class MergeExportTests(unittest.TestCase):
    @staticmethod
    def _album(name="夏日頌歌"):
        from jmcomic import JmAlbumDetail

        return JmAlbumDetail(
            album_id="1231152",
            scramble_id="0",
            name=name,
            episode_list=[("1001", "1", ""), ("1002", "2", "第2話"), ("1003", "3", "第3話")],
            page_count=12,
            pub_date="",
            update_date="",
            likes="",
            views="",
            comment_count=0,
            works=[],
            actors=[],
            authors=["林川"],
            tags=[],
        )

    @staticmethod
    def _write_pages(folder: str, count: int) -> list[str]:
        from PIL import Image

        os.makedirs(folder, exist_ok=True)
        paths = []
        for index in range(count):
            path = os.path.join(folder, f"{index + 1:05d}.jpg")
            Image.new("RGB", (600, 850), (220, 220, 220)).save(path, "JPEG")
            paths.append(path)
        return paths

    def test_chapter_folder_parsing(self):
        self.assertEqual(parse_chapter_folder("2-夏日頌歌-第2話"), (2, "夏日頌歌-第2話"))
        self.assertEqual(parse_chapter_folder("3"), (3, ""))
        self.assertEqual(label_from_folder(2, "第2話"), "第2話")
        self.assertEqual(label_from_folder(2, "夏日頌歌-第2話"), "第2话 夏日頌歌-第2話")
        self.assertEqual(label_from_folder(3, ""), "第3话")

    def test_merged_groups_combine_current_run_and_earlier_chapters(self):
        from jm_engine.config import build_option

        class FakeImage:
            def __init__(self, index, save_path):
                self.index = index
                self.save_path = save_path

        class FakeDownloader:
            def __init__(self, data):
                self.download_success_dict = data

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            album = self._album()
            options = normalize_download_options({"downloadDir": tmp, "namingPreset": "title"})
            option = build_option(normalize_client_config({}), options)
            album_dir = option.dir_rule.decide_album_root_dir(album)
            os.makedirs(album_dir)
            # Chapter 1 was downloaded in an earlier run.
            ch1 = self._write_pages(os.path.join(album_dir, "1-夏日頌歌-第1話"), 2)
            # Chapter 3 is being downloaded in this run (folder already exists).
            ch3 = self._write_pages(os.path.join(album_dir, "3-夏日頌歌-第3話"), 3)
            album.save_path = album_dir
            album[0].save_path = os.path.join(album_dir, "1-夏日頌歌-第1話")
            album[2].save_path = os.path.join(album_dir, "3-夏日頌歌-第3話")
            data = {
                album: {
                    album[2]: [(path, FakeImage(i, path)) for i, path in enumerate(ch3)],
                }
            }
            groups = collect_merged_groups(option, album, FakeDownloader(data), lambda a, p: ([], [], []))
            # Sorted by chapter index: chapter 1 first, chapter 3 second.
            self.assertEqual(
                [label for label, _paths in groups],
                ["第1话 夏日頌歌-第1話", "第3話"],
            )
            self.assertEqual(groups[0][1], ch1)
            self.assertEqual(groups[1][1], ch3)

    def test_pdf_export_merges_previous_chapter_on_disk(self):
        import pikepdf
        from jmcomic import JmModuleConfig

        from jm_engine.config import build_option

        class FakeImage:
            def __init__(self, index, save_path):
                self.index = index
                self.save_path = save_path

        class FakeDownloader:
            def __init__(self, data):
                self.download_success_dict = data
                self.recorded = []

            def record_export_filepath(self, detail, filepath):
                self.recorded.append(filepath)

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            album = self._album()
            options = normalize_download_options(
                {"downloadDir": tmp, "namingPreset": "title", "exportPdf": True}
            )
            option = build_option(normalize_client_config({}), options)
            album_dir = option.dir_rule.decide_album_root_dir(album)
            os.makedirs(album_dir)
            self._write_pages(os.path.join(album_dir, "1-夏日頌歌-第1話"), 2)
            ch3 = self._write_pages(os.path.join(album_dir, "3-夏日頌歌-第3話"), 3)
            album.save_path = album_dir
            album[2].save_path = os.path.join(album_dir, "3-夏日頌歌-第3話")
            downloader = FakeDownloader(
                {album: {album[2]: [(path, FakeImage(i, path)) for i, path in enumerate(ch3)]}}
            )
            feature = build_pdf_feature(
                pdf_dir=tmp,
                filename_rule="[JM{Aid}]{Atitle}",
                delete_original_file=False,
                layout="standard",
            )
            option.invoke_plugin(
                pclass=JmModuleConfig.REGISTRY_PLUGIN["jm_pdf"],
                kwargs=feature.kwargs,
                extra={"album": album, "downloader": downloader},
                pinfo={"plugin": "jm_pdf"},
            )
            pdf_path = downloader.recorded[0]
            with pikepdf.open(pdf_path) as pdf:
                # 2 pages from the earlier run + 3 pages from this run.
                self.assertEqual(len(pdf.pages), 5)
            self.assertTrue(os.path.isfile(os.path.join(album_dir, "1-夏日頌歌-第1話", "00001.jpg")))

    def test_zip_export_merges_chapters_and_deletes_all_originals(self):
        import zipfile
        from unittest.mock import patch

        from jmcomic import JmModuleConfig
        from jmcomic.jm_plugin import JmOptionPlugin

        from jm_engine.config import build_option

        class FakeImage:
            def __init__(self, index, save_path):
                self.index = index
                self.save_path = save_path

        class FakeDownloader:
            def __init__(self, data):
                self.download_success_dict = data
                self.recorded = []

            def record_export_filepath(self, detail, filepath):
                self.recorded.append(filepath)

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            album = self._album()
            options = normalize_download_options(
                {
                    "downloadDir": tmp,
                    "namingPreset": "title",
                    "exportZip": True,
                    "keepOriginals": False,
                }
            )
            self.assertTrue(options["delete_original"])
            option = build_option(normalize_client_config({}), options)
            album_dir = option.dir_rule.decide_album_root_dir(album)
            os.makedirs(album_dir)
            ch1_dir = os.path.join(album_dir, "1-夏日頌歌-第1話")
            self._write_pages(ch1_dir, 2)
            ch3_dir = os.path.join(album_dir, "3-夏日頌歌-第3話")
            ch3 = self._write_pages(ch3_dir, 3)
            album.save_path = album_dir
            album[2].save_path = ch3_dir
            downloader = FakeDownloader(
                {album: {album[2]: [(path, FakeImage(i, path)) for i, path in enumerate(ch3)]}}
            )
            feature = build_zip_feature(
                zip_dir=tmp,
                filename_rule="[JM{Aid}]{Atitle}",
                delete_original_file=True,
            )
            self.assertEqual(feature.plugin_key, "jm_zip")
            deleted: list[list[str]] = []
            # The sandbox blocks real rmdir/remove, so record deletion targets.
            with patch.object(
                JmOptionPlugin,
                "execute_deletion",
                lambda self, paths: deleted.append(list(paths)),
            ):
                option.invoke_plugin(
                    pclass=JmModuleConfig.REGISTRY_PLUGIN["jm_zip"],
                    kwargs=feature.kwargs,
                    extra={"album": album, "downloader": downloader},
                    pinfo={"plugin": "jm_zip"},
                )
            zip_path = downloader.recorded[0]
            with zipfile.ZipFile(zip_path) as archive:
                names = sorted(archive.namelist())
            self.assertEqual(len(names), 5)
            self.assertTrue(any(name.startswith("1-夏日頌歌-第1話/") for name in names))
            self.assertTrue(any(name.startswith("3-夏日頌歌-第3話/") for name in names))
            # Deletion targets include the old chapter's files and folder too.
            self.assertEqual(len(deleted), 1)
            targets = deleted[0]
            self.assertIn(ch1_dir, targets)
            self.assertIn(ch3_dir, targets)
            self.assertEqual(len([path for path in targets if os.path.isfile(path)]), 5)
            # Because deletion was mocked, originals are still on disk.
            self.assertTrue(os.path.isfile(os.path.join(ch1_dir, "00001.jpg")))

    def test_zip_bytes_uses_labels_without_album_dir(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            ch = self._write_pages(os.path.join(tmp, "a"), 2)
            data = build_zip_bytes([("第1话 起点", ch)])
            import zipfile

            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                names = archive.namelist()
            self.assertEqual(names, ["第1话 起点/00001.jpg", "第1话 起点/00002.jpg"])

    def test_skipped_existing_images_are_counted(self):
        from jm_engine.backend import ProgressAsyncDownloader
        from jm_engine.config import build_option

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            option = build_option(
                normalize_client_config({}),
                normalize_download_options({"downloadDir": tmp}),
            )

            class FakeImage:
                def __init__(self, exists, cache):
                    self.exists = exists
                    self.cache = cache
                    self.filename = "00001.jpg"
                    self.tag = "00001.jpg"
                    self.img_url = "https://example.invalid/00001.jpg"
                    self.from_photo = None

            async def scenario():
                async def emit(event, data):
                    return None

                downloader = ProgressAsyncDownloader(
                    option,
                    task_id="t1",
                    emit=emit,
                    selected_photo_ids=set(),
                    total_images=2,
                    total_photos=1,
                    has_export=False,
                )
                await downloader.before_image(FakeImage(True, True), os.path.join(tmp, "a.jpg"))
                await downloader.before_image(FakeImage(False, True), os.path.join(tmp, "b.jpg"))
                await downloader.before_image(FakeImage(True, False), os.path.join(tmp, "c.jpg"))
                return downloader

            downloader = asyncio.run(scenario())
            self.assertEqual(downloader._skipped_images, 1)
            self.assertEqual(downloader._payload("downloading")["skippedImages"], 1)


class LibraryReaderTests(unittest.TestCase):
    @staticmethod
    def _make_images(folder: str, count: int) -> list[str]:
        from PIL import Image

        os.makedirs(folder, exist_ok=True)
        paths = []
        for index in range(count):
            path = os.path.join(folder, f"{index:03d}.jpg")
            Image.new("RGB", (60, 85), (200, 200, 200)).save(path, "JPEG")
            paths.append(path)
        return paths

    def test_extracts_zip_chapters_in_order(self):
        import zipfile

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            archive_path = os.path.join(tmp, "comic.zip")
            with zipfile.ZipFile(archive_path, "w") as archive:
                archive.writestr("1-第1話/00002.jpg", b"b")
                archive.writestr("1-第1話/00001.jpg", b"a")
                archive.writestr("2-第2話/00001.jpg", b"c")
                archive.writestr("__MACOSX/._junk.jpg", b"x")
            result = extract_archive_pages(archive_path, os.path.join(tmp, "cache"))
            self.assertEqual(result["kind"], "zip")
            self.assertEqual([c["title"] for c in result["chapters"]], ["第1話", "第2話"])
            self.assertEqual(len(result["chapters"][0]["pages"]), 2)
            first = result["chapters"][0]["pages"][0]
            self.assertEqual(first["name"], "00001.jpg")
            self.assertTrue(os.path.isfile(first["path"]))
            with open(first["path"], "rb") as file:
                self.assertEqual(file.read(), b"a")

    def test_extracts_epub_with_nav_titles(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            ch1 = self._make_images(os.path.join(tmp, "a"), 2)
            ch2 = self._make_images(os.path.join(tmp, "b"), 1)
            data = build_epub_bytes([("第1话 序幕", ch1), ("第2话 终章", ch2)], title="夏日頌歌")
            archive_path = os.path.join(tmp, "comic.epub")
            with open(archive_path, "wb") as file:
                file.write(data)
            result = extract_archive_pages(archive_path, os.path.join(tmp, "cache"))
            self.assertEqual(result["kind"], "epub")
            self.assertEqual([c["title"] for c in result["chapters"]], ["第1话 序幕", "第2话 终章"])
            self.assertEqual([len(c["pages"]) for c in result["chapters"]], [2, 1])
            self.assertTrue(all(os.path.isfile(page["path"]) for c in result["chapters"] for page in c["pages"]))


if __name__ == "__main__":
    unittest.main()
