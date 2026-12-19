import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";

import type {
  AlbumPreview,
  ApiError,
  AppSettings,
  BootstrapPayload,
  CreateTaskPayload,
  DownloadTask,
  EngineStatus,
  TaskOptions,
  TaskProgress,
} from "./types";
import { clamp } from "./format";

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export async function bootstrap(): Promise<BootstrapPayload> {
  return IS_TAURI ? invoke<BootstrapPayload>("app_bootstrap") : mock.bootstrap();
}

export async function previewAlbum(input: string): Promise<AlbumPreview> {
  return IS_TAURI ? invoke<AlbumPreview>("preview_album", { input }) : mock.previewAlbum(input);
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

/* -------------------------------------------------------------------------- */
/* Browser mock — used only when the UI runs in a normal browser (vite dev).   */
/* The real desktop app always talks to the Rust backend and Python sidecar.   */
/* -------------------------------------------------------------------------- */

const MOCK_SETTINGS_KEY = "jmcomic-desk.mock.settings";
const CHAPTER_TITLES = ["潮汐车站", "玻璃海", "第七码头", "慢速流星", "无声邮局", "归航"];
const CHAPTER_PAGES = [8, 7, 8, 7, 8, 8];
const MOCK_DESCRIPTION =
  "在群星之间送信的邮差，沿着旧航线拜访六座漂浮城市。每一封信都指向一段被遗忘的往事，也把他带向更远的归途。";

const defaultMockSettings: AppSettings = {
  defaultDownloadDir: "C:\\Users\\Demo\\Downloads\\JMComic Desk",
  imageFormat: "original",
  exportPdf: false,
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
    message: null,
    ...overrides,
  };
}

function sanitizeSettings(settings: AppSettings): AppSettings {
  return {
    ...settings,
    imageConcurrency: clamp(settings.imageConcurrency, 1, 20),
    photoConcurrency: clamp(settings.photoConcurrency, 1, 8),
    proxyUrl: settings.proxyUrl.trim(),
    defaultDownloadDir: settings.defaultDownloadDir.trim(),
  };
}

function sanitizeOptions(options: TaskOptions): TaskOptions {
  return {
    ...options,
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
      capabilities: ["preview", "download", "cancel", "pdf", "zip"],
      mock: true,
    },
    error: null,
  };
  private taskListeners = new Set<(task: DownloadTask) => void>();
  private logListeners = new Set<(line: string) => void>();
  private engineListeners = new Set<(status: EngineStatus) => void>();
  private runtimes = new Map<string, { cancelled: boolean }>();
  private taskCounter = 0;

  constructor() {
    this.settings = this.loadSettings();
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
        capabilities: ["preview", "download", "cancel", "pdf", "zip"],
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
          message: null,
        };
        task.updatedAt = now();
        this.emitTask(task);
      }
      photosDone += 1;
    }

    const exportFiles: string[] = [];
    if (task.options.exportPdf || task.options.exportZip) {
      task.status = "exporting";
      task.progress = {
        ...task.progress,
        percent: 99.5,
        imagesPerSec: 0,
        etaSec: 0,
        currentChapter: null,
        currentImage: null,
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
    this.pushLog(`[mock] task ${task.albumId} completed: ${totalImages} images`);
    this.runtimes.delete(taskId);
  }
}

const mock = new BrowserMock();
