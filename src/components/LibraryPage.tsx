import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwise,
  BookOpen,
  Books,
  CircleNotch,
  DownloadSimple,
  FilePdf,
  FileZip,
  FolderOpen,
  MagnifyingGlass,
  ShareNetwork,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";

import * as api from "../lib/api";
import { isAndroid, registerBackHandler } from "../lib/platform";
import type {
  DownloadTask,
  EngineStatus,
  LibraryAlbum,
  LibraryDeleteResult,
  ReaderChapter,
  ReaderState,
  ToastKind,
} from "../lib/types";
import {
  cx,
  dirName,
  errorMessage,
  fileName,
  formatBytes,
  formatTime,
  shortPath,
} from "../lib/format";
import { PageHeader } from "./PageHeader";
import { Reader } from "./Reader";
import { Badge, Button, Cover, EmptyState, IconButton } from "./ui";
import { listAlbumProgress, progressPercent, type AlbumProgress } from "../lib/readerStore";

const EXPORT_ICONS: Record<string, typeof FilePdf> = {
  pdf: FilePdf,
  epub: BookOpen,
  zip: FileZip,
};

export function LibraryPage({
  engine,
  tasks,
  resolvedTheme,
  onToggleTheme,
  onOpenFolder,
  onOpenFile,
  onTasksReplaced,
  onToast,
  onGoDesk,
  openAlbumId,
  onOpenAlbumHandled,
}: {
  engine: EngineStatus;
  tasks: DownloadTask[];
  resolvedTheme: "light" | "dark";
  onToggleTheme: () => void;
  onOpenFolder: (path: string) => void;
  onOpenFile: (path: string) => void;
  onTasksReplaced: (tasks: DownloadTask[]) => void;
  onToast: (kind: ToastKind, title: string, message?: string) => void;
  onGoDesk: () => void;
  openAlbumId?: string | null;
  onOpenAlbumHandled?: () => void;
}) {
  const [albums, setAlbums] = useState<LibraryAlbum[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [readerState, setReaderState] = useState<ReaderState | null>(null);
  const [deleting, setDeleting] = useState<LibraryAlbum | null>(null);
  const [progressMap, setProgressMap] = useState<Record<string, AlbumProgress>>(() => listAlbumProgress());

  const refreshProgress = useCallback(() => {
    setProgressMap(listAlbumProgress());
  }, []);

  const closeReader = useCallback(() => {
    setReaderState(null);
    refreshProgress();
  }, [refreshProgress]);

  const loadLibrary = useCallback(async (mode: "initial" | "refresh" | "silent" = "silent") => {
    if (mode === "initial") setLoading(true);
    if (mode === "refresh") setRefreshing(true);
    try {
      const items = await api.libraryScan();
      setAlbums(items);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      if (mode === "initial") setLoading(false);
      if (mode === "refresh") setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadLibrary("initial");
  }, [loadLibrary]);

  const taskSignature = useMemo(
    () => tasks.map((task) => `${task.id}:${task.status}:${task.updatedAt}`).join("|"),
    [tasks],
  );

  useEffect(() => {
    if (!loading) void loadLibrary("silent");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskSignature]);

  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return albums;
    return albums.filter(
      (album) =>
        album.title.toLowerCase().includes(needle) || `jm${album.albumId}`.includes(needle),
    );
  }, [albums, filter]);

  const stats = useMemo(() => {
    const chapters = albums.reduce((sum, album) => sum + album.chapters.length, 0);
    const pages = albums.reduce((sum, album) => sum + album.totalPages, 0);
    const size = albums.reduce((sum, album) => sum + album.sizeBytes, 0);
    return { chapters, pages, size };
  }, [albums]);

  const progressInfo = useCallback((album: LibraryAlbum, progress: AlbumProgress) => {
    const chapter = album.chapters[Math.min(progress.chapterIndex, Math.max(0, album.chapters.length - 1))];
    const percent = progressPercent(progress, album.chapters.length || undefined, chapter?.pageCount);
    const chapterLabel =
      album.chapters.length > 0 ? `第 ${Math.min(progress.chapterIndex + 1, album.chapters.length)} 话` : "";
    const pageLabel = chapter && chapter.pageCount > 0 ? `第 ${Math.min(progress.pageIndex + 1, chapter.pageCount)} 页` : "";
    return { percent, chapterLabel, pageLabel };
  }, []);

  const continueReading = useMemo(() => {
    let best: { album: LibraryAlbum; progress: AlbumProgress } | null = null;
    for (const album of albums) {
      const progress = progressMap[album.albumId];
      if (!progress || progress.finished) continue;
      if (album.chapters.length === 0 && album.exportFiles.length === 0) continue;
      if (!best || progress.updatedAt > best.progress.updatedAt) best = { album, progress };
    }
    if (!best) return null;
    return { ...best, info: progressInfo(best.album, best.progress) };
  }, [albums, progressMap, progressInfo]);

  const openReaderFromChapters = (album: LibraryAlbum) => {
    const chapters: ReaderChapter[] = album.chapters.map((chapter) => ({
      title: chapter.title,
      pages: chapter.images,
    }));
    setReaderState({
      albumId: album.albumId,
      title: album.title,
      chapters,
      sourceLabel: "原图",
    });
  };

  const handleRead = async (album: LibraryAlbum) => {
    if (album.chapters.length > 0) {
      openReaderFromChapters(album);
      return;
    }
    const archive = album.exportFiles.find((file) => file.kind === "zip")
      ?? album.exportFiles.find((file) => file.kind === "epub");
    if (archive) {
      setOpeningId(album.albumId);
      try {
        const result = await api.libraryArchiveChapters(archive.path);
        const chapters: ReaderChapter[] = result.chapters.map((chapter) => ({
          title: chapter.title,
          pages: chapter.pages.map((page) => page.path),
        }));
        if (!chapters.length) {
          onToast("info", "压缩包里没有可显示的图片", fileName(archive.path));
          return;
        }
        setReaderState({
          albumId: album.albumId,
          title: album.title,
          chapters,
          sourceLabel: `${result.kind.toUpperCase()} 解压阅读`,
        });
      } catch (err) {
        onToast("error", "无法读取导出文件", errorMessage(err));
      } finally {
        setOpeningId(null);
      }
      return;
    }
    const pdf = album.exportFiles.find((file) => file.kind === "pdf");
    if (pdf) {
      onOpenFile(pdf.path);
      onToast("info", "已用系统阅读器打开 PDF", "该作品仅保留了 PDF 导出文件");
      return;
    }
    onToast("error", "没有可阅读的内容", "该作品的原图与导出文件都不存在。");
  };

  const handleShare = async (album: LibraryAlbum) => {
    const target =
      album.exportFiles.find((file) => file.kind === "pdf") ??
      album.exportFiles.find((file) => file.kind === "epub") ??
      album.exportFiles.find((file) => file.kind === "zip") ??
      null;
    if (!target) {
      onToast("info", "没有可分享的导出文件", "可重新下载并勾选 PDF / EPUB / ZIP 导出。");
      return;
    }
    try {
      await api.shareFile(target.path, `分享《${album.title}》`);
    } catch (err) {
      onToast("error", "无法分享文件", errorMessage(err));
    }
  };

  const handleExport = async (album: LibraryAlbum) => {
    const target =
      album.exportFiles.find((file) => file.kind === "pdf") ??
      album.exportFiles.find((file) => file.kind === "epub") ??
      album.exportFiles.find((file) => file.kind === "zip") ??
      null;
    if (!target) {
      onToast("info", "没有可导出的导出文件", "可重新下载并勾选 PDF / EPUB / ZIP 导出。");
      return;
    }
    setExportingId(album.albumId);
    try {
      const savedPath = await api.exportToDownloads(target.path);
      onToast("success", "已导出到系统下载目录", savedPath);
    } catch (err) {
      onToast("error", "无法导出文件", errorMessage(err));
    } finally {
      setExportingId(null);
    }
  };

  const handleDeleted = (result: LibraryDeleteResult, album: LibraryAlbum) => {
    onTasksReplaced(result.tasks);
    setDeleting(null);
    if (result.failed.length > 0) {
      const first = result.failed[0];
      onToast("error", "部分内容未能删除", `${shortPath(first.path, 48)}：${first.message}`);
    } else {
      onToast("success", "已删除", `《${album.title}》已按所选范围清理`);
    }
    void loadLibrary("silent");
  };

  const canRead = (album: LibraryAlbum) => album.chapters.length > 0 || album.exportFiles.length > 0;

  // "打开阅读" from a download task: wait for the library scan, then open the
  // matching album directly in the reader.
  const openRequestRef = useRef<string | null>(null);
  useEffect(() => {
    if (!openAlbumId) {
      openRequestRef.current = null;
      return;
    }
    if (loading) return;
    if (openRequestRef.current === openAlbumId) return;
    openRequestRef.current = openAlbumId;
    onOpenAlbumHandled?.();
    const album = albums.find((item) => item.albumId === openAlbumId);
    if (!album) {
      onToast("info", "没有可阅读的内容", "该作品的文件可能已被删除，或任务尚未下载完成。");
      return;
    }
    if (!canRead(album)) {
      onToast("info", "没有可阅读的内容", "该作品的原图与导出文件都不存在。");
      return;
    }
    void handleRead(album);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [albums, loading, openAlbumId]);

  return (
    <div className="page-stack">
      <PageHeader
        title="书架"
        description="阅读已下载的漫画（长条无缝滚动），也可以按需删除原图或导出文件。"
        engine={engine}
        resolvedTheme={resolvedTheme}
        onToggleTheme={onToggleTheme}
        actions={
          <>
            <Button
              size="sm"
              variant="secondary"
              icon={<ArrowClockwise size={16} />}
              loading={refreshing}
              onClick={() => void loadLibrary("refresh")}
            >
              刷新
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<DownloadSimple size={16} />}
              onClick={onGoDesk}
            >
              去下载台
            </Button>
          </>
        }
      />

      <section className="stat-strip" aria-label="书架统计">
        <div className="stat-item">
          <span className="stat-label">作品</span>
          <strong className="stat-value">{albums.length}</strong>
        </div>
        <div className="stat-item">
          <span className="stat-label">章节</span>
          <strong className="stat-value">{stats.chapters}</strong>
        </div>
        <div className="stat-item">
          <span className="stat-label">页数</span>
          <strong className="stat-value">{stats.pages}</strong>
        </div>
        <div className="stat-item">
          <span className="stat-label">占用空间</span>
          <strong className="stat-value stat-value-sm">{formatBytes(stats.size)}</strong>
        </div>
      </section>

      {error ? (
        <div className="inline-error" role="alert">
          <WarningCircle size={18} />
          <div>
            <p>{error}</p>
          </div>
        </div>
      ) : null}

      {loading ? (
        <div className="card library-loading" role="status">
          <CircleNotch size={20} className="icon spin" />
          <span>正在扫描已下载的漫画…</span>
        </div>
      ) : albums.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<Books size={30} />}
            title="书架还是空的"
            description="在下载台下载漫画后，作品会出现在这里，可以直接无缝阅读，也可以管理原图与导出文件。"
            action={
              <Button variant="primary" icon={<DownloadSimple size={18} />} onClick={onGoDesk}>
                去下载台
              </Button>
            }
          />
        </div>
      ) : (
        <>
          {continueReading ? (
            <section className="card continue-card" aria-label="继续阅读">
              <div className="continue-cover">
                <Cover
                  src={continueReading.album.coverPath ? api.mediaSrc(continueReading.album.coverPath) : null}
                  title={continueReading.album.title}
                  size="sm"
                />
              </div>
              <div className="continue-copy">
                <p className="eyebrow">继续阅读</p>
                <h2 className="continue-title">{continueReading.album.title}</h2>
                <p className="continue-meta">
                  {[continueReading.info.chapterLabel, continueReading.info.pageLabel, `已读 ${continueReading.info.percent}%`]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <div
                  className="continue-progress"
                  role="progressbar"
                  aria-label="阅读进度"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={continueReading.info.percent}
                >
                  <span
                    className="continue-progress-fill"
                    style={{ width: `${continueReading.info.percent}%` }}
                  />
                </div>
              </div>
              <Button
                variant="primary"
                icon={<BookOpen size={16} />}
                onClick={() => void handleRead(continueReading.album)}
              >
                继续阅读
              </Button>
            </section>
          ) : null}

          <div className="library-toolbar">
            <div className="library-search">
              <MagnifyingGlass size={17} aria-hidden="true" />
              <input
                type="text"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="按标题或 JM 编号筛选"
                aria-label="筛选书架"
                spellCheck={false}
              />
              {filter ? (
                <button type="button" className="input-clear" aria-label="清空筛选" onClick={() => setFilter("")}>
                  ×
                </button>
              ) : null}
            </div>
            <span className="library-count">
              显示 {filtered.length} / {albums.length} 部作品
            </span>
          </div>

          {filtered.length === 0 ? (
            <div className="card">
              <EmptyState
                icon={<MagnifyingGlass size={30} />}
                title="没有匹配的作品"
                description="换一个标题关键词或 JM 编号试试。"
              />
            </div>
          ) : (
            <div className="library-grid">
              {filtered.map((album) => {
                const pdf = album.exportFiles.find((file) => file.kind === "pdf");
                const readable = canRead(album);
                return (
                  <article key={album.albumId} className="card library-card">
                    <button
                      type="button"
                      className="library-cover"
                      onClick={() => void handleRead(album)}
                      disabled={!readable || openingId === album.albumId}
                      aria-label={`阅读《${album.title}》`}
                    >
                      <Cover
                        src={album.coverPath ? api.mediaSrc(album.coverPath) : null}
                        title={album.title}
                        size="md"
                      />
                      {album.chapters.length > 0 ? (
                        <span className="library-cover-badge">{album.chapters.length} 话</span>
                      ) : (
                        <span className="library-cover-badge library-cover-badge-muted">仅导出</span>
                      )}
                      {openingId === album.albumId ? (
                        <span className="library-cover-loading">
                          <CircleNotch size={20} className="icon spin" />
                        </span>
                      ) : null}
                    </button>

                    <div className="library-info">
                      <div className="library-title-row">
                        <h3 className="library-title" title={album.title}>
                          {album.title}
                        </h3>
                        <Badge tone="accent">JM{album.albumId}</Badge>
                      </div>
                      <p className="library-meta">
                        {album.chapters.length > 0
                          ? `${album.chapters.length} 话 · ${album.totalPages} 页 · ${formatBytes(album.sizeBytes)}`
                          : `仅导出文件 · ${formatBytes(album.sizeBytes)}`}
                      </p>
                      <div className="library-formats">
                        {album.chapters.length > 0 ? <Badge tone="success">原图</Badge> : null}
                        {album.exportFiles.map((file) => {
                          const Icon = EXPORT_ICONS[file.kind] ?? FileZip;
                          return (
                            <Badge key={file.path} tone="neutral" icon={<Icon size={13} />}>
                              {file.kind.toUpperCase()}
                            </Badge>
                          );
                        })}
                      </div>
                      <p className="library-updated">更新于 {formatTime(album.updatedAt)}</p>

                      {(() => {
                        const progress = progressMap[album.albumId];
                        if (!progress) return null;
                        const info = progressInfo(album, progress);
                        return (
                          <div className="library-progress" aria-label={`阅读进度 ${info.percent}%`}>
                            <div className="library-progress-track">
                              <span
                                className={cx(
                                  "library-progress-fill",
                                  progress.finished && "is-finished",
                                )}
                                style={{ width: `${info.percent}%` }}
                              />
                            </div>
                            <span className="library-progress-text">
                              {progress.finished
                                ? "已读完"
                                : `读至 ${[info.chapterLabel, info.pageLabel].filter(Boolean).join(" ")} · ${info.percent}%`}
                            </span>
                          </div>
                        );
                      })()}

                      <div className="library-actions">
                        <Button
                          size="sm"
                          variant="primary"
                          icon={<BookOpen size={16} />}
                          loading={openingId === album.albumId}
                          disabled={!readable}
                          onClick={() => void handleRead(album)}
                        >
                          {progressMap[album.albumId] && !progressMap[album.albumId].finished ? "继续阅读" : "阅读"}
                        </Button>
                        {album.chapters.length === 0 && pdf ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<FilePdf size={16} />}
                            onClick={() => onOpenFile(pdf.path)}
                          >
                            打开 PDF
                          </Button>
                        ) : null}
                        <span className="library-actions-spacer" />
                        {isAndroid ? (
                          <>
                            <IconButton
                              label="导出到系统下载目录"
                              size="sm"
                              onClick={() => void handleExport(album)}
                              disabled={album.exportFiles.length === 0 || exportingId === album.albumId}
                            >
                              {exportingId === album.albumId ? (
                                <CircleNotch size={17} className="icon spin" />
                              ) : (
                                <DownloadSimple size={17} />
                              )}
                            </IconButton>
                            <IconButton
                              label="分享导出文件"
                              size="sm"
                              onClick={() => void handleShare(album)}
                              disabled={album.exportFiles.length === 0}
                            >
                              <ShareNetwork size={17} />
                            </IconButton>
                          </>
                        ) : (
                          <IconButton
                            label="打开文件夹"
                            size="sm"
                            onClick={() => {
                              const target =
                                album.dirs[0] ??
                                (album.exportFiles[0] ? dirName(album.exportFiles[0].path) : null);
                              if (target) onOpenFolder(target);
                            }}
                            disabled={album.dirs.length === 0 && album.exportFiles.length === 0}
                          >
                            <FolderOpen size={17} />
                          </IconButton>
                        )}
                        <IconButton
                          label="删除漫画"
                          size="sm"
                          variant="danger"
                          onClick={() => setDeleting(album)}
                        >
                          <Trash size={17} />
                        </IconButton>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {deleting ? (
        <DeleteAlbumModal
          album={deleting}
          onCancel={() => setDeleting(null)}
          onDeleted={(result) => handleDeleted(result, deleting)}
        />
      ) : null}

      {readerState ? <Reader state={readerState} onClose={closeReader} /> : null}
    </div>
  );
}

function DeleteAlbumModal({
  album,
  onCancel,
  onDeleted,
}: {
  album: LibraryAlbum;
  onCancel: () => void;
  onDeleted: (result: LibraryDeleteResult) => void;
}) {
  const hasOriginals = album.dirs.length > 0 && album.chapters.length > 0;
  const hasExports = album.exportFiles.length > 0;
  const [deleteOriginals, setDeleteOriginals] = useState(hasOriginals);
  const [deleteExports, setDeleteExports] = useState(hasExports);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const exportsSize = album.exportFiles.reduce((sum, file) => sum + file.sizeBytes, 0);
  const originalsSize = Math.max(0, album.sizeBytes - exportsSize);
  const nothingSelected = !deleteOriginals && !deleteExports;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) onCancel();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onCancel, submitting]);

  useEffect(() => {
    if (submitting) return;
    return registerBackHandler(() => {
      onCancel();
      return true;
    });
  }, [onCancel, submitting]);

  const handleConfirm = async () => {
    if (nothingSelected || submitting) return;
    setSubmitting(true);
    setFailure(null);
    try {
      const result = await api.libraryDelete({
        albumId: album.albumId,
        dirs: deleteOriginals ? album.dirs : [],
        exportFiles: deleteExports ? album.exportFiles.map((file) => file.path) : [],
        deleteOriginals,
        deleteExports,
      });
      onDeleted(result);
    } catch (err) {
      setFailure(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-scrim" role="presentation" onClick={() => !submitting && onCancel()}>
      <div
        className="modal-panel delete-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-title"
        aria-describedby="delete-desc"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="delete-head">
          <div>
            <p className="eyebrow">清理本地文件</p>
            <h2 className="modal-title" id="delete-title">
              删除《{album.title}》
            </h2>
          </div>
          <IconButton label="关闭" onClick={onCancel} disabled={submitting}>
            <X size={18} />
          </IconButton>
        </div>
        <p className="modal-desc" id="delete-desc">
          请选择要删除的内容。删除后不会移入回收站，无法恢复；只删除其中一项时，另一项会保留。
        </p>

        <div className="delete-options">
          <label className={cx("delete-option", !hasOriginals && "is-disabled", deleteOriginals && "is-checked")}>
            <input
              type="checkbox"
              checked={hasOriginals && deleteOriginals}
              disabled={!hasOriginals || submitting}
              onChange={(event) => setDeleteOriginals(event.target.checked)}
            />
            <span className="delete-option-copy">
              <strong>原图文件夹（章节图片）</strong>
              <small>
                {hasOriginals
                  ? `${album.chapters.length} 话 · ${album.totalPages} 页 · ${formatBytes(originalsSize)}`
                  : "没有可删除的原图文件"}
              </small>
              {hasOriginals ? (
                <span className="delete-option-paths">
                  {album.dirs.map((dir) => (
                    <code key={dir} title={dir}>
                      {shortPath(dir, 58)}
                    </code>
                  ))}
                </span>
              ) : null}
              {hasOriginals && !deleteOriginals ? (
                <em className="delete-option-note">保留原图：作品仍会留在书架中，可以继续阅读。</em>
              ) : null}
            </span>
          </label>

          <label className={cx("delete-option", !hasExports && "is-disabled", deleteExports && "is-checked")}>
            <input
              type="checkbox"
              checked={hasExports && deleteExports}
              disabled={!hasExports || submitting}
              onChange={(event) => setDeleteExports(event.target.checked)}
            />
            <span className="delete-option-copy">
              <strong>导出文件（PDF / EPUB / ZIP）</strong>
              <small>
                {hasExports
                  ? `${album.exportFiles.length} 个文件 · ${formatBytes(exportsSize)}`
                  : "没有可删除的导出文件"}
              </small>
              {hasExports ? (
                <span className="delete-option-paths">
                  {album.exportFiles.map((file) => (
                    <code key={file.path} title={file.path}>
                      {fileName(file.path)} · {formatBytes(file.sizeBytes)}
                    </code>
                  ))}
                </span>
              ) : null}
              {hasExports && !deleteExports ? (
                <em className="delete-option-note">保留导出文件：之后仍可用系统阅读器打开。</em>
              ) : null}
            </span>
          </label>
        </div>

        {failure ? (
          <p className="form-error delete-failure" role="alert">
            <WarningCircle size={16} />
            {failure}
          </p>
        ) : null}

        <div className="modal-footer delete-footer">
          <p className="delete-summary">
            {nothingSelected
              ? "请至少勾选一项要删除的内容。"
              : deleteOriginals && deleteExports
                ? "将删除该作品的原图文件夹与全部导出文件。"
                : deleteOriginals
                  ? "将只删除原图文件夹，导出文件会保留。"
                  : "将只删除导出文件，原图仍可在书架中阅读。"}
          </p>
          <div className="delete-footer-actions">
            <Button variant="ghost" onClick={onCancel} disabled={submitting}>
              取消
            </Button>
            <Button
              variant="danger"
              icon={<Trash size={16} />}
              loading={submitting}
              disabled={nothingSelected}
              onClick={() => void handleConfirm()}
            >
              确认删除
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
