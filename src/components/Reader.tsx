import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from "react";
import {
  ArrowClockwise,
  ArrowLeft,
  ArrowsIn,
  ArrowsOut,
  CaretLeft,
  CaretRight,
  CheckCircle,
  GearSix,
  ListBullets,
  SquaresFour,
  WarningCircle,
  X,
} from "@phosphor-icons/react";

import * as api from "../lib/api";
import { isAndroid, registerBackHandler } from "../lib/platform";
import type { ReaderState } from "../lib/types";
import { clamp, cx, fileName } from "../lib/format";
import {
  DEFAULT_READER_SETTINGS,
  loadAlbumProgress,
  loadReaderSettings,
  saveAlbumProgress,
  saveReaderSettings,
  type ReaderBackground,
  type ReaderSettings,
  type ReadingDirection,
  type ReadingMode,
} from "../lib/readerStore";
import { SegmentedControl, Switch } from "./ui";

type Spread = { pages: number[] };
type Dim = { w: number; h: number };
type DrawerKind = "chapters" | "pages" | "settings" | null;

const LANDSCAPE_RATIO = 1.2;

/** Group pages into single pages / double spreads (landscape pages stand alone). */
function buildSpreads(pageCount: number, dims: Record<number, Dim>, coverAlone: boolean): Spread[] {
  const spreads: Spread[] = [];
  let index = 0;
  if (coverAlone && pageCount > 1) {
    spreads.push({ pages: [0] });
    index = 1;
  }
  const isLandscape = (page: number) => {
    const dim = dims[page];
    return Boolean(dim && dim.h > 0 && dim.w / dim.h > LANDSCAPE_RATIO);
  };
  while (index < pageCount) {
    if (isLandscape(index)) {
      spreads.push({ pages: [index] });
      index += 1;
      continue;
    }
    const next = index + 1;
    if (next < pageCount && !isLandscape(next)) {
      spreads.push({ pages: [index, next] });
      index += 2;
    } else {
      spreads.push({ pages: [index] });
      index += 1;
    }
  }
  return spreads;
}

function spreadIndexOf(spreads: Spread[], page: number): number {
  const found = spreads.findIndex((spread) => spread.pages.includes(page));
  return found >= 0 ? found : 0;
}

export function Reader({ state, onClose }: { state: ReaderState; onClose: () => void }) {
  const [initial] = useState(() => {
    const saved = loadAlbumProgress(state.albumId);
    const chapterCount = Math.max(1, state.chapters.length);
    const chapterIndex = Math.min(Math.max(0, saved?.chapterIndex ?? 0), chapterCount - 1);
    const pageIndex = Math.max(0, saved?.pageIndex ?? 0);
    return {
      chapterIndex,
      pageIndex,
      readChapters: saved?.readChapters ?? [],
      finished: saved?.finished ?? false,
    };
  });

  const [settings, setSettings] = useState<ReaderSettings>(() => loadReaderSettings());
  const [chapterIndex, setChapterIndex] = useState(initial.chapterIndex);
  const [pageIndex, setPageIndex] = useState(initial.pageIndex);
  const [readChapters, setReadChapters] = useState<number[]>(initial.readChapters);
  const [finished, setFinished] = useState(initial.finished);
  const [drawer, setDrawer] = useState<DrawerKind>(null);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [dims, setDims] = useState<Record<number, Dim>>({});
  const [zoom, setZoom] = useState(1);
  const [zoomNotice, setZoomNotice] = useState<number | null>(null);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [restoring, setRestoring] = useState(
    settings.mode === "scroll" && initial.pageIndex > 0,
  );

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef(0);
  const chromeTimerRef = useRef(0);
  const zoomTimerRef = useRef(0);
  const lastWheelRef = useRef(0);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const dragRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const suppressClickRef = useRef(false);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);
  const panRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    left: number;
    top: number;
    moved: boolean;
  } | null>(null);
  const scrollTapRef = useRef<{ x: number; y: number; time: number; id: number } | null>(null);
  const scrollPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const scrollPinchRef = useRef<{ distance: number; zoom: number } | null>(null);
  const scrollPinchActiveRef = useRef(false);
  const scrollResetPendingRef = useRef(false);
  const previousChapterRef = useRef(chapterIndex);
  const pendingScrollRef = useRef<number | null>(
    settings.mode === "scroll" && initial.pageIndex > 0 ? initial.pageIndex : null,
  );

  const chapter = state.chapters[chapterIndex] ?? null;
  const pages = chapter?.pages ?? [];
  const chapterCount = state.chapters.length;
  const safePage = pages.length ? Math.min(pageIndex, pages.length - 1) : 0;

  const spreads = useMemo(
    () => buildSpreads(pages.length, dims, settings.doubleCoverAlone),
    [pages.length, dims, settings.doubleCoverAlone],
  );
  const activeSpread = settings.mode === "double" ? spreadIndexOf(spreads, safePage) : safePage;
  const reachedEnd =
    pages.length > 0 &&
    (settings.mode === "double"
      ? (spreads[activeSpread]?.pages.includes(pages.length - 1) ?? false)
      : safePage >= pages.length - 1);

  const updateSettings = useCallback((patch: Partial<ReaderSettings>) => {
    setSettings((previous) => {
      const next = { ...previous, ...patch };
      saveReaderSettings(next);
      return next;
    });
  }, []);

  const applyZoom = useCallback((next: number) => {
    const clamped = Math.round(clamp(next * 100, 50, 300)) / 100;
    setZoom(clamped);
    setZoomNotice(clamped);
    window.clearTimeout(zoomTimerRef.current);
    zoomTimerRef.current = window.setTimeout(() => setZoomNotice(null), 900);
  }, []);

  // Track the active stage size so CSS `zoom` can scale a fixed-size box
  // (percentage-sized flex children do not grow under modern CSS zoom). In
  // scroll mode the same measurement gives the page strip its base width.
  useEffect(() => {
    const target = settings.mode === "scroll" ? scrollRef.current : stageRef.current;
    if (!target) return;
    const measure = () => {
      const w = target.clientWidth;
      const h = target.clientHeight;
      setStageSize((previous) => (previous.w === w && previous.h === h ? previous : { w, h }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  }, [settings.mode]);

  const drawerOpen = drawer !== null;
  const bumpChrome = useCallback(() => {
    setChromeVisible(true);
    window.clearTimeout(chromeTimerRef.current);
    if (drawerOpen) return;
    chromeTimerRef.current = window.setTimeout(() => setChromeVisible(false), 2800);
  }, [drawerOpen]);

  const toggleChrome = useCallback(() => {
    if (chromeVisible) {
      window.clearTimeout(chromeTimerRef.current);
      setChromeVisible(false);
    } else {
      bumpChrome();
    }
  }, [bumpChrome, chromeVisible]);

  /* ----------------------------- navigation ----------------------------- */

  const goChapter = useCallback(
    (next: number, options?: { page?: number | "last" }) => {
      const clamped = Math.min(Math.max(0, next), Math.max(0, chapterCount - 1));
      if (clamped === chapterIndex) return;
      const targetPages = state.chapters[clamped]?.pages ?? [];
      const lastIndex = Math.max(0, targetPages.length - 1);
      let targetPage = 0;
      if (options?.page === "last") targetPage = lastIndex;
      else if (typeof options?.page === "number") targetPage = Math.min(Math.max(0, options.page), lastIndex);
      const needsScroll = settings.mode === "scroll" && targetPage > 0;
      pendingScrollRef.current = needsScroll ? targetPage : null;
      scrollResetPendingRef.current = settings.mode === "scroll" && !needsScroll;
      setChapterIndex(clamped);
      setPageIndex(targetPage);
      setRestoring(needsScroll);
      setZoom(1);
      if (settings.mode === "scroll") scrollRef.current?.scrollTo({ top: 0 });
    },
    [chapterCount, chapterIndex, settings.mode, state.chapters],
  );

  const jumpToPage = useCallback(
    (index: number) => {
      if (!pages.length) return;
      const clamped = Math.min(Math.max(0, index), pages.length - 1);
      setPageIndex(clamped);
      if (settings.mode === "scroll") {
        const container = scrollRef.current;
        const target = container?.querySelector<HTMLElement>(`[data-page-index="${clamped}"]`);
        if (container && target) {
          const containerRect = container.getBoundingClientRect();
          const targetRect = target.getBoundingClientRect();
          container.scrollTop = Math.max(0, container.scrollTop + targetRect.top - containerRect.top - 8);
        }
      }
    },
    [pages.length, settings.mode],
  );

  const scrollByViewport = useCallback((direction: 1 | -1) => {
    const container = scrollRef.current;
    if (!container) return;
    container.scrollBy({ top: direction * container.clientHeight * 0.85, behavior: "smooth" });
  }, []);

  const stepPage = useCallback(
    (delta: 1 | -1) => {
      if (!pages.length) return;
      if (settings.mode === "double") {
        const next = activeSpread + delta;
        if (next >= 0 && next < spreads.length) {
          setPageIndex(spreads[next].pages[0]);
          return;
        }
      } else {
        const next = safePage + delta;
        if (next >= 0 && next < pages.length) {
          setPageIndex(next);
          return;
        }
      }
      if (!settings.autoNext) return;
      if (delta === 1 && chapterIndex < chapterCount - 1) goChapter(chapterIndex + 1);
      else if (delta === -1 && chapterIndex > 0) goChapter(chapterIndex - 1, { page: "last" });
    },
    [activeSpread, chapterCount, chapterIndex, goChapter, pages.length, safePage, settings.autoNext, settings.mode, spreads],
  );

  /* --------------------------- progress persistence --------------------------- */

  useEffect(() => {
    saveAlbumProgress(state.albumId, {
      chapterIndex,
      pageIndex: safePage,
      pageCount: pages.length,
      chapterCount,
      readChapters,
      finished,
      updatedAt: Date.now(),
    });
  }, [state.albumId, chapterIndex, safePage, pages.length, chapterCount, readChapters, finished]);

  useEffect(() => {
    if (!pages.length || !reachedEnd) return;
    setReadChapters((previous) =>
      previous.includes(chapterIndex) ? previous : [...previous, chapterIndex].sort((a, b) => a - b),
    );
  }, [reachedEnd, pages.length, chapterIndex]);

  useEffect(() => {
    if (chapterCount > 0 && readChapters.length >= chapterCount) setFinished(true);
  }, [readChapters, chapterCount]);

  useEffect(() => {
    setDims({});
  }, [chapterIndex]);

  /* --------------------------- scroll restore --------------------------- */

  useEffect(() => {
    if (settings.mode !== "scroll") {
      if (restoring) {
        pendingScrollRef.current = null;
        setRestoring(false);
      }
      return;
    }
    if (!restoring) return;
    const pending = pendingScrollRef.current;
    const container = scrollRef.current;
    if (pending === null || !container || pages.length === 0) {
      pendingScrollRef.current = null;
      setRestoring(false);
      return;
    }
    const targetIndex = Math.min(pending, pages.length - 1);
    let attempts = 0;
    let timer = 0;
    const step = () => {
      const target = container.querySelector<HTMLElement>(`[data-page-index="${targetIndex}"]`);
      if (target) {
        const containerRect = container.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        container.scrollTop = Math.max(0, container.scrollTop + targetRect.top - containerRect.top - 8);
      }
      attempts += 1;
      const nodes = Array.from(container.querySelectorAll<HTMLElement>("[data-page-index]"));
      const settled = nodes.slice(0, targetIndex + 1).every((node) => {
        const img = node.querySelector<HTMLImageElement>("img");
        return !img || img.complete;
      });
      if ((settled && attempts > 1) || attempts >= 16) {
        pendingScrollRef.current = null;
        setRestoring(false);
        return;
      }
      timer = window.setTimeout(step, 120);
    };
    step();
    return () => window.clearTimeout(timer);
  }, [chapterIndex, pages.length, restoring, settings.mode]);

  // Switching from paged modes back to the scroll strip: land on the current page.
  const previousModeRef = useRef(settings.mode);
  useEffect(() => {
    const previous = previousModeRef.current;
    previousModeRef.current = settings.mode;
    if (settings.mode === "scroll" && previous !== "scroll" && safePage > 0) {
      pendingScrollRef.current = safePage;
      setRestoring(true);
    }
  }, [settings.mode, safePage]);

  // Reset the scroll strip to the top after a chapter change commits. Doing
  // this only in goChapter (before the new pages render) can be undone by the
  // browser and leaves the footer slider stuck at the previous chapter's end.
  useEffect(() => {
    const changed = previousChapterRef.current !== chapterIndex;
    previousChapterRef.current = chapterIndex;
    if (!changed || settings.mode !== "scroll") {
      if (settings.mode !== "scroll") scrollResetPendingRef.current = false;
      return;
    }
    if (pendingScrollRef.current !== null) {
      scrollResetPendingRef.current = false;
      return;
    }
    const container = scrollRef.current;
    if (!container) {
      scrollResetPendingRef.current = false;
      return;
    }
    container.scrollTop = 0;
    setPageIndex(0);
    const raf = window.requestAnimationFrame(() => {
      container.scrollTop = 0;
      scrollResetPendingRef.current = false;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [chapterIndex, settings.mode]);

  /* --------------------------- auto next chapter (scroll) --------------------------- */

  useEffect(() => {
    if (settings.mode !== "scroll" || !settings.autoNext || chapterIndex >= chapterCount - 1) return;
    const root = scrollRef.current;
    const target = endRef.current;
    if (!root || !target) return;
    let timer = 0;
    let fired = false;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            if (fired) continue;
            timer = window.setTimeout(() => {
              fired = true;
              goChapter(chapterIndex + 1);
            }, 1500);
          } else {
            window.clearTimeout(timer);
          }
        }
      },
      { root, threshold: 0.55 },
    );
    observer.observe(target);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [settings.mode, settings.autoNext, chapterIndex, chapterCount, goChapter, restoring]);

  /* --------------------------- preload next pages (paged) --------------------------- */

  useEffect(() => {
    if (settings.mode === "scroll" || !pages.length) return;
    const nextIndexes =
      settings.mode === "double"
        ? [...(spreads[activeSpread + 1]?.pages ?? []), ...(spreads[activeSpread + 2]?.pages ?? [])]
        : [safePage + 1, safePage + 2];
    const previousIndexes =
      settings.mode === "double" ? (spreads[activeSpread - 1]?.pages ?? []) : [safePage - 1];
    for (const index of [...nextIndexes, ...previousIndexes]) {
      const path = pages[index];
      if (!path) continue;
      const preload = new Image();
      preload.src = api.mediaSrc(path);
    }
  }, [activeSpread, pages, safePage, settings.mode, spreads]);

  /* --------------------------- chrome auto-hide --------------------------- */

  useEffect(() => {
    bumpChrome();
    return () => window.clearTimeout(chromeTimerRef.current);
  }, [bumpChrome]);

  /* --------------------------- fullscreen --------------------------- */

  const toggleFullscreen = useCallback(() => {
    if (isAndroid) {
      // WebView has no usable Fullscreen API here; drive the native immersive
      // mode instead so the system bars hide/show reliably.
      setIsFullscreen((previous) => {
        const next = !previous;
        void api.setImmersive(next).catch(() => undefined);
        return next;
      });
      return;
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      void document.documentElement.requestFullscreen?.().catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    overlayRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!isAndroid) return;
    void api.setKeepScreenOn(true).catch(() => undefined);
    return () => {
      void api.setKeepScreenOn(false).catch(() => undefined);
      void api.setImmersive(false).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    return registerBackHandler(() => {
      if (drawer) {
        setDrawer(null);
        return true;
      }
      if (isFullscreen) {
        toggleFullscreen();
        return true;
      }
      onClose();
      return true;
    });
  }, [drawer, isFullscreen, onClose, toggleFullscreen]);

  useEffect(() => {
    const handleChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", handleChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleChange);
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      }
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
      window.clearTimeout(chromeTimerRef.current);
      window.clearTimeout(zoomTimerRef.current);
    };
  }, []);

  /* --------------------------- scroll tracking --------------------------- */

  const handleScroll = () => {
    if (rafRef.current) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0;
      if (scrollResetPendingRef.current) return;
      const container = scrollRef.current;
      if (!container) return;
      const nodes = container.querySelectorAll<HTMLElement>("[data-page-index]");
      if (!nodes.length) return;
      const anchor = container.getBoundingClientRect().top + Math.min(180, container.clientHeight * 0.3);
      let active = 0;
      nodes.forEach((node, index) => {
        if (node.getBoundingClientRect().top <= anchor) active = index;
      });
      setPageIndex((previous) => (previous === active ? previous : active));
    });
  };

  /* --------------------------- paged input: wheel / click / drag --------------------------- */

  useEffect(() => {
    const target = settings.mode === "scroll" ? scrollRef.current : stageRef.current;
    if (!target) return;
    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey) {
        event.preventDefault();
        applyZoom(zoomRef.current + (event.deltaY < 0 ? 0.1 : -0.1));
        return;
      }
      if (settings.mode === "scroll") return;
      // While zoomed in or using width / original fit the page can scroll on its own.
      if ((zoomRef.current > 1.01 || settings.pageFit !== "contain") && target.scrollHeight > target.clientHeight + 1) {
        return;
      }
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const delta = horizontal ? event.deltaX : event.deltaY;
      if (Math.abs(delta) < 2) return;
      event.preventDefault();
      const now = performance.now();
      if (now - lastWheelRef.current < 320) return;
      lastWheelRef.current = now;
      if (horizontal) {
        const forward = settings.direction === "rtl" ? delta < 0 : delta > 0;
        stepPage(forward ? 1 : -1);
      } else {
        stepPage(delta > 0 ? 1 : -1);
      }
    };
    target.addEventListener("wheel", handleWheel, { passive: false });
    return () => target.removeEventListener("wheel", handleWheel);
  }, [applyZoom, settings.direction, settings.mode, settings.pageFit, stepPage]);

  const handleStageClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) return;
    if ((event.target as HTMLElement).closest("button")) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / Math.max(1, rect.width);
    const inMiddle = ratio >= 0.32 && ratio <= 0.68;
    if (!settings.tapToTurn || inMiddle) {
      toggleChrome();
      return;
    }
    const forward = settings.direction === "rtl" ? ratio < 0.32 : ratio > 0.68;
    stepPage(forward ? 1 : -1);
  };

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button")) return;
    const stage = event.currentTarget;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort; swipe still works without it.
    }
    if (pointersRef.current.size >= 2) {
      // Second finger: switch from swipe / pan to pinch zoom.
      dragRef.current = null;
      panRef.current = null;
      const points = Array.from(pointersRef.current.values());
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      if (distance > 0) {
        pinchRef.current = { distance, zoom: zoomRef.current };
        suppressClickRef.current = true;
      }
      return;
    }
    dragRef.current = { x: event.clientX, y: event.clientY, time: performance.now() };
    const scrollable =
      stage.scrollHeight > stage.clientHeight + 1 || stage.scrollWidth > stage.clientWidth + 1;
    panRef.current = scrollable
      ? {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          left: stage.scrollLeft,
          top: stage.scrollTop,
          moved: false,
        }
      : null;
  };

  const handleStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const tracked = pointersRef.current.get(event.pointerId);
    if (!tracked) return;
    tracked.x = event.clientX;
    tracked.y = event.clientY;

    const pinch = pinchRef.current;
    if (pinch && pointersRef.current.size >= 2) {
      const points = Array.from(pointersRef.current.values());
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      if (distance > 0) applyZoom(pinch.zoom * (distance / pinch.distance));
      suppressClickRef.current = true;
      return;
    }

    const pan = panRef.current;
    if (pan && pan.pointerId === event.pointerId) {
      const dx = event.clientX - pan.x;
      const dy = event.clientY - pan.y;
      if (!pan.moved && Math.hypot(dx, dy) > 6) pan.moved = true;
      if (pan.moved) {
        // Zoomed-in / fit-width pages pan inside the stage instead of turning pages.
        const stage = event.currentTarget;
        stage.scrollLeft = pan.left - dx;
        stage.scrollTop = pan.top - dy;
        dragRef.current = null;
      }
    }
  };

  const handleStagePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(event.pointerId);
    const stage = event.currentTarget;
    try {
      if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    if (pinchRef.current) {
      if (pointersRef.current.size < 2) pinchRef.current = null;
      suppressClickRef.current = true;
      dragRef.current = null;
      panRef.current = null;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 80);
      return;
    }
    const pan = panRef.current;
    if (pan && pan.pointerId === event.pointerId) {
      panRef.current = null;
      if (pan.moved) {
        dragRef.current = null;
        return;
      }
    }
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (
      Math.abs(dx) > 64 &&
      Math.abs(dx) > Math.abs(dy) * 1.4 &&
      performance.now() - drag.time < 1200
    ) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 80);
      const forward = settings.direction === "rtl" ? dx > 0 : dx < 0;
      stepPage(forward ? 1 : -1);
    }
  };

  const handleStagePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (panRef.current?.pointerId === event.pointerId) panRef.current = null;
    dragRef.current = null;
  };

  /* --------------------------- scroll-mode tap to toggle chrome --------------------------- */

  const handleScrollPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    scrollPointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (scrollPointersRef.current.size >= 2) {
      // Two fingers down: the touch pinch handler owns the gesture.
      scrollTapRef.current = null;
      return;
    }
    scrollTapRef.current = {
      x: event.clientX,
      y: event.clientY,
      time: performance.now(),
      id: event.pointerId,
    };
  };

  const handleScrollPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const wasPinching = scrollPinchActiveRef.current;
    scrollPointersRef.current.delete(event.pointerId);
    const tap = scrollTapRef.current;
    scrollTapRef.current = null;
    if (wasPinching || !tap || tap.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 10) return;
    if (performance.now() - tap.time > 400) return;
    toggleChrome();
  };

  const handleScrollPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    scrollPointersRef.current.delete(event.pointerId);
    scrollTapRef.current = null;
  };

  // Scroll mode keeps native panning enabled (touch-action: pan-x pan-y), so
  // the browser may cancel pointer events once a drag turns into a scroll.
  // Non-passive touch listeners let us claim two-finger gestures for pinch
  // zoom and stop the WebView from zooming the whole page instead.
  useEffect(() => {
    if (settings.mode !== "scroll") return;
    const container = scrollRef.current;
    if (!container) return;
    const distanceOf = (touches: TouchList) =>
      Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
    const handleTouchStart = (event: TouchEvent) => {
      if (event.touches.length < 2) return;
      const distance = distanceOf(event.touches);
      if (distance <= 0) return;
      scrollPinchRef.current = { distance, zoom: zoomRef.current };
      scrollPinchActiveRef.current = true;
      scrollTapRef.current = null;
      if (event.cancelable) event.preventDefault();
    };
    const handleTouchMove = (event: TouchEvent) => {
      const pinch = scrollPinchRef.current;
      if (!pinch || event.touches.length < 2) return;
      if (event.cancelable) event.preventDefault();
      const distance = distanceOf(event.touches);
      if (distance > 0) applyZoom(pinch.zoom * (distance / pinch.distance));
    };
    const handleTouchEnd = (event: TouchEvent) => {
      if (event.touches.length < 2) scrollPinchRef.current = null;
      if (event.touches.length === 0) {
        window.setTimeout(() => {
          scrollPinchActiveRef.current = false;
        }, 80);
      }
    };
    container.addEventListener("touchstart", handleTouchStart, { passive: false });
    container.addEventListener("touchmove", handleTouchMove, { passive: false });
    container.addEventListener("touchend", handleTouchEnd);
    container.addEventListener("touchcancel", handleTouchEnd);
    return () => {
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("touchmove", handleTouchMove);
      container.removeEventListener("touchend", handleTouchEnd);
      container.removeEventListener("touchcancel", handleTouchEnd);
    };
  }, [applyZoom, settings.mode]);

  const handleDims = useCallback((index: number, width: number, height: number) => {
    if (!width || !height) return;
    setDims((previous) =>
      previous[index]?.w === width && previous[index]?.h === height
        ? previous
        : { ...previous, [index]: { w: width, h: height } },
    );
  }, []);

  /* --------------------------- keyboard --------------------------- */

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        if (event.key === "Escape") target?.blur();
        return;
      }
      if (event.metaKey || event.altKey) return;
      const key = event.key;

      if (key === "Escape") {
        if (drawer) {
          setDrawer(null);
        } else if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => undefined);
        } else {
          onClose();
        }
        return;
      }
      if (key === "f" || key === "F") {
        event.preventDefault();
        toggleFullscreen();
        return;
      }
      if (key === "c" || key === "C") {
        event.preventDefault();
        setDrawer((previous) => (previous === "chapters" ? null : "chapters"));
        return;
      }
      if (key === "g" || key === "G") {
        event.preventDefault();
        setDrawer((previous) => (previous === "pages" ? null : "pages"));
        return;
      }
      if (key === "s" || key === "S") {
        event.preventDefault();
        setDrawer((previous) => (previous === "settings" ? null : "settings"));
        return;
      }
      if (key === "h" || key === "H") {
        event.preventDefault();
        toggleChrome();
        return;
      }
      if (key === "[") {
        event.preventDefault();
        if (chapterIndex > 0) goChapter(chapterIndex - 1);
        return;
      }
      if (key === "]") {
        event.preventDefault();
        if (chapterIndex < chapterCount - 1) goChapter(chapterIndex + 1);
        return;
      }
      if (key === "+" || key === "=") {
        event.preventDefault();
        applyZoom(zoomRef.current + 0.1);
        return;
      }
      if (key === "-" || key === "_") {
        event.preventDefault();
        applyZoom(zoomRef.current - 0.1);
        return;
      }
      if (key === "0") {
        event.preventDefault();
        applyZoom(1);
        return;
      }
      if (key === "ArrowLeft" || key === "ArrowRight") {
        event.preventDefault();
        if (settings.mode === "scroll") {
          if (key === "ArrowLeft" && chapterIndex > 0) goChapter(chapterIndex - 1);
          else if (key === "ArrowRight" && chapterIndex < chapterCount - 1) goChapter(chapterIndex + 1);
          return;
        }
        const forwardKey = settings.direction === "rtl" ? "ArrowLeft" : "ArrowRight";
        stepPage(key === forwardKey ? 1 : -1);
        return;
      }
      if (settings.mode !== "scroll" && (key === "ArrowUp" || key === "ArrowDown")) {
        event.preventDefault();
        stepPage(key === "ArrowDown" ? 1 : -1);
        return;
      }
      if (key === "PageDown" || (key === " " && !event.shiftKey)) {
        event.preventDefault();
        if (settings.mode === "scroll") scrollByViewport(1);
        else stepPage(1);
        return;
      }
      if (key === "PageUp" || (key === " " && event.shiftKey)) {
        event.preventDefault();
        if (settings.mode === "scroll") scrollByViewport(-1);
        else stepPage(-1);
        return;
      }
      if (key === "Home") {
        event.preventDefault();
        if (settings.mode === "scroll") scrollRef.current?.scrollTo({ top: 0 });
        else setPageIndex(0);
        return;
      }
      if (key === "End") {
        event.preventDefault();
        if (settings.mode === "scroll") scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
        else setPageIndex(Math.max(0, pages.length - 1));
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [
    applyZoom,
    chapterCount,
    chapterIndex,
    drawer,
    goChapter,
    onClose,
    pages.length,
    scrollByViewport,
    settings.direction,
    settings.mode,
    stepPage,
    toggleChrome,
    toggleFullscreen,
  ]);

  /* --------------------------- derived navigation state --------------------------- */

  const canGoPrev =
    settings.mode === "double"
      ? activeSpread > 0 || (settings.autoNext && chapterIndex > 0)
      : safePage > 0 || (settings.autoNext && chapterIndex > 0);
  const canGoNext =
    settings.mode === "double"
      ? activeSpread < spreads.length - 1 || (settings.autoNext && chapterIndex < chapterCount - 1)
      : safePage < pages.length - 1 || (settings.autoNext && chapterIndex < chapterCount - 1);

  const currentSpreadPages =
    settings.mode === "double"
      ? (spreads[activeSpread]?.pages ?? [])
      : pages.length
        ? [safePage]
        : [];
  const isRtl = settings.direction === "rtl" && settings.mode !== "scroll";
  const leftDelta: 1 | -1 = isRtl ? 1 : -1;
  const rightDelta: 1 | -1 = isRtl ? -1 : 1;
  const dimOpacity = Math.max(0, Math.min(1, (100 - settings.brightness) / 100));

  const spreadStyle: CSSProperties = { zoom };
  if (stageSize.w > 0 && stageSize.h > 0) {
    if (settings.pageFit === "contain") {
      spreadStyle.width = `${stageSize.w}px`;
      spreadStyle.height = `${stageSize.h}px`;
    } else if (settings.pageFit === "width") {
      spreadStyle.width = `${stageSize.w}px`;
    }
  }

  // Scroll mode: give the page column an explicit pixel width so CSS zoom
  // scales both axes and the horizontal scrollbar can follow the zoom level.
  const scrollPagesStyle: CSSProperties = { zoom };
  if (settings.mode === "scroll" && stageSize.w > 0) {
    const maxWidth =
      settings.scrollWidth === "comfort" ? 820 : settings.scrollWidth === "wide" ? 1180 : Number.POSITIVE_INFINITY;
    scrollPagesStyle.width = `${Math.min(stageSize.w, maxWidth)}px`;
  }

  return (
    <div
      ref={overlayRef}
      className={cx(
        "reader-overlay",
        `reader-bg-${settings.background}`,
        !chromeVisible && "is-immersive",
      )}
      role="dialog"
      aria-modal="true"
      aria-label={`阅读 ${state.title}`}
      tabIndex={-1}
      onPointerMove={(event) => {
        if (event.pointerType !== "touch") bumpChrome();
      }}
    >
      <header className={cx("reader-bar", !chromeVisible && "is-hidden")}>
        <div className="reader-bar-left">
          <button type="button" className="reader-back" onClick={onClose}>
            <ArrowLeft size={18} />
            <span>返回书架</span>
          </button>
          <div className="reader-heading">
            <span className="reader-title">{state.title}</span>
            <span className="reader-sub">
              {chapter?.title ?? "没有章节"}
              <span className="reader-dot">·</span>
              {state.sourceLabel}
            </span>
          </div>
        </div>

        <div className="reader-bar-center">
          <button
            type="button"
            className="reader-icon-btn"
            onClick={() => goChapter(chapterIndex - 1)}
            disabled={chapterIndex <= 0}
            aria-label="上一话"
            title="上一话（[）"
          >
            <CaretLeft size={18} />
          </button>
          <button
            type="button"
            className="reader-chapter-btn"
            onClick={() => setDrawer((previous) => (previous === "chapters" ? null : "chapters"))}
            aria-label="打开章节目录"
            title="章节目录（C）"
          >
            <ListBullets size={16} />
            <span className="reader-chapter-btn-label">
              {chapterIndex + 1} / {chapterCount} · {chapter?.title ?? "没有章节"}
            </span>
          </button>
          <button
            type="button"
            className="reader-icon-btn"
            onClick={() => goChapter(chapterIndex + 1)}
            disabled={chapterIndex >= chapterCount - 1}
            aria-label="下一话"
            title="下一话（]）"
          >
            <CaretRight size={18} />
          </button>
        </div>

        <div className="reader-bar-right">
          <button
            type="button"
            className="reader-count-btn"
            onClick={() => setDrawer((previous) => (previous === "pages" ? null : "pages"))}
            aria-label="页面总览"
            title="页面总览（G）"
          >
            <SquaresFour size={15} />
            <span>{pages.length ? `${safePage + 1} / ${pages.length}` : "—"}</span>
          </button>
          <button
            type="button"
            className={cx("reader-icon-btn", drawer === "settings" && "is-active")}
            onClick={() => setDrawer((previous) => (previous === "settings" ? null : "settings"))}
            aria-label="阅读设置"
            title="阅读设置（S）"
          >
            <GearSix size={18} />
          </button>
          <button
            type="button"
            className="reader-icon-btn reader-fullscreen-btn"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? "退出全屏" : "全屏"}
            title={isFullscreen ? "退出全屏（F）" : "全屏（F）"}
          >
            {isFullscreen ? <ArrowsIn size={18} /> : <ArrowsOut size={18} />}
          </button>
        </div>
      </header>

      {settings.mode === "scroll" ? (
        <div
          ref={scrollRef}
          className="reader-scroll"
          onScroll={handleScroll}
          onPointerDown={handleScrollPointerDown}
          onPointerUp={handleScrollPointerUp}
          onPointerCancel={handleScrollPointerCancel}
        >
          {pages.length === 0 ? (
            <div className="reader-empty">这一话没有可显示的图片。</div>
          ) : (
            <div
              className={cx(
                "reader-strip",
                `reader-width-${settings.scrollWidth}`,
                `reader-gap-${settings.pageGap}`,
              )}
            >
              <div className="reader-pages" style={scrollPagesStyle}>
                {pages.map((page, index) => (
                  <ReaderPage
                    key={`${chapterIndex}-${index}`}
                    path={page}
                    index={index}
                    eager={restoring || Math.abs(index - safePage) <= 2}
                    onDims={handleDims}
                  />
                ))}
              </div>
              <div ref={endRef} className="reader-end">
                {chapterIndex < chapterCount - 1 ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary btn-md reader-end-btn"
                      onClick={() => goChapter(chapterIndex + 1)}
                    >
                      <CaretRight size={16} />
                      <span>下一话：{state.chapters[chapterIndex + 1]?.title ?? ""}</span>
                    </button>
                    {settings.autoNext ? (
                      <span className="reader-end-text">即将自动进入下一话，向上滚动可取消</span>
                    ) : null}
                  </>
                ) : (
                  <span className="reader-end-text">已读完最后一话</span>
                )}
                <span className="reader-end-hint reader-end-hint-keyboard">
                  ← / → 切换章节 · 空格翻页 · C 目录 · G 页面 · S 设置 · F 全屏
                </span>
                <span className="reader-end-hint reader-end-hint-touch">
                  轻点画面显示 / 隐藏工具栏 · 上下滑动连续阅读
                </span>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div
          ref={stageRef}
          className={cx(
            "reader-stage",
            `reader-fit-${settings.pageFit}`,
            isRtl ? "reader-dir-rtl" : "reader-dir-ltr",
          )}
          onClick={handleStageClick}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerCancel}
        >
          {pages.length === 0 ? (
            <div className="reader-empty">这一话没有可显示的图片。</div>
          ) : (
            <div
              className={cx("reader-spread", settings.mode === "double" && "is-double", isRtl && "is-rtl")}
              style={spreadStyle}
            >
              {currentSpreadPages.map((pageIndexValue) => (
                <div key={`${chapterIndex}-${pageIndexValue}`} className="reader-stage-page">
                  <ReaderPage
                    path={pages[pageIndexValue]}
                    index={pageIndexValue}
                    eager
                    variant="stage"
                    onDims={handleDims}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {settings.mode !== "scroll" ? (
        <>
          <button
            type="button"
            className={cx("reader-nav-btn reader-nav-prev", !chromeVisible && "is-hidden")}
            onClick={(event) => {
              event.stopPropagation();
              stepPage(leftDelta);
            }}
            disabled={leftDelta === 1 ? !canGoNext : !canGoPrev}
            aria-label={leftDelta === 1 ? "下一页" : "上一页"}
            title={leftDelta === 1 ? "下一页" : "上一页"}
          >
            <CaretLeft size={26} />
          </button>
          <button
            type="button"
            className={cx("reader-nav-btn reader-nav-next", !chromeVisible && "is-hidden")}
            onClick={(event) => {
              event.stopPropagation();
              stepPage(rightDelta);
            }}
            disabled={rightDelta === 1 ? !canGoNext : !canGoPrev}
            aria-label={rightDelta === 1 ? "下一页" : "上一页"}
            title={rightDelta === 1 ? "下一页" : "上一页"}
          >
            <CaretRight size={26} />
          </button>
          {reachedEnd && chapterIndex >= chapterCount - 1 && pages.length > 0 ? (
            <span className="reader-end-chip">已读完最后一话</span>
          ) : null}
        </>
      ) : null}

      {dimOpacity > 0 ? (
        <div className="reader-dim" style={{ opacity: dimOpacity }} aria-hidden="true" />
      ) : null}

      {zoomNotice !== null ? (
        <div className="reader-zoom-toast" role="status">
          {Math.round(zoomNotice * 100)}%
        </div>
      ) : null}

      <footer className={cx("reader-footer", !chromeVisible && "is-hidden")}>
        <button
          type="button"
          className="reader-icon-btn"
          onClick={() => goChapter(chapterIndex - 1)}
          disabled={chapterIndex <= 0}
          aria-label="上一话"
          title="上一话（[）"
        >
          <CaretLeft size={18} />
        </button>
        <div className="reader-slider-wrap">
          <input
            type="range"
            className="reader-slider"
            min={0}
            max={Math.max(0, pages.length - 1)}
            step={1}
            value={safePage}
            disabled={pages.length <= 1}
            onChange={(event) => jumpToPage(Number(event.target.value))}
            aria-label="本话进度"
            aria-valuetext={pages.length ? `第 ${safePage + 1} 页，共 ${pages.length} 页` : "没有页面"}
          />
        </div>
        <span className="reader-footer-count" aria-live="polite">
          {pages.length ? `${safePage + 1} / ${pages.length}` : "—"}
        </span>
        <button
          type="button"
          className="reader-icon-btn"
          onClick={() => goChapter(chapterIndex + 1)}
          disabled={chapterIndex >= chapterCount - 1}
          aria-label="下一话"
          title="下一话（]）"
        >
          <CaretRight size={18} />
        </button>
      </footer>

      {drawer ? (
        <div className="reader-scrim" aria-hidden="true" onClick={() => setDrawer(null)} />
      ) : null}

      {drawer === "chapters" ? (
        <ChapterDrawer
          chapters={state.chapters}
          chapterIndex={chapterIndex}
          readChapters={readChapters}
          onSelect={(index) => {
            goChapter(index);
            setDrawer(null);
          }}
          onClose={() => setDrawer(null)}
        />
      ) : null}

      {drawer === "pages" ? (
        <PageDrawer
          pages={pages}
          currentPage={safePage}
          onSelect={(index) => {
            jumpToPage(index);
            setDrawer(null);
          }}
          onClose={() => setDrawer(null)}
        />
      ) : null}

      {drawer === "settings" ? (
        <SettingsPanel
          settings={settings}
          zoom={zoom}
          onChange={updateSettings}
          onZoom={applyZoom}
          onReset={() => {
            updateSettings({ ...DEFAULT_READER_SETTINGS });
            applyZoom(1);
          }}
          onClose={() => setDrawer(null)}
        />
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Panels                                                                     */
/* -------------------------------------------------------------------------- */

function ChapterDrawer({
  chapters,
  chapterIndex,
  readChapters,
  onSelect,
  onClose,
}: {
  chapters: ReaderState["chapters"];
  chapterIndex: number;
  readChapters: number[];
  onSelect: (index: number) => void;
  onClose: () => void;
}) {
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "center" });
  }, []);

  return (
    <aside className="reader-drawer reader-drawer-left" role="dialog" aria-label="章节目录">
      <div className="reader-drawer-head">
        <div>
          <p className="reader-drawer-eyebrow">章节目录</p>
          <h2 className="reader-drawer-title">共 {chapters.length} 话</h2>
        </div>
        <button type="button" className="reader-icon-btn" onClick={onClose} aria-label="关闭目录">
          <X size={18} />
        </button>
      </div>
      <div className="reader-drawer-body">
        <ul className="reader-chapter-list">
          {chapters.map((item, index) => {
            const active = index === chapterIndex;
            const read = readChapters.includes(index);
            return (
              <li key={`${item.title}-${index}`}>
                <button
                  ref={active ? activeRef : undefined}
                  type="button"
                  className={cx(
                    "reader-chapter-item",
                    active && "is-active",
                    read && !active && "is-read",
                  )}
                  onClick={() => onSelect(index)}
                >
                  <span className="reader-chapter-index">{String(index + 1).padStart(2, "0")}</span>
                  <span className="reader-chapter-copy">
                    <span className="reader-chapter-name">{item.title}</span>
                    <span className="reader-chapter-meta">{item.pages.length} 页</span>
                  </span>
                  {active ? (
                    <span className="reader-chapter-tag">阅读中</span>
                  ) : read ? (
                    <CheckCircle size={17} weight="fill" className="reader-chapter-done" aria-label="已读" />
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}

function PageDrawer({
  pages,
  currentPage,
  onSelect,
  onClose,
}: {
  pages: string[];
  currentPage: number;
  onSelect: (index: number) => void;
  onClose: () => void;
}) {
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "center" });
  }, []);

  return (
    <aside className="reader-drawer reader-drawer-right" role="dialog" aria-label="页面总览">
      <div className="reader-drawer-head">
        <div>
          <p className="reader-drawer-eyebrow">页面总览</p>
          <h2 className="reader-drawer-title">
            第 {pages.length ? currentPage + 1 : 0} / {pages.length} 页
          </h2>
        </div>
        <button type="button" className="reader-icon-btn" onClick={onClose} aria-label="关闭页面总览">
          <X size={18} />
        </button>
      </div>
      <div className="reader-drawer-body">
        <div className="reader-page-grid">
          {pages.map((page, index) => (
            <button
              key={`${index}-${page}`}
              ref={index === currentPage ? activeRef : undefined}
              type="button"
              className={cx("reader-page-thumb", index === currentPage && "is-active")}
              onClick={() => onSelect(index)}
              aria-label={`跳到第 ${index + 1} 页`}
              title={`第 ${index + 1} 页`}
            >
              <img src={api.mediaSrc(page)} alt="" loading="lazy" decoding="async" draggable={false} />
              <span className="reader-page-thumb-no">{index + 1}</span>
            </button>
          ))}
        </div>
      </div>
    </aside>
  );
}

const BACKGROUND_OPTIONS: Array<{ value: ReaderBackground; label: string; color: string }> = [
  { value: "ink", label: "墨黑", color: "#171512" },
  { value: "black", label: "纯黑", color: "#000000" },
  { value: "paper", label: "纸白", color: "#f2ede3" },
  { value: "sepia", label: "护眼", color: "#e9dcc3" },
];

function SettingsPanel({
  settings,
  zoom,
  onChange,
  onZoom,
  onReset,
  onClose,
}: {
  settings: ReaderSettings;
  zoom: number;
  onChange: (patch: Partial<ReaderSettings>) => void;
  onZoom: (value: number) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const paged = settings.mode !== "scroll";
  return (
    <aside className="reader-settings" role="dialog" aria-label="阅读设置">
      <div className="reader-settings-head">
        <h2 className="reader-settings-title">阅读设置</h2>
        <div className="reader-settings-head-actions">
          <button type="button" className="reader-text-btn" onClick={onReset}>
            恢复默认
          </button>
          <button type="button" className="reader-icon-btn" onClick={onClose} aria-label="关闭阅读设置">
            <X size={18} />
          </button>
        </div>
      </div>

      <div className="reader-settings-body">
        <section className="reader-setting">
          <h3>阅读模式</h3>
          <SegmentedControl<ReadingMode>
            value={settings.mode}
            onChange={(value) => onChange({ mode: value })}
            size="sm"
            fullWidth
            ariaLabel="阅读模式"
            options={[
              { value: "scroll", label: "长条滚动" },
              { value: "single", label: "单页" },
              { value: "double", label: "双页" },
            ]}
          />
        </section>

        {paged ? (
          <section className="reader-setting">
            <h3>翻页方向</h3>
            <SegmentedControl<ReadingDirection>
              value={settings.direction}
              onChange={(value) => onChange({ direction: value })}
              size="sm"
              fullWidth
              ariaLabel="翻页方向"
              options={[
                { value: "ltr", label: "从左到右" },
                { value: "rtl", label: "从右到左" },
              ]}
            />
          </section>
        ) : null}

        <section className="reader-setting">
          <h3>{paged ? "页面适配" : "画面宽度"}</h3>
          {paged ? (
            <SegmentedControl
              value={settings.pageFit}
              onChange={(value) => onChange({ pageFit: value })}
              size="sm"
              fullWidth
              ariaLabel="页面适配"
              options={[
                { value: "contain", label: "适应屏幕" },
                { value: "width", label: "适应宽度" },
                { value: "original", label: "原始大小" },
              ]}
            />
          ) : (
            <SegmentedControl
              value={settings.scrollWidth}
              onChange={(value) => onChange({ scrollWidth: value })}
              size="sm"
              fullWidth
              ariaLabel="画面宽度"
              options={[
                { value: "comfort", label: "适宽" },
                { value: "wide", label: "宽幅" },
                { value: "original", label: "原始" },
              ]}
            />
          )}
        </section>

        <section className="reader-setting">
          <h3>
            画面缩放 <span className="reader-setting-value">{Math.round(zoom * 100)}%</span>
          </h3>
          <input
            type="range"
            className="reader-range"
            min={50}
            max={300}
            step={5}
            value={Math.round(zoom * 100)}
            onChange={(event) => onZoom(Number(event.target.value) / 100)}
            aria-label="画面缩放"
          />
          <p className="reader-setting-hint">
            {isAndroid ? "双指捏合缩放画面，放大后可拖动查看" : "Ctrl + 滚轮缩放，按 0 恢复 100%"}
          </p>
        </section>

        {!paged ? (
          <section className="reader-setting">
            <h3>页面间距</h3>
            <SegmentedControl
              value={settings.pageGap}
              onChange={(value) => onChange({ pageGap: value })}
              size="sm"
              fullWidth
              ariaLabel="页面间距"
              options={[
                { value: "none", label: "无缝" },
                { value: "tight", label: "紧凑" },
                { value: "loose", label: "宽松" },
              ]}
            />
          </section>
        ) : null}

        {settings.mode === "double" ? (
          <section className="reader-setting reader-setting-plain">
            <Switch
              checked={settings.doubleCoverAlone}
              onChange={(checked) => onChange({ doubleCoverAlone: checked })}
              label="首页单独显示"
              description="第一页独占一屏，之后两页并排；宽幅跨页自动独占"
            />
          </section>
        ) : null}

        <section className="reader-setting">
          <h3>背景</h3>
          <div className="reader-swatches" role="radiogroup" aria-label="阅读背景">
            {BACKGROUND_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={settings.background === option.value}
                className={cx(
                  "reader-swatch",
                  settings.background === option.value && "is-active",
                )}
                onClick={() => onChange({ background: option.value })}
              >
                <span className="reader-swatch-dot" style={{ background: option.color }} />
                <span>{option.label}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="reader-setting">
          <h3>
            亮度 <span className="reader-setting-value">{settings.brightness}%</span>
          </h3>
          <input
            type="range"
            className="reader-range"
            min={40}
            max={100}
            step={5}
            value={settings.brightness}
            onChange={(event) => onChange({ brightness: Number(event.target.value) })}
            aria-label="阅读亮度"
          />
        </section>

        <section className="reader-setting reader-setting-plain reader-setting-stack">
          <Switch
            checked={settings.autoNext}
            onChange={(checked) => onChange({ autoNext: checked })}
            label="自动进入下一话"
            description="翻过末页或滚动到底时自动切换到下一话"
          />
          {paged ? (
            <Switch
              checked={settings.tapToTurn}
              onChange={(checked) => onChange({ tapToTurn: checked })}
              label="点击左右区域翻页"
              description={
                isAndroid
                  ? "关闭后点击画面只显示 / 隐藏工具栏，用滑动、底部进度条或章节按钮翻页"
                  : "关闭后点击画面只显示 / 隐藏工具栏，用滚轮、按钮或键盘翻页"
              }
            />
          ) : null}
        </section>

        <p className="reader-settings-foot reader-settings-foot-keyboard">
          快捷键：← / → 翻页 · PageUp / PageDown 翻页 · [ / ] 切换章节 · C 目录 · G 页面 · F 全屏 · H 隐藏工具栏 · Esc 返回
        </p>
        <p className="reader-settings-foot reader-settings-foot-touch">
          触控：左右滑动或点击两侧翻页 · 双指缩放 · 放大后拖动画面 · 轻点画面切换工具栏
        </p>
      </div>
    </aside>
  );
}

/* -------------------------------------------------------------------------- */
/* Page image                                                                 */
/* -------------------------------------------------------------------------- */

function ReaderPage({
  path,
  index,
  eager,
  variant = "scroll",
  onDims,
}: {
  path: string;
  index: number;
  eager: boolean;
  variant?: "scroll" | "stage";
  onDims?: (index: number, width: number, height: number) => void;
}) {
  const [src, setSrc] = useState(() => api.mediaSrc(path));
  const [failed, setFailed] = useState(false);
  const [fallbackTried, setFallbackTried] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setSrc(api.mediaSrc(path));
    setFailed(false);
    setFallbackTried(false);
    setAttempt(0);
  }, [path]);

  const handleError = () => {
    if (fallbackTried || /^(data:|blob:)/i.test(path)) {
      setFailed(true);
      return;
    }
    // Asset protocol unavailable or blocked: fall back to reading bytes over IPC.
    setFallbackTried(true);
    api
      .readImageFile(path)
      .then((dataUrl) => setSrc(dataUrl))
      .catch(() => setFailed(true));
  };

  const retry = () => {
    setFailed(false);
    setFallbackTried(false);
    setSrc(api.mediaSrc(path));
    setAttempt((value) => value + 1);
  };

  return (
    <div className={cx("reader-page", variant === "stage" && "is-stage")} data-page-index={index}>
      {failed ? (
        <div className="reader-page-error" role="alert">
          <WarningCircle size={22} />
          <span>第 {index + 1} 页加载失败</span>
          <code>{fileName(path)}</code>
          <button type="button" className="reader-retry" onClick={retry}>
            <ArrowClockwise size={14} />
            <span>重试</span>
          </button>
        </div>
      ) : (
        <img
          key={attempt}
          className="reader-page-img"
          src={src}
          alt={`第 ${index + 1} 页`}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          draggable={false}
          onError={handleError}
          onLoad={(event) => onDims?.(index, event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)}
        />
      )}
    </div>
  );
}
