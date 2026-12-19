from __future__ import annotations

import asyncio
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
from jm_engine.protocol import EngineError, parse_album_input  # noqa: E402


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
                self.assertTrue(terminal[-1][1]["exportFiles"])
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


if __name__ == "__main__":
    unittest.main()
