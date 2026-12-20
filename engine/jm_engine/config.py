"""Configuration normalization and jmcomic option construction."""

from __future__ import annotations

import os
import re
from typing import Any

import yaml

from .epub_export import build_epub_feature
from .pdf_export import build_pdf_feature, normalize_pdf_layout
from .protocol import EngineError
from .zip_export import build_zip_feature

IMAGE_SUFFIX = {"original": None, "jpg": ".jpg", "png": ".png"}
NAMING_RULES = {
    "title": "Bd / [JM{Aid}] {Atitle} / {Pindex}-{Ptitle}",
    "id": "Bd / JM{Aid} / Pindex",
}
PROXY_MODES = {"system", "none", "custom"}
CLIENT_IMPLS = {"api", "html"}


def _bool(value: Any, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    return str(value).strip().lower() in {"1", "true", "yes", "on"}


def _int(value: Any, default: int, minimum: int, maximum: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        parsed = default
    return max(minimum, min(maximum, parsed))


def _proxy_value(mode: str, url: str) -> str | None:
    if mode == "none":
        return None
    if mode == "system":
        return "system"
    if mode == "custom":
        value = (url or "").strip()
        if not value:
            raise EngineError("INVALID_PROXY", "已选择自定义代理，但代理地址为空。")
        if not re.match(r"^(?:(?:https?|socks5h?)://)?[\w.\-]+:\d{2,5}$", value, re.IGNORECASE):
            raise EngineError("INVALID_PROXY", "代理地址格式不正确，请使用 host:port 或 http://host:port。")
        return value
    raise EngineError("INVALID_OPTIONS", "未知的代理模式。")


def normalize_client_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    raw = raw or {}
    impl = str(raw.get("clientImpl") or raw.get("client_impl") or "api").lower()
    if impl not in CLIENT_IMPLS:
        impl = "api"
    proxy_mode = str(raw.get("proxyMode") or raw.get("proxy_mode") or "system").lower()
    if proxy_mode not in PROXY_MODES:
        proxy_mode = "system"
    proxy_url = str(raw.get("proxyUrl") or raw.get("proxy_url") or "").strip()
    return {
        "client_impl": impl,
        "proxy_mode": proxy_mode,
        "proxy": _proxy_value(proxy_mode, proxy_url),
        "proxy_url": proxy_url,
    }


def normalize_download_options(raw: dict[str, Any] | None) -> dict[str, Any]:
    raw = raw or {}
    download_dir = str(raw.get("downloadDir") or raw.get("download_dir") or "").strip()
    if not download_dir:
        raise EngineError("INVALID_OPTIONS", "请先选择保存目录。")
    download_dir = os.path.abspath(os.path.expanduser(download_dir))

    image_format = str(raw.get("imageFormat") or raw.get("image_format") or "original").lower()
    if image_format not in IMAGE_SUFFIX:
        image_format = "original"

    naming_preset = str(raw.get("namingPreset") or raw.get("naming_preset") or "title").lower()
    if naming_preset not in NAMING_RULES:
        naming_preset = "title"

    export_pdf = _bool(raw.get("exportPdf", raw.get("export_pdf")), False)
    export_epub = _bool(raw.get("exportEpub", raw.get("export_epub")), False)
    export_zip = _bool(raw.get("exportZip", raw.get("export_zip")), False)
    keep_originals = _bool(raw.get("keepOriginals", raw.get("keep_originals")), True)
    pdf_layout = normalize_pdf_layout(raw.get("pdfLayout", raw.get("pdf_layout")))
    export_count = int(export_pdf) + int(export_epub) + int(export_zip)
    # Deleting originals is only safe when there is exactly one exporter.
    delete_original = (not keep_originals) and export_count == 1

    client = normalize_client_config(raw)
    return {
        "download_dir": download_dir,
        "image_format": image_format,
        "image_suffix": IMAGE_SUFFIX[image_format],
        "export_pdf": export_pdf,
        "pdf_layout": pdf_layout,
        "export_epub": export_epub,
        "export_zip": export_zip,
        "keep_originals": keep_originals,
        "delete_original": delete_original,
        "naming_preset": naming_preset,
        "dir_rule": NAMING_RULES[naming_preset],
        "image_concurrency": _int(
            raw.get("imageConcurrency", raw.get("image_concurrency")), 8, 1, 20
        ),
        "photo_concurrency": _int(
            raw.get("photoConcurrency", raw.get("photo_concurrency")), 2, 1, 8
        ),
        "client_impl": client["client_impl"],
        "proxy_mode": client["proxy_mode"],
        "proxy": client["proxy"],
        "proxy_url": client["proxy_url"],
    }


def build_option_yaml(
    client: dict[str, Any],
    download: dict[str, Any] | None = None,
    auth: dict[str, Any] | None = None,
) -> str:
    cfg: dict[str, Any] = {
        "log": False,
        "client": {
            "impl": client["client_impl"],
            "retry_times": 5,
            "cache": "level_option",
            "postman": {"meta_data": {"proxies": client["proxy"]}},
        },
    }
    if auth and auth.get("username") and auth.get("password"):
        cfg["auth"] = {"username": str(auth["username"]), "password": str(auth["password"])}

    if download is not None:
        image_cfg: dict[str, Any] = {"decode": True}
        if download["image_suffix"]:
            image_cfg["suffix"] = download["image_suffix"]
        cfg["download"] = {
            "cache": True,
            "image": image_cfg,
            "threading": {
                "image": download["image_concurrency"],
                "photo": download["photo_concurrency"],
            },
        }
        cfg["dir_rule"] = {
            "base_dir": download["download_dir"],
            "rule": download["dir_rule"],
        }
    return yaml.safe_dump(cfg, allow_unicode=True, sort_keys=False)


def build_option(client: dict[str, Any], download: dict[str, Any] | None = None, auth: dict[str, Any] | None = None):
    """Create a JmOption from normalized settings."""
    import jmcomic

    return jmcomic.create_option_by_str(build_option_yaml(client, download, auth))


def build_export_features(options: dict[str, Any]):
    """Build combined Feature objects for PDF / EPUB / ZIP export, or return None."""
    download_dir = options["download_dir"]
    delete_original = options["delete_original"]
    features = []
    if options["export_pdf"]:
        features.append(
            build_pdf_feature(
                pdf_dir=download_dir,
                filename_rule="[JM{Aid}]{Atitle}",
                delete_original_file=delete_original,
                layout=options.get("pdf_layout", "standard"),
            )
        )
    if options.get("export_epub"):
        features.append(
            build_epub_feature(
                epub_dir=download_dir,
                filename_rule="[JM{Aid}]{Atitle}",
                delete_original_file=delete_original,
            )
        )
    if options["export_zip"]:
        features.append(
            build_zip_feature(
                zip_dir=download_dir,
                filename_rule="[JM{Aid}]{Atitle}",
                delete_original_file=delete_original,
            )
        )
    if not features:
        return None
    combined = features[0]
    for feature in features[1:]:
        combined = combined + feature
    return combined
