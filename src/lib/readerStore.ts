/**
 * Reader preferences and reading progress, persisted in localStorage.
 *
 * Progress is stored per album under `jmcomic-desk.reader.<albumId>` (the
 * original format only kept `chapterIndex` / `pageIndex`; older records are
 * upgraded transparently on read). Settings live under a separate key.
 */

export type ReadingMode = "scroll" | "single" | "double";
export type ReadingDirection = "ltr" | "rtl";
export type ScrollWidth = "comfort" | "wide" | "original";
export type PageFit = "contain" | "width" | "original";
export type PageGap = "none" | "tight" | "loose";
export type ReaderBackground = "ink" | "black" | "paper" | "sepia";

export type ReaderSettings = {
  mode: ReadingMode;
  direction: ReadingDirection;
  scrollWidth: ScrollWidth;
  pageFit: PageFit;
  pageGap: PageGap;
  background: ReaderBackground;
  /** 40–100, applied as a dim overlay over the pages. */
  brightness: number;
  /** Flip past the last page / scroll to the bottom to open the next chapter. */
  autoNext: boolean;
  /** Click the left / right third of the page to turn pages in paged modes. */
  tapToTurn: boolean;
  /** In double-page mode the first page of a chapter is shown alone. */
  doubleCoverAlone: boolean;
};

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  mode: "scroll",
  direction: "ltr",
  scrollWidth: "comfort",
  pageFit: "contain",
  pageGap: "tight",
  background: "ink",
  brightness: 100,
  autoNext: true,
  tapToTurn: true,
  doubleCoverAlone: true,
};

export type AlbumProgress = {
  chapterIndex: number;
  pageIndex: number;
  pageCount: number;
  chapterCount: number;
  readChapters: number[];
  finished: boolean;
  updatedAt: number;
};

const SETTINGS_KEY = "jmcomic-desk.reader.settings";
const PROGRESS_PREFIX = "jmcomic-desk.reader.";

function progressKey(albumId: string): string {
  return `${PROGRESS_PREFIX}${albumId}`;
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function clampNumber(value: unknown, minimum: number, maximum: number, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(maximum, Math.max(minimum, number));
}

export function sanitizeReaderSettings(raw: unknown): ReaderSettings {
  const source = raw && typeof raw === "object" ? (raw as Partial<Record<keyof ReaderSettings, unknown>>) : {};
  const defaults = DEFAULT_READER_SETTINGS;
  return {
    mode: pickEnum(source.mode, ["scroll", "single", "double"] as const, defaults.mode),
    direction: pickEnum(source.direction, ["ltr", "rtl"] as const, defaults.direction),
    scrollWidth: pickEnum(source.scrollWidth, ["comfort", "wide", "original"] as const, defaults.scrollWidth),
    pageFit: pickEnum(source.pageFit, ["contain", "width", "original"] as const, defaults.pageFit),
    pageGap: pickEnum(source.pageGap, ["none", "tight", "loose"] as const, defaults.pageGap),
    background: pickEnum(source.background, ["ink", "black", "paper", "sepia"] as const, defaults.background),
    brightness: Math.round(clampNumber(source.brightness, 40, 100, defaults.brightness)),
    autoNext: typeof source.autoNext === "boolean" ? source.autoNext : defaults.autoNext,
    tapToTurn: typeof source.tapToTurn === "boolean" ? source.tapToTurn : defaults.tapToTurn,
    doubleCoverAlone:
      typeof source.doubleCoverAlone === "boolean" ? source.doubleCoverAlone : defaults.doubleCoverAlone,
  };
}

export function loadReaderSettings(): ReaderSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (raw) return sanitizeReaderSettings(JSON.parse(raw));
  } catch {
    // Ignore storage errors in private browsing modes.
  }
  return { ...DEFAULT_READER_SETTINGS };
}

export function saveReaderSettings(settings: ReaderSettings): void {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors.
  }
}

function parseProgress(raw: string): AlbumProgress | null {
  try {
    const parsed = JSON.parse(raw) as Partial<AlbumProgress> & { chapterIndex?: unknown; pageIndex?: unknown };
    if (typeof parsed !== "object" || parsed === null) return null;
    const chapterIndex = Math.max(0, Math.round(Number(parsed.chapterIndex) || 0));
    const pageIndex = Math.max(0, Math.round(Number(parsed.pageIndex) || 0));
    const readChapters = Array.isArray(parsed.readChapters)
      ? Array.from(
          new Set(
            parsed.readChapters
              .map((value) => Math.round(Number(value)))
              .filter((value) => Number.isFinite(value) && value >= 0),
          ),
        ).sort((a, b) => a - b)
      : [];
    return {
      chapterIndex,
      pageIndex,
      pageCount: Math.max(0, Math.round(Number(parsed.pageCount) || 0)),
      chapterCount: Math.max(0, Math.round(Number(parsed.chapterCount) || 0)),
      readChapters,
      finished: Boolean(parsed.finished),
      updatedAt: Number(parsed.updatedAt) || 0,
    };
  } catch {
    return null;
  }
}

export function loadAlbumProgress(albumId: string): AlbumProgress | null {
  try {
    const raw = window.localStorage.getItem(progressKey(albumId));
    return raw ? parseProgress(raw) : null;
  } catch {
    return null;
  }
}

export function saveAlbumProgress(albumId: string, progress: AlbumProgress): void {
  try {
    window.localStorage.setItem(progressKey(albumId), JSON.stringify(progress));
  } catch {
    // Ignore storage errors.
  }
}

/** All stored album progress records, keyed by album id. */
export function listAlbumProgress(): Record<string, AlbumProgress> {
  const result: Record<string, AlbumProgress> = {};
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key || !key.startsWith(PROGRESS_PREFIX) || key === SETTINGS_KEY) continue;
      const albumId = key.slice(PROGRESS_PREFIX.length);
      if (!albumId || albumId === "settings") continue;
      const raw = window.localStorage.getItem(key);
      const parsed = raw ? parseProgress(raw) : null;
      if (parsed) result[albumId] = parsed;
    }
  } catch {
    // Ignore storage errors.
  }
  return result;
}

/** Whole-album reading percentage (0–100) from chapter/page progress. */
export function progressPercent(progress: AlbumProgress, chapterCount?: number, chapterPageCount?: number): number {
  if (progress.finished) return 100;
  const chapters = Math.max(1, chapterCount || progress.chapterCount || 1);
  const pageCount = chapterPageCount && chapterPageCount > 0 ? chapterPageCount : progress.pageCount;
  const read = new Set(progress.readChapters.filter((index) => index < chapters));
  const currentFraction = pageCount > 0 ? Math.min(1, (progress.pageIndex + 1) / pageCount) : 0;
  const readInCurrent = read.has(progress.chapterIndex) ? 1 : currentFraction;
  const total = (read.size - (read.has(progress.chapterIndex) ? 1 : 0) + readInCurrent) / chapters;
  return Math.round(Math.min(1, Math.max(0, total)) * 100);
}
