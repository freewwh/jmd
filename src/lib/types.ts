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
export type PdfLayout = "standard" | "seamless";

export type AppSettings = {
  defaultDownloadDir: string;
  imageFormat: ImageFormat;
  exportPdf: boolean;
  pdfLayout: PdfLayout;
  exportEpub: boolean;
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
  pdfLayout: PdfLayout;
  exportEpub: boolean;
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
  skippedImages: number;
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

export type SearchMainTag = "site" | "work" | "author" | "tag";

export type AlbumSearchItem = {
  id: string;
  title: string;
  author: string | null;
  tags: string[];
  category: string | null;
  coverDataUrl: string | null;
};

export type AlbumSearchResult = {
  query: string;
  page: number;
  total: number;
  pageSize: number;
  pageCount: number;
  items: AlbumSearchItem[];
};

export type LibraryChapter = {
  index: number;
  title: string;
  dir: string;
  images: string[];
  pageCount: number;
};

export type LibraryExport = {
  path: string;
  kind: string;
  sizeBytes: number;
};

export type LibraryAlbum = {
  albumId: string;
  title: string;
  dirs: string[];
  chapters: LibraryChapter[];
  exportFiles: LibraryExport[];
  totalPages: number;
  sizeBytes: number;
  coverPath: string | null;
  updatedAt: number;
};

export type LocalChapterInfo = {
  index: number;
  title: string;
  pageCount: number;
  dir: string;
};

export type LocalAlbumStatus = {
  dirs: string[];
  chapters: LocalChapterInfo[];
  totalPages: number;
};

export type ArchiveChapter = {
  title: string;
  pages: { path: string; name: string }[];
};

export type ArchiveChaptersResult = {
  archivePath: string;
  kind: string;
  cacheDir: string;
  chapters: ArchiveChapter[];
};

export type DeleteFailure = {
  path: string;
  message: string;
};

export type LibraryDeleteResult = {
  removed: string[];
  failed: DeleteFailure[];
  tasks: DownloadTask[];
};

export type ReaderChapter = {
  title: string;
  pages: string[];
};

export type ReaderState = {
  albumId: string;
  title: string;
  chapters: ReaderChapter[];
  sourceLabel: string;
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

export type PageKey = "desk" | "library" | "queue" | "settings" | "logs";

export type ToastKind = "success" | "error" | "info";

export type ToastItem = {
  id: number;
  kind: ToastKind;
  title: string;
  message?: string;
};

export type UpdatePlatform = "desktop" | "android";

export type UpdateInstallKind = "installer" | "portable" | "apk";

export type UpdateInfo = {
  currentVersion: string;
  version: string;
  available: boolean;
  skipped: boolean;
  notes: string | null;
  pubDate: string | null;
  size: number | null;
  platform: UpdatePlatform;
  installKind: UpdateInstallKind;
  downloadUrl: string | null;
  releaseUrl: string;
  checkedAt: number;
  fromCache: boolean;
};

export type UpdatePrefs = {
  autoCheck: boolean;
  skippedVersion: string | null;
  lastCheckAt: number | null;
  lastSeenVersion: string | null;
  cached?: {
    checkedAt: number;
    info: UpdateInfo;
  } | null;
};

export type UpdateState = {
  currentVersion: string;
  prefs: UpdatePrefs;
  cached: UpdateInfo | null;
  justUpdatedFrom: string | null;
  platform: UpdatePlatform;
  installKind: UpdateInstallKind;
  releaseUrl: string;
};

export type UpdateStage = "downloading" | "verifying" | "installing" | "cancelled";

export type UpdateProgress = {
  stage: UpdateStage;
  version: string;
  downloaded: number;
  total: number | null;
  percent: number | null;
};
