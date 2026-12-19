export type EngineHealth = {
  name: string;
  version: string;
  protocol: number;
  jmcomicVersion: string;
  pythonVersion: string;
  capabilities: string[];
  mock: boolean;
};

export type EngineStatus = {
  ready: boolean;
  health: EngineHealth | null;
  error: string | null;
};

export type ThemeMode = "system" | "light" | "dark";
export type ImageFormat = "original" | "jpg" | "png";
export type ClientImpl = "api" | "html";
export type ProxyMode = "system" | "none" | "custom";
export type NamingPreset = "title" | "id";

export type AppSettings = {
  defaultDownloadDir: string;
  imageFormat: ImageFormat;
  exportPdf: boolean;
  exportZip: boolean;
  keepOriginals: boolean;
  namingPreset: NamingPreset;
  clientImpl: ClientImpl;
  proxyMode: ProxyMode;
  proxyUrl: string;
  imageConcurrency: number;
  photoConcurrency: number;
  theme: ThemeMode;
  acceptedNotice: boolean;
};

export type TaskOptions = {
  downloadDir: string;
  imageFormat: ImageFormat;
  exportPdf: boolean;
  exportZip: boolean;
  keepOriginals: boolean;
  namingPreset: NamingPreset;
  clientImpl: ClientImpl;
  proxyMode: ProxyMode;
  proxyUrl: string;
  imageConcurrency: number;
  photoConcurrency: number;
};

export type TaskStatus =
  | "queued"
  | "resolving"
  | "downloading"
  | "exporting"
  | "cancelling"
  | "completed"
  | "completed_with_errors"
  | "failed"
  | "cancelled"
  | "interrupted";

export type TaskProgress = {
  imagesDone: number;
  imagesTotal: number;
  photosDone: number;
  photosTotal: number;
  percent: number;
  imagesPerSec: number;
  etaSec: number | null;
  currentChapter: string | null;
  currentImage: string | null;
  message: string | null;
};

export type ApiError = {
  code: string;
  message: string;
  detail?: string | null;
};

export type DownloadTask = {
  id: string;
  albumId: string;
  title: string;
  selectedChapters: string[];
  totalChapters: number;
  totalImages: number;
  options: TaskOptions;
  status: TaskStatus;
  progress: TaskProgress;
  outputDir: string | null;
  exportFiles: string[];
  error: ApiError | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
};

export type Chapter = {
  id: string;
  index: number;
  title: string;
};

export type AlbumPreview = {
  id: string;
  title: string;
  authors: string[];
  tags: string[];
  description: string;
  pageCount: number;
  chapterCount: number;
  chapters: Chapter[];
  coverDataUrl: string | null;
  views: string | null;
  likes: string | null;
  pubDate: string | null;
  updateDate: string | null;
};

export type BootstrapPayload = {
  engine: EngineStatus;
  settings: AppSettings;
  tasks: DownloadTask[];
  logs: string[];
};

export type CreateTaskPayload = {
  albumId: string;
  title: string;
  selectedChapters: string[];
  totalChapters: number;
  totalImages: number;
  options: TaskOptions;
};

export type PageKey = "desk" | "queue" | "settings" | "logs";

export type ToastKind = "success" | "error" | "info";

export type ToastItem = {
  id: number;
  kind: ToastKind;
  title: string;
  message?: string;
};
