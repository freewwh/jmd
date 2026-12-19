"""Shared protocol helpers for the JMComic engine sidecar."""

from __future__ import annotations

import re
from typing import Any, Awaitable, Callable


EmitFn = Callable[[str, dict[str, Any]], Awaitable[None]]


class EngineError(Exception):
    """Structured error that can be sent back over the JSONL protocol."""

    def __init__(self, code: str, message: str, detail: str | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.detail:
            payload["detail"] = self.detail[:4000]
        return payload


_FRIENDLY_ERRORS: dict[str, tuple[str, str]] = {
    "MissingAlbumPhotoException": ("ALBUM_NOT_FOUND", "未找到该漫画或章节，请检查编号是否正确。"),
    "AuthExpiredException": ("AUTH_EXPIRED", "登录状态已失效，请重新登录后再试。"),
    "RequestRetryAllFailException": ("NETWORK_ERROR", "网络请求失败，请检查网络连接或代理设置后重试。"),
    "JsonResolveFailException": ("UPSTREAM_ERROR", "站点返回了无法解析的内容，可能触发了验证或接口已变化。"),
    "PartialDownloadFailedException": ("PARTIAL_FAILURE", "部分内容下载失败，请查看日志后重试。"),
    "DownloadCancelledException": ("CANCELLED", "下载已取消。"),
    "PluginValidationException": ("EXPORT_UNAVAILABLE", "导出组件不可用，请检查引擎安装是否完整。"),
    "JmcomicException": ("JMCOMIC_ERROR", "下载引擎返回了错误，请查看运行日志。"),
}


def friendly_error(exc: BaseException) -> EngineError:
    """Convert an arbitrary exception into a user-facing EngineError."""
    if isinstance(exc, EngineError):
        return exc
    name = type(exc).__name__
    code, message = _FRIENDLY_ERRORS.get(name, ("ENGINE_ERROR", "引擎处理失败，请稍后重试或查看运行日志。"))
    detail = f"{name}: {exc}"
    return EngineError(code, message, detail)


_INVALID_INPUT_MESSAGE = "请输入有效的 JM 编号或漫画作品链接，例如 350234 或 https://…/album/350234/"


def parse_album_input(raw: str) -> str:
    """Extract a numeric album id from plain ids, JM-prefixed ids or album URLs."""
    text = (raw or "").strip()
    if not text:
        raise EngineError("INVALID_INPUT", _INVALID_INPUT_MESSAGE)

    match = re.search(r"/photo/(\d+)", text, re.IGNORECASE)
    if match:
        raise EngineError(
            "UNSUPPORTED_LINK",
            "这是单章节链接。请粘贴漫画作品链接（包含 /album/）或直接输入作品编号。",
        )

    match = re.search(r"/album/(\d+)", text, re.IGNORECASE)
    if match:
        return match.group(1)

    match = re.fullmatch(r"(?:jm)?[\s\-_#]*(\d+)", text, re.IGNORECASE)
    if match:
        return match.group(1)

    # Allow pasted text such as "JM 350234" or "作品 350234".
    match = re.search(r"(\d{2,})", text)
    if match:
        return match.group(1)

    raise EngineError("INVALID_INPUT", _INVALID_INPUT_MESSAGE)
