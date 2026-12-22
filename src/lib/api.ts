import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

import type {
  AlbumPreview,
  AlbumSearchResult,
  ApiError,
  AppSettings,
  ArchiveChaptersResult,
  BootstrapPayload,
  CreateTaskPayload,
  DownloadTask,
  EngineStatus,
  LibraryAlbum,
  LibraryChapter,
  LibraryDeleteResult,
  LocalAlbumStatus,
  SearchMainTag,
  TaskOptions,
  TaskProgress,
  UpdateInfo,
  UpdatePrefs,
  UpdateProgress,
  UpdateState,
} from "./types";
import { clamp } from "./format";
import { isAndroid } from "./platform";

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** Turn a local file path into something an <img> can load. */
export function mediaSrc(path: string): string {
  if (!path) return "";
  if (/^(data:|https?:|blob:)/i.test(path)) return path;
  return IS_TAURI ? convertFileSrc(path) : path;
}

export async function bootstrap(): Promise<BootstrapPayload> {
  return IS_TAURI ? invoke<BootstrapPayload>("app_bootstrap") : mock.bootstrap();
}

export async function previewAlbum(input: string): Promise<AlbumPreview> {
  return IS_TAURI ? invoke<AlbumPreview>("preview_album", { input }) : mock.previewAlbum(input);
}

const SEARCH_TAG_CODES: Record<SearchMainTag, number> = { site: 0, work: 1, author: 2, tag: 3 };

export async function searchAlbums(
  query: string,
  page = 1,
  mainTag: SearchMainTag = "site",
): Promise<AlbumSearchResult> {
  return IS_TAURI
    ? invoke<AlbumSearchResult>("search_albums", {
        query,
        page,
        mainTag: SEARCH_TAG_CODES[mainTag] ?? 0,
      })
    : mock.searchAlbums(query, page, mainTag);
}

export async function albumLocalStatus(
  downloadDir: string,
  albumId: string,
  title: string,
): Promise<LocalAlbumStatus> {
  return IS_TAURI
    ? invoke<LocalAlbumStatus>("album_local_status", { downloadDir, albumId, title })
    : mock.albumLocalStatus(downloadDir, albumId, title);
}

export async function libraryScan(): Promise<LibraryAlbum[]> {
  return IS_TAURI ? invoke<LibraryAlbum[]>("library_scan") : mock.libraryScan();
}

export async function libraryDelete(payload: {
  albumId: string;
  dirs: string[];
  exportFiles: string[];
  deleteOriginals: boolean;
  deleteExports: boolean;
}): Promise<LibraryDeleteResult> {
  return IS_TAURI
    ? invoke<LibraryDeleteResult>("library_delete", {
        albumId: payload.albumId,
        dirs: payload.dirs,
        exportFiles: payload.exportFiles,
        deleteOriginals: payload.deleteOriginals,
        deleteExports: payload.deleteExports,
      })
    : mock.libraryDelete(payload);
}

export async function libraryArchiveChapters(archivePath: string): Promise<ArchiveChaptersResult> {
  return IS_TAURI
    ? invoke<ArchiveChaptersResult>("library_archive_chapters", { archivePath })
    : mock.libraryArchiveChapters(archivePath);
}

export async function openFile(path: string): Promise<void> {
  if (IS_TAURI) {
    await invoke("open_file", { path });
  } else {
    await mock.openFile(path);
  }
}

export async function shareFile(path: string, title?: string): Promise<void> {
  if (IS_TAURI) {
    await invoke("share_file", { path, title: title ?? null });
  } else {
    throw new Error("当前平台不支持系统分享。");
  }
}

export async function exportToDownloads(path: string): Promise<string> {
  if (IS_TAURI) {
    return invoke<string>("export_to_downloads", { path });
  }
  throw new Error("当前平台不支持导出到系统下载目录。");
}

export async function setKeepScreenOn(enabled: boolean): Promise<void> {
  if (IS_TAURI) {
    await invoke("set_keep_screen_on", { enabled });
  }
}

export async function setImmersive(enabled: boolean): Promise<void> {
  if (IS_TAURI) {
    await invoke("set_immersive", { enabled });
  }
}

export async function readImageFile(path: string): Promise<string> {
  return IS_TAURI ? invoke<string>("read_image_file", { path }) : mock.readImageFile(path);
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  return IS_TAURI
    ? invoke<AppSettings>("update_settings", { settings })
    : mock.saveSettings(settings);
}

export async function createTask(payload: CreateTaskPayload): Promise<DownloadTask> {
  return IS_TAURI ? invoke<DownloadTask>("create_task", { payload }) : mock.createTask(payload);
}

export async function cancelTask(taskId: string): Promise<DownloadTask> {
  return IS_TAURI ? invoke<DownloadTask>("cancel_task", { taskId }) : mock.cancelTask(taskId);
}

export async function retryTask(taskId: string): Promise<DownloadTask> {
  return IS_TAURI ? invoke<DownloadTask>("retry_task", { taskId }) : mock.retryTask(taskId);
}

export async function removeTask(taskId: string): Promise<DownloadTask[]> {
  return IS_TAURI ? invoke<DownloadTask[]>("remove_task", { taskId }) : mock.removeTask(taskId);
}

export async function listTasks(): Promise<DownloadTask[]> {
  return IS_TAURI ? invoke<DownloadTask[]>("list_tasks") : mock.listTasks();
}

export async function openFolder(path: string): Promise<void> {
  if (IS_TAURI) {
    await invoke("open_folder", { path });
  } else {
    await mock.openFolder(path);
  }
}

export async function restartEngine(): Promise<EngineStatus> {
  return IS_TAURI ? invoke<EngineStatus>("restart_engine") : mock.restartEngine();
}

export async function getLogs(): Promise<string[]> {
  return IS_TAURI ? invoke<string[]>("get_logs") : mock.getLogs();
}

export async function clearLogs(): Promise<void> {
  if (IS_TAURI) {
    await invoke("clear_logs");
  } else {
    mock.clearLogs();
  }
}

export async function pickFolder(defaultPath?: string): Promise<string | null> {
  if (!IS_TAURI) {
    await delay(120);
    return mock.defaultDownloadDir;
  }
  if (isAndroid) {
    throw new Error("安卓端保存在应用专属目录，不支持选择其他文件夹。");
  }
  const selected = await open({
    directory: true,
    multiple: false,
    title: "选择保存目录",
    defaultPath,
  });
  return typeof selected === "string" ? selected : null;
}

export async function subscribeTasks(handler: (task: DownloadTask) => void): Promise<UnlistenFn> {
  if (IS_TAURI) {
    return listen<DownloadTask>("task://updated", (event) => handler(event.payload));
  }
  return mock.subscribeTasks(handler);
}

export async function subscribeLogs(handler: (line: string) => void): Promise<UnlistenFn> {
  if (IS_TAURI) {
    return listen<string>("engine://log", (event) => handler(event.payload));
  }
  return mock.subscribeLogs(handler);
}

export async function subscribeEngine(handler: (status: EngineStatus) => void): Promise<UnlistenFn> {
  if (IS_TAURI) {
    return listen<EngineStatus>("engine://status", (event) => handler(event.payload));
  }
  return mock.subscribeEngine(handler);
}

export async function updateGetState(): Promise<UpdateState> {
  return IS_TAURI ? invoke<UpdateState>("update_get_state") : mock.updateGetState();
}

export async function updateCheck(force = false): Promise<UpdateInfo> {
  return IS_TAURI ? invoke<UpdateInfo>("update_check", { force }) : mock.updateCheck(force);
}

export async function updateInstall(): Promise<void> {
  if (IS_TAURI) {
    await invoke("update_install");
    return;
  }
  await mock.updateInstall();
}

export async function updateCancel(): Promise<void> {
  if (IS_TAURI) {
    await invoke("update_cancel");
    return;
  }
  mock.updateCancel();
}

export async function updateSetPrefs(prefs: {
  autoCheck: boolean;
  skippedVersion: string | null;
}): Promise<UpdatePrefs> {
  return IS_TAURI
    ? invoke<UpdatePrefs>("update_set_prefs", {
        autoCheck: prefs.autoCheck,
        skippedVersion: prefs.skippedVersion,
      })
    : mock.updateSetPrefs(prefs);
}

export async function subscribeUpdateProgress(
  handler: (progress: UpdateProgress) => void,
): Promise<UnlistenFn> {
  if (IS_TAURI) {
    return listen<UpdateProgress>("update://progress", (event) => handler(event.payload));
  }
  return mock.subscribeUpdateProgress(handler);
}

export async function openExternalUrl(url: string): Promise<void> {
  if (IS_TAURI) {
    await openUrl(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

/* -------------------------------------------------------------------------- */
/* Browser mock — used only when the UI runs in a normal browser (vite dev).   */
/* The real desktop app always talks to the Rust backend and Python sidecar.   */
/* -------------------------------------------------------------------------- */

const MOCK_SETTINGS_KEY = "jmcomic-desk.mock.settings";
const MOCK_UPDATE_KEY = "jmcomic-desk.mock.update";
const MOCK_CURRENT_VERSION = "0.1.1";
const MOCK_NEXT_VERSION = "0.2.0";
const MOCK_RELEASE_URL = "https://github.com/freewwh/jmd/releases/latest";
const MOCK_UPDATE_NOTES = [
  "新增应用内检查与更新：桌面端与安卓端均可一键下载并安装新版本",
  "优化更新提示：启动后静默检查，发现新版本时在设置页与侧栏显示红点",
  "修复阅读器缩放、章节切换与移动端布局的若干问题",
].join("\n");
const CHAPTER_TITLES = ["潮汐车站", "玻璃海", "第七码头", "慢速流星", "无声邮局", "归航"];
const CHAPTER_PAGES = [8, 7, 8, 7, 8, 8];
const MOCK_DESCRIPTION =
  "在群星之间送信的邮差，沿着旧航线拜访六座漂浮城市。每一封信都指向一段被遗忘的往事，也把他带向更远的归途。";

const defaultMockSettings: AppSettings = {
  defaultDownloadDir: "C:\\Users\\Demo\\Downloads\\JMComic Desk",
  imageFormat: "original",
  exportPdf: false,
  pdfLayout: "standard",
  exportEpub: false,
  exportZip: false,
  keepOriginals: true,
  namingPreset: "title",
  clientImpl: "api",
  proxyMode: "system",
  proxyUrl: "",
  imageConcurrency: 8,
  photoConcurrency: 2,
  theme: "light",
  acceptedNotice: false,
};

function clone<T>(value: T): T {
  return structuredClone(value);
}

function now(): number {
  return Date.now();
}

function makeError(code: string, message: string, detail?: string): ApiError {
  return { code, message, detail };
}

function parseMockInput(raw: string): string {
  const text = raw.trim();
  if (!text) {
    throw makeError("INVALID_INPUT", "请输入有效的 JM 编号或漫画作品链接，例如 350234 或 https://…/album/350234/");
  }
  if (/\/photo\/\d+/i.test(text)) {
    throw makeError("UNSUPPORTED_LINK", "这是单章节链接。请粘贴漫画作品链接（包含 /album/）或直接输入作品编号。");
  }
  const albumMatch = text.match(/\/album\/(\d+)/i);
  if (albumMatch) return albumMatch[1];
  const plainMatch = text.match(/^(?:jm)?[\s\-_#]*(\d+)$/i);
  if (plainMatch) return plainMatch[1];
  const looseMatch = text.match(/(\d{2,})/);
  if (looseMatch) return looseMatch[1];
  throw makeError("INVALID_INPUT", "请输入有效的 JM 编号或漫画作品链接，例如 350234 或 https://…/album/350234/");
}

function utf8ToBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return window.btoa(binary);
}

function makeMockCover(title: string, albumId: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="640" viewBox="0 0 480 640">
<rect width="480" height="640" fill="#EFE6D6"/>
<rect x="28" y="28" width="424" height="584" fill="none" stroke="#1E1B18" stroke-width="2"/>
<circle cx="330" cy="176" r="92" fill="#B4472C"/>
<path d="M28 420 C 140 356, 250 472, 452 388 L452 612 L28 612 Z" fill="#1E1B18"/>
<path d="M28 468 C 150 410, 272 512, 452 440" fill="none" stroke="#EFE6D6" stroke-width="3"/>
<path d="M28 498 C 160 446, 280 538, 452 474" fill="none" stroke="#EFE6D6" stroke-width="2"/>
<text x="58" y="112" font-family="Georgia, 'Songti SC', serif" font-size="18" letter-spacing="4" fill="#1E1B18">JM · DEMO EDITION</text>
<text x="58" y="318" font-family="Georgia, 'Songti SC', 'SimSun', serif" font-size="58" font-weight="600" fill="#1E1B18">${title}</text>
<text x="60" y="360" font-family="'Segoe UI', sans-serif" font-size="20" fill="#6A6157">星海之间，见字如面</text>
<text x="58" y="584" font-family="'Segoe UI', sans-serif" font-size="18" letter-spacing="2" fill="#EFE6D6">JM${albumId} / SIX CHAPTERS</text>
</svg>`;
  return `data:image/svg+xml;base64,${utf8ToBase64(svg)}`;
}

const MOCK_READER_PALETTE = [
  ["#1f2a36", "#2f4358", "#e8d9b5"],
  ["#3a2420", "#5b352b", "#f1dfc4"],
  ["#20302a", "#31493f", "#e6dcc2"],
  ["#2c2540", "#443863", "#efe1c8"],
];

function makeMockPage(chapterTitle: string, pageIndex: number, pageTotal: number, chapterIndex = 0): string {
  const [top, bottom, ink] = MOCK_READER_PALETTE[chapterIndex % MOCK_READER_PALETTE.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1080" viewBox="0 0 720 1080">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>
<rect width="720" height="1080" fill="url(#g)"/>
<circle cx="${pageIndex % 2 === 0 ? 540 : 180}" cy="${160 + (pageIndex % 3) * 60}" r="96" fill="${ink}" opacity="0.16"/>
<rect x="48" y="48" width="624" height="984" fill="none" stroke="${ink}" stroke-opacity="0.4" stroke-width="2"/>
<text x="72" y="116" font-family="Georgia, 'Songti SC', serif" font-size="24" letter-spacing="4" fill="${ink}" opacity="0.85">${chapterTitle}</text>
<text x="72" y="560" font-family="Georgia, 'Songti SC', serif" font-size="150" font-weight="600" fill="${ink}" opacity="0.92">${String(pageIndex + 1).padStart(2, "0")}</text>
<text x="72" y="630" font-family="'Segoe UI', sans-serif" font-size="24" fill="${ink}" opacity="0.7">第 ${pageIndex + 1} 页 / 共 ${pageTotal} 页</text>
<path d="M72 760 C 220 690, 420 820, 648 720" fill="none" stroke="${ink}" stroke-opacity="0.5" stroke-width="3"/>
<path d="M72 800 C 240 738, 440 860, 648 764" fill="none" stroke="${ink}" stroke-opacity="0.35" stroke-width="2"/>
<text x="72" y="986" font-family="'Segoe UI', sans-serif" font-size="20" letter-spacing="3" fill="${ink}" opacity="0.6">JMCOMIC DESK · DEMO READER</text>
</svg>`;
  return `data:image/svg+xml;base64,${utf8ToBase64(svg)}`;
}

const MOCK_SEARCH_CATALOG: Array<{
  id: string;
  title: string;
  author: string;
  tags: string[];
  category: string;
}> = [
  { id: "350234", title: "星海邮差", author: "林川", tags: ["科幻", "公路", "治愈"], category: "短篇" },
  { id: "350235", title: "星海邮差 · 番外集", author: "林川", tags: ["科幻", "日常"], category: "短篇" },
  { id: "422866", title: "夏日頌歌", author: "白川遥", tags: ["青春", "音乐"], category: "连载" },
  { id: "310311", title: "潮汐车站", author: "森下明", tags: ["奇幻", "悬疑"], category: "连载" },
  { id: "360188", title: "玻璃海来信", author: "叶澄", tags: ["治愈", "奇幻"], category: "短篇" },
  { id: "371920", title: "无声邮局", author: "林川", tags: ["悬疑", "都市"], category: "连载" },
];

function emptyProgress(overrides: Partial<TaskProgress> = {}): TaskProgress {
  return {
    imagesDone: 0,
    imagesTotal: 0,
    photosDone: 0,
    photosTotal: 0,
    percent: 0,
    imagesPerSec: 0,
    etaSec: null,
    currentChapter: null,
    currentImage: null,
    skippedImages: 0,
    message: null,
    ...overrides,
  };
}

function sanitizeSettings(settings: AppSettings): AppSettings {
  return {
    ...settings,
    pdfLayout: settings.pdfLayout === "seamless" ? "seamless" : "standard",
    imageConcurrency: clamp(settings.imageConcurrency, 1, 20),
    photoConcurrency: clamp(settings.photoConcurrency, 1, 8),
    proxyUrl: settings.proxyUrl.trim(),
    defaultDownloadDir: settings.defaultDownloadDir.trim(),
  };
}

function sanitizeOptions(options: TaskOptions): TaskOptions {
  return {
    ...options,
    pdfLayout: options.pdfLayout === "seamless" ? "seamless" : "standard",
    imageConcurrency: clamp(options.imageConcurrency, 1, 20),
    photoConcurrency: clamp(options.photoConcurrency, 1, 8),
    proxyUrl: options.proxyUrl.trim(),
    downloadDir: options.downloadDir.trim(),
  };
}

class BrowserMock {
  defaultDownloadDir = defaultMockSettings.defaultDownloadDir;
  private settings: AppSettings;
  private tasks: DownloadTask[] = [];
  private logs: string[] = [
    "[engine] mock backend ready",
    "[engine] JMComic Engine (mock) 0.1.0-mock",
  ];
  private engine: EngineStatus = {
    ready: true,
    health: {
      name: "JMComic Engine (mock)",
      version: "0.1.0-mock",
      protocol: 1,
      jmcomicVersion: "mock",
      pythonVersion: "mock",
      capabilities: ["preview", "search", "download", "cancel", "pdf", "epub", "zip", "library"],
      mock: true,
    },
    error: null,
  };
  private taskListeners = new Set<(task: DownloadTask) => void>();
  private logListeners = new Set<(line: string) => void>();
  private engineListeners = new Set<(status: EngineStatus) => void>();
  private updateListeners = new Set<(progress: UpdateProgress) => void>();
  private updatePrefs: UpdatePrefs = {
    autoCheck: true,
    skippedVersion: null,
    lastCheckAt: null,
    lastSeenVersion: MOCK_CURRENT_VERSION,
  };
  private updateCurrentVersion = MOCK_CURRENT_VERSION;
  private updateInstalling = false;
  private updateCancelRequested = false;
  private runtimes = new Map<string, { cancelled: boolean }>();
  private taskCounter = 0;
  private library: LibraryAlbum[] = [];

  constructor() {
    this.settings = this.loadSettings();
    this.updatePrefs = this.loadUpdatePrefs();
    this.library = [this.makeDemoAlbum()];
  }

  private makeDemoAlbum(): LibraryAlbum {
    const dir = `${this.defaultDownloadDir}\\[JM350234] 星海邮差`;
    const chapters: LibraryChapter[] = CHAPTER_TITLES.slice(0, 4).map((title, index) => {
      const pageCount = CHAPTER_PAGES[index] ?? 6;
      const images = Array.from({ length: pageCount }, (_, page) =>
        makeMockPage(`第${index + 1}话 ${title}`, page, pageCount, index),
      );
      return {
        index: index + 1,
        title: `第${index + 1}话 ${title}`,
        dir: `${dir}\\${index + 1}-${title}`,
        images,
        pageCount,
      };
    });
    const totalPages = chapters.reduce((sum, chapter) => sum + chapter.pageCount, 0);
    return {
      albumId: "350234",
      title: "星海邮差",
      dirs: [dir],
      chapters,
      exportFiles: [
        { path: `${this.defaultDownloadDir}\\[JM350234]星海邮差.pdf`, kind: "pdf", sizeBytes: 8_400_000 },
        { path: `${this.defaultDownloadDir}\\[JM350234]星海邮差.zip`, kind: "zip", sizeBytes: 6_900_000 },
      ],
      totalPages,
      sizeBytes: 26_800_000,
      coverPath: chapters[0]?.images[0] ?? null,
      updatedAt: Date.now() - 3_600_000,
    };
  }

  private makeMockChapters(albumId: string, titles: string[]): LibraryChapter[] {
    return titles.map((title, index) => {
      const pageCount = CHAPTER_PAGES[index % CHAPTER_PAGES.length] ?? 6;
      const images = Array.from({ length: pageCount }, (_, page) =>
        makeMockPage(title, page, pageCount, index),
      );
      return {
        index: index + 1,
        title,
        dir: `${this.defaultDownloadDir}\\[JM${albumId}] 星海邮差\\${index + 1}-${title}`,
        images,
        pageCount,
      };
    });
  }

  private loadSettings(): AppSettings {
    try {
      const raw = window.localStorage.getItem(MOCK_SETTINGS_KEY);
      if (raw) {
        return { ...defaultMockSettings, ...(JSON.parse(raw) as Partial<AppSettings>) };
      }
    } catch {
      // Ignore storage errors in private browsing modes.
    }
    return { ...defaultMockSettings };
  }

  private pushLog(line: string): void {
    const stamped = `${new Date().toLocaleTimeString("zh-CN", { hour12: false })}  ${line}`;
    this.logs = [...this.logs.slice(-499), stamped];
    this.logListeners.forEach((listener) => listener(stamped));
  }

  private loadUpdatePrefs(): UpdatePrefs {
    try {
      const raw = window.localStorage.getItem(MOCK_UPDATE_KEY);
      if (raw) {
        return { ...this.updatePrefs, ...(JSON.parse(raw) as Partial<UpdatePrefs>) };
      }
    } catch {
      // Ignore storage errors in private browsing modes.
    }
    return { ...this.updatePrefs };
  }

  private saveUpdatePrefs(): void {
    try {
      window.localStorage.setItem(MOCK_UPDATE_KEY, JSON.stringify(this.updatePrefs));
    } catch {
      // Ignore storage errors.
    }
  }

  private emitUpdate(progress: UpdateProgress): void {
    const payload = clone(progress);
    this.updateListeners.forEach((listener) => listener(payload));
  }

  private emitTask(task: DownloadTask): void {
    const payload = clone(task);
    this.taskListeners.forEach((listener) => listener(payload));
  }

  private emitEngine(): void {
    const payload = clone(this.engine);
    this.engineListeners.forEach((listener) => listener(payload));
  }

  subscribeTasks(handler: (task: DownloadTask) => void): UnlistenFn {
    this.taskListeners.add(handler);
    return () => this.taskListeners.delete(handler);
  }

  subscribeLogs(handler: (line: string) => void): UnlistenFn {
    this.logListeners.add(handler);
    return () => this.logListeners.delete(handler);
  }

  subscribeEngine(handler: (status: EngineStatus) => void): UnlistenFn {
    this.engineListeners.add(handler);
    return () => this.engineListeners.delete(handler);
  }

  subscribeUpdateProgress(handler: (progress: UpdateProgress) => void): UnlistenFn {
    this.updateListeners.add(handler);
    return () => this.updateListeners.delete(handler);
  }

  async updateGetState(): Promise<UpdateState> {
    const cached = this.updatePrefs.cached?.info ?? null;
    return clone({
      currentVersion: this.updateCurrentVersion,
      prefs: this.updatePrefs,
      cached,
      justUpdatedFrom: null,
      platform: "desktop" as const,
      installKind: "installer" as const,
      releaseUrl: MOCK_RELEASE_URL,
    });
  }

  async updateCheck(force = false): Promise<UpdateInfo> {
    await delay(force ? 680 : 320);
    const hasNewer = this.updateCurrentVersion === MOCK_CURRENT_VERSION;
    const version = hasNewer ? MOCK_NEXT_VERSION : this.updateCurrentVersion;
    const info: UpdateInfo = {
      currentVersion: this.updateCurrentVersion,
      version,
      available: hasNewer,
      skipped: this.updatePrefs.skippedVersion === version,
      notes: hasNewer ? MOCK_UPDATE_NOTES : null,
      pubDate: hasNewer ? "2026-12-22T08:00:00Z" : null,
      size: hasNewer ? 45_000_000 : null,
      platform: "desktop",
      installKind: "installer",
      downloadUrl: hasNewer ? MOCK_RELEASE_URL : null,
      releaseUrl: MOCK_RELEASE_URL,
      checkedAt: Date.now(),
      fromCache: false,
    };
    this.updatePrefs = {
      ...this.updatePrefs,
      lastCheckAt: info.checkedAt,
      cached: { checkedAt: info.checkedAt, info },
    };
    this.saveUpdatePrefs();
    this.pushLog(`[mock] update check: ${hasNewer ? `v${version} available` : "up to date"}`);
    return clone(info);
  }

  async updateInstall(): Promise<void> {
    if (this.updateInstalling) {
      throw makeError("UPDATE_BUSY", "正在更新中，请稍候。");
    }
    if (this.updateCurrentVersion !== MOCK_CURRENT_VERSION) {
      throw makeError("UPDATE_NOT_AVAILABLE", "当前已是最新版本。");
    }
    this.updateInstalling = true;
    this.updateCancelRequested = false;
    const version = MOCK_NEXT_VERSION;
    const total = 45_000_000;
    try {
      this.emitUpdate({ stage: "downloading", version, downloaded: 0, total, percent: 0 });
      const steps = 30;
      for (let step = 1; step <= steps; step += 1) {
        await delay(80);
        if (this.updateCancelRequested) {
          this.emitUpdate({
            stage: "cancelled",
            version,
            downloaded: Math.round((total * (step - 1)) / steps),
            total,
            percent: null,
          });
          throw makeError("UPDATE_CANCELLED", "已取消下载更新。");
        }
        const downloaded = Math.round((total * step) / steps);
        this.emitUpdate({
          stage: "downloading",
          version,
          downloaded,
          total,
          percent: (downloaded / total) * 100,
        });
      }
      this.emitUpdate({ stage: "verifying", version, downloaded: total, total, percent: 100 });
      await delay(650);
      this.emitUpdate({ stage: "installing", version, downloaded: total, total, percent: 100 });
      await delay(750);
      const checkedAt = Date.now();
      this.updateCurrentVersion = version;
      this.updatePrefs = {
        ...this.updatePrefs,
        skippedVersion: null,
        lastCheckAt: checkedAt,
        lastSeenVersion: version,
        cached: {
          checkedAt,
          info: {
            currentVersion: version,
            version,
            available: false,
            skipped: false,
            notes: null,
            pubDate: null,
            size: null,
            platform: "desktop",
            installKind: "installer",
            downloadUrl: null,
            releaseUrl: MOCK_RELEASE_URL,
            checkedAt,
            fromCache: false,
          },
        },
      };
      this.saveUpdatePrefs();
      this.pushLog(`[mock] update ${version} installed`);
    } finally {
      this.updateInstalling = false;
    }
  }

  updateCancel(): void {
    if (this.updateInstalling) this.updateCancelRequested = true;
  }

  async updateSetPrefs(prefs: {
    autoCheck: boolean;
    skippedVersion: string | null;
  }): Promise<UpdatePrefs> {
    await delay(40);
    const skipped = prefs.skippedVersion?.trim() ? prefs.skippedVersion.trim() : null;
    this.updatePrefs = {
      ...this.updatePrefs,
      autoCheck: prefs.autoCheck,
      skippedVersion: skipped,
    };
    if (this.updatePrefs.cached) {
      this.updatePrefs.cached = {
        ...this.updatePrefs.cached,
        info: {
          ...this.updatePrefs.cached.info,
          skipped: skipped === this.updatePrefs.cached.info.version,
        },
      };
    }
    this.saveUpdatePrefs();
    return clone(this.updatePrefs);
  }

  async bootstrap(): Promise<BootstrapPayload> {
    await delay(180);
    return {
      engine: clone(this.engine),
      settings: clone(this.settings),
      tasks: clone(this.tasks),
      logs: [...this.logs],
    };
  }

  async previewAlbum(input: string): Promise<AlbumPreview> {
    const albumId = parseMockInput(input);
    if (albumId === "0") {
      throw makeError("ALBUM_NOT_FOUND", "未找到该漫画或章节，请检查编号是否正确。");
    }
    await delay(620);
    this.pushLog(`[mock] preview album ${albumId}`);
    const chapters = CHAPTER_TITLES.map((title, index) => ({
      id: `${albumId}${String(index + 1).padStart(2, "0")}`,
      index: index + 1,
      title,
    }));
    return {
      id: albumId,
      title: "星海邮差",
      authors: ["林川"],
      tags: ["科幻", "公路", "治愈", "短篇"],
      description: MOCK_DESCRIPTION,
      pageCount: CHAPTER_PAGES.reduce((sum, value) => sum + value, 0),
      chapterCount: chapters.length,
      chapters,
      coverDataUrl: makeMockCover("星海邮差", albumId),
      views: "12.4K",
      likes: "986",
      pubDate: "2026-11-02",
      updateDate: "2026-12-14",
    };
  }

  async searchAlbums(query: string, page = 1, mainTag: SearchMainTag = "site"): Promise<AlbumSearchResult> {
    const needle = query.trim().toLowerCase();
    if (!needle) {
      throw makeError("INVALID_INPUT", "请输入要搜索的标题关键词。");
    }
    await delay(460);
    this.pushLog(`[mock] search "${needle}" (page ${page})`);
    const tagCode = SEARCH_TAG_CODES[mainTag] ?? 0;
    const matches = MOCK_SEARCH_CATALOG.filter((item) => {
      const inTitle = item.title.toLowerCase().includes(needle);
      const inAuthor = item.author.toLowerCase().includes(needle);
      const inTags = item.tags.some((tag) => tag.toLowerCase().includes(needle));
      if (tagCode === 1) return inTitle;
      if (tagCode === 2) return inAuthor;
      if (tagCode === 3) return inTags;
      return inTitle || inAuthor || inTags;
    }).map((item) => ({
      id: item.id,
      title: item.title,
      author: item.author,
      tags: [...item.tags],
      category: item.category,
      coverDataUrl: makeMockCover(item.title, item.id),
    }));
    const pageSize = 4;
    const safePage = Math.max(1, page);
    const start = (safePage - 1) * pageSize;
    return {
      query,
      page: safePage,
      total: matches.length,
      pageSize,
      pageCount: Math.ceil(matches.length / pageSize),
      items: matches.slice(start, start + pageSize),
    };
  }

  async albumLocalStatus(downloadDir: string, albumId: string, _title: string): Promise<LocalAlbumStatus> {
    await delay(80);
    const base = downloadDir.trim().toLowerCase();
    const album = this.library.find(
      (item) =>
        item.albumId === albumId &&
        item.chapters.length > 0 &&
        item.dirs.some((dir) => dir.toLowerCase().startsWith(base)),
    );
    if (!album) {
      return { dirs: [], chapters: [], totalPages: 0 };
    }
    return {
      dirs: [...album.dirs],
      chapters: album.chapters.map((chapter) => ({
        index: chapter.index,
        title: chapter.title,
        pageCount: chapter.pageCount,
        dir: chapter.dir,
      })),
      totalPages: album.totalPages,
    };
  }

  async libraryScan(): Promise<LibraryAlbum[]> {
    await delay(160);
    return clone(this.library);
  }

  async libraryDelete(payload: {
    albumId: string;
    dirs: string[];
    exportFiles: string[];
    deleteOriginals: boolean;
    deleteExports: boolean;
  }): Promise<LibraryDeleteResult> {
    await delay(260);
    const album = this.library.find((item) => item.albumId === payload.albumId);
    const removed: string[] = [];
    if (!album) {
      throw makeError("NOT_FOUND", "未找到该作品。");
    }
    if (payload.deleteOriginals) {
      for (const dir of payload.dirs) {
        if (album.dirs.includes(dir)) removed.push(dir);
      }
      const exportSize = album.exportFiles.reduce((sum, file) => sum + file.sizeBytes, 0);
      const originalsSize = Math.max(0, album.sizeBytes - exportSize);
      album.dirs = album.dirs.filter((dir) => !removed.includes(dir));
      album.chapters = [];
      album.totalPages = 0;
      album.coverPath = null;
      album.sizeBytes = Math.max(0, album.sizeBytes - originalsSize);
    }
    if (payload.deleteExports) {
      const wanted = new Set(payload.exportFiles);
      let removedSize = 0;
      for (const file of album.exportFiles) {
        if (wanted.has(file.path)) {
          removed.push(file.path);
          removedSize += file.sizeBytes;
        }
      }
      album.exportFiles = album.exportFiles.filter((file) => !wanted.has(file.path));
      album.sizeBytes = Math.max(0, album.sizeBytes - removedSize);
    }
    const removedKeys = new Set(removed.map((item) => item.toLowerCase()));
    this.library = this.library.filter(
      (item) => item.albumId !== payload.albumId || item.chapters.length > 0 || item.exportFiles.length > 0,
    );
    this.tasks = this.tasks
      .filter((task) => !(task.outputDir && removedKeys.has(task.outputDir.toLowerCase())))
      .map((task) =>
        task.albumId === payload.albumId
          ? { ...task, exportFiles: task.exportFiles.filter((file) => !removedKeys.has(file.toLowerCase())) }
          : task,
      );
    return { removed, failed: [], tasks: clone(this.tasks) };
  }

  async libraryArchiveChapters(archivePath: string): Promise<ArchiveChaptersResult> {
    await delay(420);
    const source = this.library.find((item) => item.chapters.length > 0);
    const chapters = (source?.chapters ?? this.makeMockChapters("350234", ["潮汐车站", "玻璃海"])).map(
      (chapter) => ({
        title: chapter.title,
        pages: chapter.images.map((path, index) => ({
          path,
          name: `${String(index + 1).padStart(5, "0")}.jpg`,
        })),
      }),
    );
    return {
      archivePath,
      kind: archivePath.toLowerCase().endsWith(".epub") ? "epub" : "zip",
      cacheDir: "mock-cache",
      chapters,
    };
  }

  async openFile(path: string): Promise<void> {
    await delay(80);
    this.pushLog(`[mock] open file ${path}`);
  }

  async readImageFile(path: string): Promise<string> {
    return path;
  }

  async saveSettings(settings: AppSettings): Promise<AppSettings> {
    if (!settings.defaultDownloadDir.trim()) {
      throw makeError("INVALID_SETTINGS", "请选择默认保存目录。");
    }
    if (settings.proxyMode === "custom" && !settings.proxyUrl.trim()) {
      throw makeError("INVALID_SETTINGS", "已选择自定义代理，请填写代理地址（例如 127.0.0.1:7890）。");
    }
    this.settings = sanitizeSettings(settings);
    try {
      window.localStorage.setItem(MOCK_SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // Ignore storage errors.
    }
    return clone(this.settings);
  }

  async createTask(payload: CreateTaskPayload): Promise<DownloadTask> {
    if (!payload.selectedChapters.length) {
      throw makeError("INVALID_TASK", "请至少选择一个章节。");
    }
    const options = sanitizeOptions(payload.options);
    if (!options.downloadDir) {
      throw makeError("INVALID_TASK", "请选择保存目录。");
    }
    this.taskCounter += 1;
    const createdAt = now();
    const task: DownloadTask = {
      id: `mock-${createdAt}-${this.taskCounter}`,
      albumId: payload.albumId,
      title: payload.title,
      selectedChapters: [...payload.selectedChapters],
      totalChapters: payload.totalChapters,
      totalImages: payload.totalImages,
      options,
      status: "queued",
      progress: emptyProgress({ message: "等待下载" }),
      outputDir: null,
      exportFiles: [],
      error: null,
      createdAt,
      updatedAt: createdAt,
      startedAt: null,
      finishedAt: null,
    };
    this.tasks.push(task);
    this.emitTask(task);
    const runtime = { cancelled: false };
    this.runtimes.set(task.id, runtime);
    void this.runTask(task.id, runtime);
    return clone(this.findTask(task.id) ?? task);
  }

  async cancelTask(taskId: string): Promise<DownloadTask> {
    const task = this.findTask(taskId);
    if (!task) throw makeError("TASK_NOT_FOUND", "未找到该下载任务。");
    if (task.status === "queued") {
      task.status = "cancelled";
      task.progress.message = "已取消下载。";
      task.finishedAt = now();
      task.updatedAt = now();
      const runtime = this.runtimes.get(taskId);
      if (runtime) runtime.cancelled = true;
      this.emitTask(task);
      return clone(task);
    }
    if (["resolving", "downloading", "exporting"].includes(task.status)) {
      task.status = "cancelling";
      task.progress.message = "正在取消下载…";
      task.updatedAt = now();
      this.emitTask(task);
      const runtime = this.runtimes.get(taskId);
      if (runtime) runtime.cancelled = true;
      return clone(task);
    }
    throw makeError("TASK_NOT_ACTIVE", "该任务当前不在下载中。");
  }

  async retryTask(taskId: string): Promise<DownloadTask> {
    const task = this.findTask(taskId);
    if (!task) throw makeError("TASK_NOT_FOUND", "未找到该下载任务。");
    if (!["failed", "cancelled", "interrupted", "completed_with_errors"].includes(task.status)) {
      throw makeError("TASK_NOT_RETRYABLE", "该任务当前无法重试。");
    }
    task.status = "queued";
    task.error = null;
    task.outputDir = null;
    task.exportFiles = [];
    task.progress = emptyProgress({ message: "等待重试" });
    task.startedAt = null;
    task.finishedAt = null;
    task.updatedAt = now();
    this.emitTask(task);
    const runtime = { cancelled: false };
    this.runtimes.set(task.id, runtime);
    void this.runTask(task.id, runtime);
    return clone(task);
  }

  async removeTask(taskId: string): Promise<DownloadTask[]> {
    const task = this.findTask(taskId);
    if (!task) throw makeError("TASK_NOT_FOUND", "未找到该下载任务。");
    if (["resolving", "downloading", "exporting", "cancelling"].includes(task.status)) {
      throw makeError("TASK_ACTIVE", "任务正在下载中，请先取消后再移除。");
    }
    this.tasks = this.tasks.filter((item) => item.id !== taskId);
    return clone(this.tasks);
  }

  async listTasks(): Promise<DownloadTask[]> {
    return clone(this.tasks);
  }

  async openFolder(path: string): Promise<void> {
    await delay(100);
    this.pushLog(`[mock] open folder ${path}`);
  }

  async restartEngine(): Promise<EngineStatus> {
    this.engine = { ready: false, health: null, error: null };
    this.emitEngine();
    await delay(420);
    this.engine = {
      ready: true,
      health: {
        name: "JMComic Engine (mock)",
        version: "0.1.0-mock",
        protocol: 1,
        jmcomicVersion: "mock",
        pythonVersion: "mock",
        capabilities: ["preview", "search", "download", "cancel", "pdf", "epub", "zip", "library"],
        mock: true,
      },
      error: null,
    };
    this.emitEngine();
    this.pushLog("[mock] engine restarted");
    return clone(this.engine);
  }

  async getLogs(): Promise<string[]> {
    return [...this.logs];
  }

  clearLogs(): void {
    this.logs = [];
  }

  private findTask(taskId: string): DownloadTask | undefined {
    return this.tasks.find((task) => task.id === taskId);
  }

  private async runTask(taskId: string, runtime: { cancelled: boolean }): Promise<void> {
    const task = this.findTask(taskId);
    if (!task) return;

    const finishCancelled = () => {
      task.status = "cancelled";
      task.progress.message = "已取消下载，已完成的图片会保留在本地。";
      task.finishedAt = now();
      task.updatedAt = now();
      this.emitTask(task);
      this.pushLog(`[mock] task ${task.albumId} cancelled`);
      this.runtimes.delete(taskId);
    };

    await delay(60);
    if (runtime.cancelled) {
      finishCancelled();
      return;
    }

    task.status = "resolving";
    task.startedAt = now();
    task.updatedAt = now();
    task.progress = emptyProgress({ message: "正在读取漫画信息…", photosTotal: task.selectedChapters.length });
    this.emitTask(task);
    this.pushLog(`[mock] start task ${task.albumId} (${task.selectedChapters.length} chapters)`);

    const chapters = task.selectedChapters
      .map((chapterId) => {
        const chapterIndex = Number(chapterId.slice(-2));
        const index = Number.isFinite(chapterIndex) && chapterIndex > 0 ? chapterIndex - 1 : 0;
        return {
          id: chapterId,
          index: index + 1,
          title: CHAPTER_TITLES[index] ?? "章节",
          pages: CHAPTER_PAGES[index] ?? 8,
        };
      })
      .filter(Boolean);
    const photosTotal = chapters.length;
    const totalImages = chapters.reduce((sum, chapter) => sum + chapter.pages, 0);

    let resolved = 0;
    let runningTotal = 0;
    for (const chapter of chapters) {
      await delay(110);
      if (runtime.cancelled) {
        finishCancelled();
        return;
      }
      resolved += 1;
      runningTotal += chapter.pages;
      task.progress = emptyProgress({
        imagesTotal: runningTotal,
        photosTotal,
        percent: Math.min(4, (resolved / photosTotal) * 4),
        message: `正在解析章节 ${resolved}/${photosTotal}`,
      });
      task.updatedAt = now();
      this.emitTask(task);
    }

    const started = performance.now();
    let done = 0;
    let photosDone = 0;
    task.status = "downloading";
    task.progress = emptyProgress({
      imagesTotal: totalImages,
      photosTotal,
      percent: 4,
      message: "开始下载图片",
    });
    task.updatedAt = now();
    this.emitTask(task);

    for (const chapter of chapters) {
      for (let page = 1; page <= chapter.pages; page += 1) {
        await delay(64);
        if (runtime.cancelled) {
          finishCancelled();
          return;
        }
        done += 1;
        const elapsed = Math.max(0.001, (performance.now() - started) / 1000);
        const speed = done / elapsed;
        task.progress = {
          imagesDone: done,
          imagesTotal: totalImages,
          photosDone,
          photosTotal,
          percent: 4 + (95 * done) / totalImages,
          imagesPerSec: Number(speed.toFixed(2)),
          etaSec: done < totalImages && speed > 0.001 ? Math.round((totalImages - done) / speed) : 0,
          currentChapter: `第${chapter.index}话 ${chapter.title}`,
          currentImage: `${String(page).padStart(3, "0")}.jpg`,
          skippedImages: 0,
          message: null,
        };
        task.updatedAt = now();
        this.emitTask(task);
      }
      photosDone += 1;
    }

    const exportFiles: string[] = [];
    if (task.options.exportPdf || task.options.exportEpub || task.options.exportZip) {
      task.status = "exporting";
      task.progress = {
        ...task.progress,
        percent: 99.5,
        imagesPerSec: 0,
        etaSec: 0,
        currentChapter: null,
        currentImage: null,
        skippedImages: 0,
        message: "正在导出 PDF / ZIP…",
      };
      task.updatedAt = now();
      this.emitTask(task);
      await delay(700);
      if (runtime.cancelled) {
        finishCancelled();
        return;
      }
    }

    const baseName = `[JM${task.albumId}]${task.title}`;
    if (task.options.exportPdf) {
      exportFiles.push(`${task.options.downloadDir}\\${baseName}.pdf`);
    }
    if (task.options.exportEpub) {
      exportFiles.push(`${task.options.downloadDir}\\${baseName}.epub`);
    }
    if (task.options.exportZip) {
      exportFiles.push(`${task.options.downloadDir}\\${baseName}.zip`);
    }

    task.status = "completed";
    task.outputDir = `${task.options.downloadDir}\\${baseName}`;
    task.exportFiles = exportFiles;
    task.progress = {
      ...task.progress,
      imagesDone: totalImages,
      imagesTotal: totalImages,
      photosDone: photosTotal,
      photosTotal,
      percent: 100,
      imagesPerSec: 0,
      etaSec: 0,
      currentChapter: null,
      currentImage: null,
      message: "下载完成（演示模式）",
    };
    task.finishedAt = now();
    task.updatedAt = now();
    this.emitTask(task);
    this.recordMockLibrary(task, chapters, exportFiles);
    this.pushLog(`[mock] task ${task.albumId} completed: ${totalImages} images`);
    this.runtimes.delete(taskId);
  }

  private recordMockLibrary(
    task: DownloadTask,
    chapters: Array<{ id: string; index: number; title: string; pages: number }>,
    exportFiles: string[],
  ): void {
    const outputDir = task.outputDir ?? `${task.options.downloadDir}\\${task.title}`;
    const newChapters: LibraryChapter[] = chapters.map((chapter) => {
      const images = Array.from({ length: chapter.pages }, (_, page) =>
        makeMockPage(`第${chapter.index}话 ${chapter.title}`, page, chapter.pages, chapter.index - 1),
      );
      return {
        index: chapter.index,
        title: `第${chapter.index}话 ${chapter.title}`,
        dir: `${outputDir}\\${chapter.index}-${chapter.title}`,
        images,
        pageCount: chapter.pages,
      };
    });
    const newExports = exportFiles.map((path) => ({
      path,
      kind: path.split(".").pop() ?? "",
      sizeBytes: 12_000_000,
    }));
    let album = this.library.find((item) => item.albumId === task.albumId);
    if (!album) {
      album = {
        albumId: task.albumId,
        title: task.title,
        dirs: [],
        chapters: [],
        exportFiles: [],
        totalPages: 0,
        sizeBytes: 0,
        coverPath: null,
        updatedAt: now(),
      };
      this.library.unshift(album);
    }
    if (!album.dirs.includes(outputDir)) album.dirs.push(outputDir);
    for (const chapter of newChapters) {
      album.chapters = album.chapters.filter((item) => item.index !== chapter.index);
      album.chapters.push(chapter);
    }
    album.chapters.sort((a, b) => a.index - b.index);
    for (const file of newExports) {
      album.exportFiles = album.exportFiles.filter((item) => item.path !== file.path);
      album.exportFiles.push(file);
    }
    album.totalPages = album.chapters.reduce((sum, chapter) => sum + chapter.pageCount, 0);
    album.sizeBytes = 12_000_000 * (album.chapters.length + album.exportFiles.length);
    album.coverPath = album.chapters[0]?.images[0] ?? album.coverPath;
    album.updatedAt = now();
  }
}

const mock = new BrowserMock();
