"""WebP codec bridge for Pillow on Android (Chaquopy).

The Pillow wheel published on the Chaquopy package index is built without
WebP support (no ``_webp`` extension), while most JMComic page images are
served as ``.webp``.  Android's platform codecs can handle WebP natively, so
this module patches ``PIL.Image.open`` and ``PIL.Image.Image.save`` to route
WebP data through ``android.graphics.BitmapFactory`` / ``Bitmap``.

On desktop (or any Pillow build that already has WebP) ``install`` is a
no-op and returns ``False``.
"""

from __future__ import annotations

import io
import logging
import os

logger = logging.getLogger("jm_engine.android_webp")

_PATCH_FLAG = "_jm_android_webp_patched"


def _is_webp_header(header: bytes) -> bool:
    return len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP"


def _read_webp_bytes(fp) -> bytes | None:
    """Return the full contents when ``fp`` looks like WebP, else None."""
    if isinstance(fp, (str, os.PathLike)):
        try:
            with open(fp, "rb") as file:
                if not _is_webp_header(file.read(12)):
                    return None
                file.seek(0)
                return file.read()
        except OSError:
            return None
    try:
        position = fp.tell()
        header = fp.read(12)
        fp.seek(position)
        if not _is_webp_header(header):
            return None
        fp.seek(0)
        data = fp.read()
        fp.seek(position)
        return data
    except Exception:  # noqa: BLE001 - non-seekable or unusual stream
        return None


def _decode_webp_to_png(data: bytes) -> bytes:
    from android.graphics import Bitmap, BitmapFactory
    from java.io import ByteArrayOutputStream

    bitmap = BitmapFactory.decodeByteArray(data, 0, len(data))
    if bitmap is None:
        raise OSError("Android BitmapFactory could not decode WebP image")
    try:
        stream = ByteArrayOutputStream()
        if not bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream):
            raise OSError("Android Bitmap could not encode PNG image")
        return bytes(stream.toByteArray())
    finally:
        bitmap.recycle()


def _encode_webp(image, quality: int = 90) -> bytes:
    from android.graphics import Bitmap
    from android.os import Build
    from java.io import ByteArrayOutputStream
    from java.nio import ByteBuffer

    rgba = image if image.mode == "RGBA" else image.convert("RGBA")
    width, height = rgba.size
    raw = rgba.tobytes()
    bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    try:
        bitmap.copyPixelsFromBuffer(ByteBuffer.wrap(raw))
        stream = ByteArrayOutputStream()
        if int(Build.VERSION.SDK_INT) >= 30:
            compress_format = Bitmap.CompressFormat.WEBP_LOSSY
        else:
            compress_format = Bitmap.CompressFormat.WEBP
        if not bitmap.compress(compress_format, int(quality), stream):
            raise OSError("Android Bitmap could not encode WebP image")
        return bytes(stream.toByteArray())
    finally:
        bitmap.recycle()


def install() -> bool:
    """Enable WebP support for Pillow on Android. Returns True when patched."""
    if os.environ.get("JM_DISABLE_ANDROID_WEBP") == "1":
        return False
    try:
        from android.graphics import Bitmap, BitmapFactory  # noqa: F401
    except Exception:  # noqa: BLE001 - not running under Chaquopy
        return False

    from PIL import Image

    if getattr(Image, _PATCH_FLAG, False):
        return True
    try:
        from PIL import features

        if features.check("webp"):
            return False
    except Exception:  # noqa: BLE001
        pass

    original_open = Image.open
    original_save = Image.Image.save

    def patched_open(fp, *args, **kwargs):
        data = _read_webp_bytes(fp)
        if data is None:
            return original_open(fp, *args, **kwargs)
        png = _decode_webp_to_png(data)
        return original_open(io.BytesIO(png), *args, **kwargs)

    def patched_save(self, fp, format=None, **params):  # noqa: A002 - Pillow signature
        target_format = (format or "").upper()
        if not target_format and isinstance(fp, (str, os.PathLike)):
            if os.path.splitext(os.fspath(fp))[1].lower() == ".webp":
                target_format = "WEBP"
        if target_format != "WEBP":
            return original_save(self, fp, format=format, **params)
        quality = params.get("quality")
        data = _encode_webp(self, int(quality) if quality else 90)
        if isinstance(fp, (str, os.PathLike)):
            with open(fp, "wb") as file:
                file.write(data)
        else:
            fp.write(data)

    Image.open = patched_open
    Image.Image.save = patched_save
    setattr(Image, _PATCH_FLAG, True)
    logger.info("Android WebP codec bridge installed for Pillow")
    return True
