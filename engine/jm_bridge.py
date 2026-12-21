#!/usr/bin/env python3
"""JSON Lines RPC engine for JMComic Desk.

Two transports are supported:

* stdio sidecar (desktop): stdout is reserved exclusively for protocol
  messages; all logs go to stderr.
* loopback TCP server (Android, driven through Chaquopy): ``start_server(token)``
  listens on ``127.0.0.1:<random port>``. The first line sent by a client must
  be the shared token; after that the same JSON Lines protocol applies.
"""

from __future__ import annotations

import argparse
import asyncio
import hmac
import json
import logging
import os
import sys
import threading
from typing import Any, Awaitable, Callable

# Lazy imports of backend modules happen after stdout has been redirected.
from jm_engine.protocol import EngineError, friendly_error


def log(message: str) -> None:
    print(f"[jm-engine] {message}", file=sys.stderr, flush=True)


def _encode_message(item: dict[str, Any]) -> bytes:
    return (json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


class EngineSession:
    """One JSONL protocol session bound to a backend instance."""

    def __init__(self, mock: bool):
        self.mock = mock
        self.out_queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        self.stop_event = asyncio.Event()
        self.backend: Any = None
        self._request_tasks: set[asyncio.Task[None]] = set()

    async def emit(self, event: str, data: dict[str, Any]) -> None:
        await self.out_queue.put({"event": event, "data": data})

    async def open(self) -> None:
        if self.mock:
            from jm_engine.mock_backend import MockBackend

            self.backend = MockBackend(self.emit)
        else:
            from jm_engine.backend import RealBackend

            self.backend = RealBackend(self.emit)

    def _handlers(self) -> dict[str, Callable[[dict[str, Any]], Awaitable[dict[str, Any]]]]:
        backend = self.backend
        return {
            "engine.health": backend.health,
            "album.preview": backend.preview_album,
            "album.search": backend.search_album,
            "library.archive_pages": backend.library_archive_pages,
            "download.start": backend.download,
            "download.cancel": backend.cancel,
        }

    async def handle_line(self, line: str) -> None:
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
            await self.out_queue.put({"id": req_id, "ok": True, "result": {"stopping": True}})
            self.stop_event.set()
            return

        try:
            handler = self._handlers().get(method)
            if handler is None:
                raise EngineError("UNKNOWN_METHOD", f"未知的引擎方法：{method}")
            result = await handler(params)
            await self.out_queue.put({"id": req_id, "ok": True, "result": result})
        except Exception as exc:  # noqa: BLE001 - protocol boundary
            error = friendly_error(exc)
            if error.code == "ENGINE_ERROR":
                log(f"{method} failed: {type(exc).__name__}: {exc}")
            await self.out_queue.put({"id": req_id, "ok": False, "error": error.to_dict()})

    def spawn_request(self, line: str) -> None:
        task = asyncio.create_task(self.handle_line(line))
        self._request_tasks.add(task)
        task.add_done_callback(self._request_tasks.discard)

    async def close(self) -> None:
        try:
            if self.backend is not None:
                await self.backend.close()
        except Exception as exc:  # noqa: BLE001
            log(f"backend close error: {exc}")
        for task in list(self._request_tasks):
            task.cancel()
        if self._request_tasks:
            await asyncio.gather(*self._request_tasks, return_exceptions=True)
        await self.out_queue.put(None)


async def run(protocol_out: Any, mock: bool) -> None:
    """Run the stdio sidecar until stdin closes or ``engine.shutdown`` arrives."""
    loop = asyncio.get_running_loop()
    in_queue: asyncio.Queue[str | None] = asyncio.Queue()
    session = EngineSession(mock)
    await session.open()

    async def writer() -> None:
        while True:
            item = await session.out_queue.get()
            if item is None:
                break
            try:
                protocol_out.write(_encode_message(item).decode("utf-8"))
                protocol_out.flush()
            except (BrokenPipeError, OSError):
                break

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
    stop_task = asyncio.create_task(session.stop_event.wait())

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
            session.spawn_request(line)
    finally:
        if not stop_task.done():
            stop_task.cancel()
        await session.close()
        try:
            await asyncio.wait_for(writer_task, timeout=3.0)
        except asyncio.TimeoutError:
            writer_task.cancel()


async def _run_tcp_session(
    reader: asyncio.StreamReader, writer: asyncio.StreamWriter, mock: bool
) -> None:
    session = EngineSession(mock)
    await session.open()

    async def writer_loop() -> None:
        while True:
            item = await session.out_queue.get()
            if item is None:
                break
            try:
                writer.write(_encode_message(item))
                await writer.drain()
            except (BrokenPipeError, OSError, ConnectionError):
                break

    writer_task = asyncio.create_task(writer_loop())
    stop_task = asyncio.create_task(session.stop_event.wait())
    try:
        while not session.stop_event.is_set():
            read_task = asyncio.create_task(reader.readline())
            done, _pending = await asyncio.wait(
                {read_task, stop_task}, return_when=asyncio.FIRST_COMPLETED
            )
            if stop_task in done:
                read_task.cancel()
                break
            raw = read_task.result()
            if not raw:
                break
            line = raw.decode("utf-8", errors="replace").strip()
            if line:
                session.spawn_request(line)
    finally:
        if not stop_task.done():
            stop_task.cancel()
        await session.close()
        try:
            await asyncio.wait_for(writer_task, timeout=3.0)
        except asyncio.TimeoutError:
            writer_task.cancel()


class LoopbackServer:
    """Loopback TCP listener running an asyncio loop in a background thread."""

    def __init__(self, token: str, mock: bool):
        self.token = token
        self.mock = mock
        self.loop: asyncio.AbstractEventLoop | None = None
        self.thread: threading.Thread | None = None
        self.stop_event: asyncio.Event | None = None
        self.port = 0
        self._ready = threading.Event()
        self._error: str | None = None
        self._clients: set[asyncio.StreamWriter] = set()

    def start(self, timeout: float = 20.0) -> int:
        self.thread = threading.Thread(
            target=self._run, name="jm-engine-loopback", daemon=True
        )
        self.thread.start()
        if not self._ready.wait(timeout):
            raise RuntimeError("engine loopback server did not start in time")
        if self._error:
            raise RuntimeError(self._error)
        if not self.port:
            raise RuntimeError("engine loopback server reported no port")
        return self.port

    def _run(self) -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        self.loop = loop
        try:
            loop.run_until_complete(self._main())
        except Exception as exc:  # noqa: BLE001
            log(f"loopback server error: {exc}")
            self._error = str(exc)
            self._ready.set()
        finally:
            try:
                pending = asyncio.all_tasks(loop)
                for task in pending:
                    task.cancel()
                if pending:
                    loop.run_until_complete(asyncio.gather(*pending, return_exceptions=True))
            except Exception as exc:  # noqa: BLE001
                log(f"loopback cleanup error: {exc}")
            loop.close()
            self.loop = None

    async def _main(self) -> None:
        self.stop_event = asyncio.Event()
        server = await asyncio.start_server(self._handle_client, "127.0.0.1", 0)
        sockets = server.sockets or []
        if not sockets:
            raise RuntimeError("engine loopback server has no listening socket")
        self.port = int(sockets[0].getsockname()[1])
        log(f"loopback server listening on 127.0.0.1:{self.port}")
        self._ready.set()
        try:
            await self.stop_event.wait()
        finally:
            # Close connected clients first so a restart does not have to wait
            # for them to disconnect on their own.
            for writer in list(self._clients):
                try:
                    writer.close()
                except Exception:  # noqa: BLE001
                    pass
            self._clients.clear()
            server.close()
            try:
                await asyncio.wait_for(server.wait_closed(), timeout=2.0)
            except asyncio.TimeoutError:
                pass

    async def _handle_client(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        self._clients.add(writer)
        try:
            try:
                raw = await asyncio.wait_for(reader.readline(), timeout=15.0)
            except asyncio.TimeoutError:
                log("loopback client handshake timed out")
                return
            supplied = raw.decode("utf-8", errors="replace").strip()
            if not self.token or not hmac.compare_digest(supplied, self.token):
                log("loopback client rejected: invalid token")
                return
            await _run_tcp_session(reader, writer, self.mock)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            log(f"loopback session error: {exc}")
        finally:
            self._clients.discard(writer)
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:  # noqa: BLE001
                pass

    def stop(self, timeout: float = 5.0) -> None:
        loop = self.loop
        stop_event = self.stop_event
        if loop is None or stop_event is None:
            return
        try:
            loop.call_soon_threadsafe(stop_event.set)
        except RuntimeError:
            pass
        if self.thread is not None:
            self.thread.join(timeout)
            if self.thread.is_alive():
                log("loopback server stop timed out")


_server_lock = threading.Lock()
_server: LoopbackServer | None = None


def start_server(token: str = "", mock: bool = False) -> int:
    """Start (or reuse) the loopback TCP server and return its port.

    Called from Kotlin through Chaquopy; the returned port is bound to
    127.0.0.1 only. A running server is reused only when the client presents
    the same token and mode; otherwise it is replaced so a reconnecting or
    recreated client never talks to a bridge bound to a stale token.
    """
    global _server
    if not logging.getLogger().handlers:
        logging.basicConfig(
            stream=sys.stderr,
            level=logging.WARNING,
            format="[jm-engine] %(levelname)s %(name)s: %(message)s",
        )
    try:
        from jm_engine.android_webp import install as install_android_webp

        if install_android_webp():
            log("Android WebP codec bridge enabled for Pillow")
    except Exception as exc:  # noqa: BLE001 - never block engine startup
        log(f"webp bridge install failed: {exc}")
    with _server_lock:
        existing = _server
        if (
            existing is not None
            and existing.port
            and existing.thread is not None
            and existing.thread.is_alive()
        ):
            if existing.token == str(token or "") and existing.mock == bool(mock):
                return existing.port
            log("replacing loopback server (client token or mode changed)")
            _server = None
            existing.stop()
        server = LoopbackServer(str(token or ""), bool(mock))
        port = server.start()
        _server = server
        return port


def stop_server(token: str = "") -> bool:
    """Stop the loopback TCP server if it is running.

    When ``token`` is given the server is only stopped if it was started with
    that token, so a stale client cannot tear down a newer bridge instance.
    """
    global _server
    with _server_lock:
        server = _server
        if server is None:
            return False
        if token and server.token != str(token):
            log("ignored stop_server from a stale client")
            return False
        _server = None
    server.stop()
    return True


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
