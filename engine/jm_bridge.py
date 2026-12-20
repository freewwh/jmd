#!/usr/bin/env python3
"""JSON Lines RPC sidecar for JMComic Desk.

stdout is reserved exclusively for protocol messages; all logs go to stderr.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sys
import threading
from typing import Any

# Lazy imports of backend modules happen after stdout has been redirected.
from jm_engine.protocol import EngineError, friendly_error


def log(message: str) -> None:
    print(f"[jm-engine] {message}", file=sys.stderr, flush=True)


async def run(protocol_out: Any, mock: bool) -> None:
    loop = asyncio.get_running_loop()
    in_queue: asyncio.Queue[str | None] = asyncio.Queue()
    out_queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
    stop_event = asyncio.Event()

    async def emit(event: str, data: dict[str, Any]) -> None:
        await out_queue.put({"event": event, "data": data})

    if mock:
        from jm_engine.mock_backend import MockBackend

        backend: Any = MockBackend(emit)
    else:
        from jm_engine.backend import RealBackend

        backend = RealBackend(emit)

    async def writer() -> None:
        while True:
            item = await out_queue.get()
            if item is None:
                break
            try:
                protocol_out.write(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n")
                protocol_out.flush()
            except (BrokenPipeError, OSError):
                break

    handlers = {
        "engine.health": backend.health,
        "album.preview": backend.preview_album,
        "album.search": backend.search_album,
        "library.archive_pages": backend.library_archive_pages,
        "download.start": backend.download,
        "download.cancel": backend.cancel,
    }

    async def handle_line(line: str) -> None:
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            log("ignored invalid JSON request")
            return
        if not isinstance(request, dict):
            return
        req_id = request.get("id")
        method = str(request.get("method") or "")
        params = request.get("params") or {}

        if method == "engine.shutdown":
            await out_queue.put({"id": req_id, "ok": True, "result": {"stopping": True}})
            stop_event.set()
            return

        try:
            handler = handlers.get(method)
            if handler is None:
                raise EngineError("UNKNOWN_METHOD", f"未知的引擎方法：{method}")
            result = await handler(params)
            await out_queue.put({"id": req_id, "ok": True, "result": result})
        except Exception as exc:  # noqa: BLE001 - protocol boundary
            error = friendly_error(exc)
            if error.code == "ENGINE_ERROR":
                log(f"{method} failed: {type(exc).__name__}: {exc}")
            await out_queue.put({"id": req_id, "ok": False, "error": error.to_dict()})

    def reader() -> None:
        try:
            for raw_line in sys.stdin:
                line = raw_line.strip()
                if line:
                    loop.call_soon_threadsafe(in_queue.put_nowait, line)
        except Exception as exc:  # noqa: BLE001 - reader thread must never crash silently
            log(f"stdin reader error: {exc}")
        finally:
            try:
                loop.call_soon_threadsafe(in_queue.put_nowait, None)
            except RuntimeError:
                pass

    writer_task = asyncio.create_task(writer())
    threading.Thread(target=reader, daemon=True, name="jm-engine-stdin").start()
    request_tasks: set[asyncio.Task[None]] = set()
    stop_task = asyncio.create_task(stop_event.wait())

    try:
        while True:
            get_task = asyncio.create_task(in_queue.get())
            done, _pending = await asyncio.wait(
                {get_task, stop_task}, return_when=asyncio.FIRST_COMPLETED
            )
            if stop_task in done:
                get_task.cancel()
                break
            line = get_task.result()
            if line is None:
                break
            task = asyncio.create_task(handle_line(line))
            request_tasks.add(task)
            task.add_done_callback(request_tasks.discard)
    finally:
        if not stop_task.done():
            stop_task.cancel()
        try:
            await backend.close()
        except Exception as exc:  # noqa: BLE001
            log(f"backend close error: {exc}")
        for task in list(request_tasks):
            task.cancel()
        if request_tasks:
            await asyncio.gather(*request_tasks, return_exceptions=True)
        await out_queue.put(None)
        try:
            await asyncio.wait_for(writer_task, timeout=3.0)
        except asyncio.TimeoutError:
            writer_task.cancel()


def main() -> None:
    parser = argparse.ArgumentParser(description="JMComic Desk engine sidecar")
    parser.add_argument("--mock", action="store_true", help="use the in-memory mock backend")
    args = parser.parse_args()

    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")

    protocol_out = sys.stdout
    # Anything printed by jmcomic or third-party libraries must not corrupt JSONL on stdout.
    sys.stdout = sys.stderr
    logging.basicConfig(
        stream=sys.stderr,
        level=logging.WARNING,
        format="[jm-engine] %(levelname)s %(name)s: %(message)s",
    )

    mock = bool(args.mock or os.environ.get("JM_ENGINE_MOCK") == "1")
    try:
        asyncio.run(run(protocol_out, mock))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
