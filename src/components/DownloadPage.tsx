import { useEffect, useMemo, useState } from "react";
import {
  ArrowClockwise,
  ArrowLeft,
  BookOpen,
  CaretDown,
  CaretLeft,
  CaretRight,
  CheckCircle,
  DownloadSimple,
  Eye,
  FilePdf,
  FileZip,
  Folder,
  FolderOpen,
  Heart,
  Info,
  LinkSimple,
  MagnifyingGlass,
  Stop,
  User,
  WarningCircle,
} from "@phosphor-icons/react";

import type {
  AlbumPreview,
  AlbumSearchItem,
  AlbumSearchResult,
  ApiError,
  AppSettings,
  CreateTaskPayload,
  DownloadTask,
  EngineStatus,
  ImageFormat,
  LocalAlbumStatus,
  PdfLayout,
  SearchMainTag,
  TaskOptions,
} from "../lib/types";
import {
  STATUS_LABELS,
  cx,
  fileName,
  formatEta,
  formatPercent,
  isActiveStatus,
  isAlbumReference,
  shortPath,
  statusTone,
} from "../lib/format";
import { albumLocalStatus, pickFolder } from "../lib/api";
import { isAndroid } from "../lib/platform";
import {
  Badge,
  Button,
  Cover,
  EmptyState,
  Field,
  ProgressBar,
  SegmentedControl,
  StatusBadge,
  Switch,
} from "./ui";

const RETRYABLE = ["failed", "cancelled", "interrupted", "completed_with_errors"];
const IMAGE_FORMAT_LABELS: Record<ImageFormat, string> = {
  original: "原图",
  jpg: "JPG",
  png: "PNG",
};

export function DownloadPage({
  engine,
  settings,
  input,
  onInputChange,
  onParse,
  parsing,
  parseError,
  preview,
  selected,
  onSelectedChange,
  activeTask,
  recentTask,
  searching,
  searchError,
  searchResult,
  searchMainTag,
  selectingSearchId,
  onSearch,
  onSearchMainTagChange,
  onSelectSearchItem,
  onBackToSearch,
  onCreateTask,
  onCancelTask,
  onRetryTask,
  onOpenFolder,
  onOpenTask,
  onGoQueue,
  onGoSettings,
}: {
  engine: EngineStatus;
  settings: AppSettings;
  input: string;
  onInputChange: (value: string) => void;
  onParse: () => void;
  parsing: boolean;
  parseError: ApiError | null;
  preview: AlbumPreview | null;
  selected: Set<string>;
  onSelectedChange: (next: Set<string>) => void;
  activeTask: DownloadTask | null;
  recentTask: DownloadTask | null;
  searching: boolean;
  searchError: ApiError | null;
  searchResult: AlbumSearchResult | null;
  searchMainTag: SearchMainTag;
  selectingSearchId: string | null;
  onSearch: (page: number) => void;
  onSearchMainTagChange: (tag: SearchMainTag) => void;
  onSelectSearchItem: (item: AlbumSearchItem) => void;
  onBackToSearch: () => void;
  onCreateTask: (payload: CreateTaskPayload) => Promise<void>;
  onCancelTask: (taskId: string) => void;
  onRetryTask: (taskId: string) => void;
  onOpenFolder: (path: string) => void;
  onOpenTask: (task: DownloadTask) => void;
  onGoQueue: () => void;
  onGoSettings: () => void;
}) {
  const [downloadDir, setDownloadDir] = useState(settings.defaultDownloadDir);
  const [imageFormat, setImageFormat] = useState<ImageFormat>(settings.imageFormat);
  const [exportPdf, setExportPdf] = useState(settings.exportPdf);
  const [pdfLayout, setPdfLayout] = useState<PdfLayout>(settings.pdfLayout);
  const [exportEpub, setExportEpub] = useState(settings.exportEpub);
  const [exportZip, setExportZip] = useState(settings.exportZip);
  const [keepOriginals, setKeepOriginals] = useState(settings.keepOriginals);
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [localStatus, setLocalStatus] = useState<LocalAlbumStatus | null>(null);
  // On phones the task options follow the app defaults, so keep the section
  // folded until the user explicitly wants to tweak this single task.
  const [optionsOpen, setOptionsOpen] = useState(() => !isAndroid);

  const inputMode: "album" | "search" =
    input.trim() && !isAlbumReference(input) ? "search" : "album";
  const sourceError = inputMode === "search" ? searchError ?? parseError : parseError;

  useEffect(() => {
    setDownloadDir(settings.defaultDownloadDir);
    setImageFormat(settings.imageFormat);
    setExportPdf(settings.exportPdf);
    setPdfLayout(settings.pdfLayout);
    setExportEpub(settings.exportEpub);
    setExportZip(settings.exportZip);
    setKeepOriginals(settings.keepOriginals);
  }, [settings]);

  // Which chapters of the previewed album are already on disk (for re-download
  // detection and merged exports).
  useEffect(() => {
    let cancelled = false;
    const dir = downloadDir.trim();
    if (!preview || !dir) {
      setLocalStatus(null);
      return;
    }
    albumLocalStatus(dir, preview.id, preview.title)
      .then((status) => {
        if (!cancelled) setLocalStatus(status);
      })
      .catch(() => {
        if (!cancelled) setLocalStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [preview, downloadDir, recentTask?.updatedAt]);

  const localByIndex = useMemo(
    () => new Map((localStatus?.chapters ?? []).map((chapter) => [chapter.index, chapter])),
    [localStatus],
  );
  const localChapters = localStatus?.chapters ?? [];
  const localChapterCount = localChapters.length;

  const selectedCount = useMemo(() => {
    if (!preview) return 0;
    return preview.chapters.reduce((count, chapter) => count + (selected.has(chapter.id) ? 1 : 0), 0);
  }, [preview, selected]);

  const allSelected = preview ? selectedCount === preview.chapters.length && preview.chapters.length > 0 : false;
  const exportCount = Number(exportPdf) + Number(exportEpub) + Number(exportZip);
  const effectiveKeepOriginals = exportCount === 1 ? keepOriginals : true;
  const keepOriginalDescription =
    exportCount === 0
      ? "选择 ZIP、PDF 或 EPUB 后，可决定是否保留原始图片"
      : exportCount > 1
        ? "同时导出多种格式时会自动保留原图"
        : keepOriginals
          ? "导出完成后保留章节图片"
          : "导出成功后删除本次已打包的图片";
  const optionSummary = useMemo(() => {
    const parts: string[] = [IMAGE_FORMAT_LABELS[imageFormat]];
    const exports: string[] = [];
    if (exportZip) exports.push("ZIP");
    if (exportPdf) exports.push("PDF");
    if (exportEpub) exports.push("EPUB");
    parts.push(exports.length ? exports.join(" / ") : "不附加导出");
    if (exportCount === 1) parts.push(keepOriginals ? "保留原图" : "导出后删除原图");
    return parts.join(" · ");
  }, [exportCount, exportEpub, exportPdf, exportZip, imageFormat, keepOriginals]);

  const toggleChapter = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelectedChange(next);
  };

  const selectAll = () => {
    if (!preview) return;
    onSelectedChange(new Set(preview.chapters.map((chapter) => chapter.id)));
  };

  const selectNone = () => onSelectedChange(new Set());

  const handlePickFolder = async () => {
    setPicking(true);
    setLocalError(null);
    try {
      const picked = await pickFolder(downloadDir);
      if (picked) setDownloadDir(picked);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "无法打开目录选择器，请手动输入路径。");
    } finally {
      setPicking(false);
    }
  };

  const handleSubmit = async () => {
    if (!preview || selectedCount === 0) return;
    if (!downloadDir.trim()) {
      setLocalError("请先选择保存目录。");
      return;
    }
    setLocalError(null);
    setSubmitting(true);
    const selectedIds = preview.chapters
      .filter((chapter) => selected.has(chapter.id))
      .map((chapter) => chapter.id);
    const options: TaskOptions = {
      downloadDir: downloadDir.trim(),
      imageFormat,
      exportPdf,
      pdfLayout,
      exportEpub,
      exportZip,
      keepOriginals: effectiveKeepOriginals,
      namingPreset: settings.namingPreset,
      clientImpl: settings.clientImpl,
      proxyMode: settings.proxyMode,
      proxyUrl: settings.proxyUrl,
      imageConcurrency: settings.imageConcurrency,
      photoConcurrency: settings.photoConcurrency,
    };
    const payload: CreateTaskPayload = {
      albumId: preview.id,
      title: preview.title,
      selectedChapters: selectedIds,
      totalChapters: selectedIds.length,
      totalImages: selectedIds.length === preview.chapters.length ? preview.pageCount : 0,
      options,
    };
    try {
      await onCreateTask(payload);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="page-stack">
      <form
        className="card source-card"
        onSubmit={(event) => {
          event.preventDefault();
          onParse();
        }}
      >
        <div className="source-card-head">
          <div>
            <p className="eyebrow">开始解析</p>
            <h2 className="source-title">
              {inputMode === "search" ? "按标题搜索漫画" : "输入漫画编号或作品链接"}
            </h2>
          </div>
          <span className="source-tip">支持数字编号、JM 前缀、作品链接与标题搜索</span>
        </div>
        <div className="source-row">
          <div className={cx("source-input-wrap", sourceError && "has-error")}>
            {inputMode === "search" ? (
              <MagnifyingGlass size={20} aria-hidden="true" />
            ) : (
              <LinkSimple size={20} aria-hidden="true" />
            )}
            <input
              id="source-input"
              type="text"
              value={input}
              onChange={(event) => onInputChange(event.target.value)}
              placeholder="例如 350234、https://…/album/350234/，或直接输入标题关键词"
              autoComplete="off"
              spellCheck={false}
              aria-label="漫画编号、作品链接或标题关键词"
              aria-invalid={Boolean(sourceError)}
              aria-describedby="source-help"
            />
            {input ? (
              <button
                type="button"
                className="input-clear"
                aria-label="清空输入"
                onClick={() => onInputChange("")}
              >
                ×
              </button>
            ) : null}
          </div>
          <Button
            type="submit"
            variant="primary"
            size="lg"
            loading={inputMode === "search" ? searching : parsing}
            icon={<MagnifyingGlass size={20} />}
            disabled={!input.trim() || !engine.ready}
          >
            {inputMode === "search" ? "搜索漫画" : "解析漫画"}
          </Button>
        </div>
        {sourceError ? (
          <div className="inline-error" role="alert">
            <WarningCircle size={18} />
            <div>
              <p>{sourceError.message}</p>
              {sourceError.detail ? (
                <details>
                  <summary>技术细节</summary>
                  <code>{sourceError.detail}</code>
                </details>
              ) : null}
            </div>
          </div>
        ) : (
          <p className="source-help" id="source-help">
            {engine.ready
              ? "输入数字编号或作品链接可直接解析；输入标题关键词会先搜索，再从结果中选择目标漫画。解析只读取公开信息，不会自动下载。"
              : "下载引擎尚未就绪，请先在左下角重启引擎，或前往“运行日志”查看原因。"}
          </p>
        )}
      </form>

      {inputMode === "search" && searching ? <SearchSkeleton /> : null}

      {!searching && searchResult && !preview ? (
        <SearchResults
          result={searchResult}
          mainTag={searchMainTag}
          selectingId={selectingSearchId}
          onMainTagChange={onSearchMainTagChange}
          onSelect={onSelectSearchItem}
          onPage={onSearch}
        />
      ) : null}

      {parsing ? <PreviewSkeleton /> : null}

      {!parsing && preview ? (
        <section className="card preview-card" aria-label="漫画详情">
          <div className="preview-grid">
            <div className="preview-cover-col">
              <div className="cover-frame">
                <Cover src={preview.coverDataUrl} title={preview.title} size="lg" />
              </div>
              <div className="cover-meta">
                {preview.views ? (
                  <span>
                    <Eye size={15} />
                    {preview.views}
                  </span>
                ) : null}
                {preview.likes ? (
                  <span>
                    <Heart size={15} />
                    {preview.likes}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="preview-main">
              <div className="preview-head">
                {searchResult ? (
                  <button type="button" className="preview-back" onClick={onBackToSearch}>
                    <ArrowLeft size={15} />
                    <span>
                      返回搜索结果
                      {searchResult.query ? `：“${searchResult.query}”` : ""}
                    </span>
                  </button>
                ) : null}
                <div className="preview-eyebrow">
                  <Badge tone="accent">JM{preview.id}</Badge>
                  {preview.tags.slice(0, 4).map((tag) => (
                    <Badge key={tag} tone="neutral">
                      {tag}
                    </Badge>
                  ))}
                </div>
                <h2 className="preview-title">{preview.title}</h2>
                <p className="preview-author">
                  <User size={16} />
                  <span>{preview.authors.length ? preview.authors.join(" / ") : "未知作者"}</span>
                  {preview.pubDate ? (
                    <>
                      <span className="dot-sep">·</span>
                      <span>{preview.pubDate}</span>
                    </>
                  ) : null}
                </p>
                {preview.description ? <p className="preview-desc">{preview.description}</p> : null}
                <dl className="preview-stats">
                  <div>
                    <dt>章节</dt>
                    <dd>{preview.chapterCount}</dd>
                  </div>
                  <div>
                    <dt>页数</dt>
                    <dd>{preview.pageCount || "—"}</dd>
                  </div>
                  <div>
                    <dt>最近更新</dt>
                    <dd>{preview.updateDate ?? "—"}</dd>
                  </div>
                </dl>
              </div>

              <div className="chapter-section">
                <div className="section-head">
                  <div>
                    <h3 className="section-title">选择章节</h3>
                    <p className="section-sub">
                      已选 {selectedCount} / {preview.chapters.length} 话
                      {localChapterCount > 0 ? ` · 本地已有 ${localChapterCount} 话` : ""}
                    </p>
                  </div>
                  <div className="section-actions">
                    <button type="button" className="text-btn" onClick={selectAll} disabled={allSelected}>
                      全选
                    </button>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={selectNone}
                      disabled={selectedCount === 0}
                    >
                      清空
                    </button>
                  </div>
                </div>
                {localChapterCount > 0 ? (
                  <p className="local-hint">
                    <CheckCircle size={15} />
                    <span>
                      本地已存在 {localChapterCount} 话（共 {localStatus?.totalPages ?? 0} 页）。重复下载会自动跳过已有图片；
                      导出 PDF / EPUB / ZIP 时会把本地已有章节与本次下载合并为一份文件。
                    </span>
                  </p>
                ) : null}
                <div className="chapter-grid" role="group" aria-label="章节列表">
                  {preview.chapters.map((chapter) => {
                    const checked = selected.has(chapter.id);
                    return (
                      <label
                        key={chapter.id}
                        className={cx("chapter-item", checked && "is-selected")}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleChapter(chapter.id)}
                        />
                        <span className="chapter-index">{String(chapter.index).padStart(2, "0")}</span>
                        <span className="chapter-title">{chapter.title}</span>
                        {localByIndex.has(chapter.index) ? (
                          <span
                            className="chapter-local"
                            title={`本地已有 ${localByIndex.get(chapter.index)?.pageCount ?? 0} 页`}
                          >
                            已有
                          </span>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          <div className="options-section">
            <div className="options-head">
              <button
                type="button"
                className="options-toggle"
                aria-expanded={optionsOpen}
                aria-controls="download-options"
                onClick={() => setOptionsOpen((open) => !open)}
              >
                <span className="options-toggle-copy">
                  <span className="options-title-row">
                    <span className="section-title">下载设置</span>
                    {optionsOpen ? null : <span className="options-summary">{optionSummary}</span>}
                  </span>
                  <span className="section-sub">
                    {optionsOpen
                      ? "本次任务生效；默认值可在设置中修改"
                      : "已按默认设置应用，点击展开调整本次任务"}
                  </span>
                </span>
                <span className={cx("options-chevron", optionsOpen && "is-open")} aria-hidden="true">
                  <CaretDown size={16} />
                </span>
              </button>
              <button type="button" className="text-btn" onClick={onGoSettings}>
                更多设置
              </button>
            </div>
            {optionsOpen ? (
              <div className="options-grid" id="download-options">
                <Field
                  label="保存目录"
                  htmlFor="download-dir"
                  className="span-2"
                  hint={isAndroid ? "保存在应用专属目录，可修改其下的子目录名" : undefined}
                >
                  <div className="path-input">
                    <Folder size={17} aria-hidden="true" />
                    <input
                      id="download-dir"
                      type="text"
                      value={downloadDir}
                      onChange={(event) => setDownloadDir(event.target.value)}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder={isAndroid ? "应用专属保存目录" : "选择或输入保存目录"}
                    />
                    {isAndroid ? null : (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<FolderOpen size={16} />}
                        loading={picking}
                        onClick={handlePickFolder}
                      >
                        选择
                      </Button>
                    )}
                  </div>
                </Field>

                <Field label="图片格式" hint="GIF 动图会保留原始格式">
                  <SegmentedControl<ImageFormat>
                    value={imageFormat}
                    onChange={setImageFormat}
                    ariaLabel="图片格式"
                    options={[
                      { value: "original", label: "原图" },
                      { value: "jpg", label: "JPG" },
                      { value: "png", label: "PNG" },
                    ]}
                  />
                </Field>

                <Field label="附加导出" hint="导出文件保存在保存目录根部；再次导出会自动合并本地已有章节">
                  <div className="check-chips">
                    <label className={cx("check-chip", exportZip && "is-checked")}>
                      <input
                        type="checkbox"
                        checked={exportZip}
                        onChange={(event) => setExportZip(event.target.checked)}
                      />
                      <FileZip size={18} />
                      <span>
                        <strong>ZIP 压缩包</strong>
                        <small>整本打包 · 合并章节</small>
                      </span>
                    </label>
                    <label className={cx("check-chip", exportPdf && "is-checked")}>
                      <input
                        type="checkbox"
                        checked={exportPdf}
                        onChange={(event) => setExportPdf(event.target.checked)}
                      />
                      <FilePdf size={18} />
                      <span>
                        <strong>PDF 文档</strong>
                        <small>整本合并 · 带目录</small>
                      </span>
                    </label>
                    <label className={cx("check-chip", exportEpub && "is-checked")}>
                      <input
                        type="checkbox"
                        checked={exportEpub}
                        onChange={(event) => setExportEpub(event.target.checked)}
                      />
                      <BookOpen size={18} />
                      <span>
                        <strong>EPUB 电子书</strong>
                        <small>分章目录 · 固定版式</small>
                      </span>
                    </label>
                  </div>
                </Field>

                {exportPdf ? (
                  <Field
                    label="PDF 排版"
                    hint={
                      pdfLayout === "seamless"
                        ? "按章节纵向拼接为无缝长页，连续滚动时不再有页间黑缝；长页过高会自动分张。"
                        : "每张图片一页，统一按像素尺寸换算页面，避免页面大小忽大忽小。"
                    }
                    className="span-2"
                  >
                    <SegmentedControl<PdfLayout>
                      value={pdfLayout}
                      onChange={setPdfLayout}
                      ariaLabel="PDF 排版"
                      options={[
                        { value: "standard", label: "标准分页" },
                        { value: "seamless", label: "无缝长页" },
                      ]}
                    />
                  </Field>
                ) : null}

                <div className="span-2 option-switch-box">
                  <Switch
                    checked={effectiveKeepOriginals}
                    onChange={setKeepOriginals}
                    disabled={exportCount !== 1}
                    label="导出后保留原图"
                    description={keepOriginalDescription}
                  />
                </div>
              </div>
            ) : null}
            {localError ? (
              <p className="form-error" role="alert">
                <WarningCircle size={16} />
                {localError}
              </p>
            ) : null}
          </div>

          <div className="preview-footer">
            <p className="preview-footer-hint">
              {localChapterCount > 0
                ? `任务会加入队列并依次下载；本地已有的 ${localChapterCount} 话会自动跳过重复图片，导出时与本次下载合并为一份文件。`
                : "任务会加入队列并依次下载；重试时会跳过已存在的图片，导出时会合并本地已有章节。"}
            </p>
            <Button
              variant="primary"
              size="lg"
              icon={<DownloadSimple size={20} />}
              loading={submitting}
              disabled={selectedCount === 0}
              onClick={handleSubmit}
            >
              开始下载（{selectedCount} 话）
            </Button>
          </div>
        </section>
      ) : null}

      {!parsing && !preview && !(inputMode === "search" && (searching || searchResult)) ? (
        <section className="steps-card" aria-label="使用步骤">
          <div className="step-item">
            <span className="step-num">01</span>
            <div>
              <h3>解析作品</h3>
              <p>输入 JM 编号或作品链接，读取标题、封面与章节列表。</p>
            </div>
          </div>
          <div className="step-item">
            <span className="step-num">02</span>
            <div>
              <h3>挑选章节</h3>
              <p>选择整本或部分章节，并决定图片格式与导出方式。</p>
            </div>
          </div>
          <div className="step-item">
            <span className="step-num">03</span>
            <div>
              <h3>下载归档</h3>
              <p>在队列中查看实时进度，完成后一键打开保存目录。</p>
            </div>
          </div>
        </section>
      ) : null}

      {activeTask || recentTask ? (
        <section className="desk-task-block" aria-label="最近任务">
          <div className="desk-task-head">
            <div>
              <h2 className="section-title">最近任务</h2>
              <p className="section-sub">
                {activeTask ? "当前正在进行的下载任务" : "最近一次完成的下载任务"}
              </p>
            </div>
            <button type="button" className="text-btn" onClick={onGoQueue}>
              查看全部队列
            </button>
          </div>
          {activeTask ? (
            <ActiveTaskStrip task={activeTask} onCancel={onCancelTask} onGoQueue={onGoQueue} />
          ) : recentTask ? (
            <RecentTaskStrip
              task={recentTask}
              onOpenFolder={onOpenFolder}
              onOpenTask={onOpenTask}
              onRetry={onRetryTask}
              onGoQueue={onGoQueue}
            />
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function ActiveTaskStrip({
  task,
  onCancel,
  onGoQueue,
}: {
  task: DownloadTask;
  onCancel: (taskId: string) => void;
  onGoQueue: () => void;
}) {
  const progress = task.progress;
  const cancellable = isActiveStatus(task.status) && task.status !== "cancelling";
  return (
    <section className="card active-strip" aria-label="当前下载任务">
      <div className="active-strip-main">
        <div className="active-strip-head">
          <div>
            <p className="eyebrow">当前任务</p>
            <h3 className="active-title">{task.title}</h3>
          </div>
          <StatusBadge status={task.status} />
        </div>
        <ProgressBar value={progress.percent} size="md" label="当前任务进度" />
        <div className="active-strip-meta">
          <span className="meta-strong">{progress.message ?? STATUS_LABELS[task.status]}</span>
          <span>
            {progress.imagesTotal > 0
              ? `${progress.imagesDone} / ${progress.imagesTotal} 张`
              : "准备中"}
          </span>
          {progress.currentChapter ? (
            <span className="truncate">
              {progress.currentChapter}
              {progress.currentImage ? ` · ${progress.currentImage}` : ""}
            </span>
          ) : null}
          {progress.imagesPerSec > 0 ? <span>{progress.imagesPerSec.toFixed(1)} 张/秒</span> : null}
          {progress.etaSec !== null && progress.imagesTotal > 0 ? (
            <span>剩余 {formatEta(progress.etaSec)}</span>
          ) : null}
        </div>
      </div>
      <div className="active-strip-side">
        <div className="active-percent">{formatPercent(progress.percent)}</div>
        <div className="active-actions">
          <Button size="sm" variant="ghost" onClick={onGoQueue}>
            查看队列
          </Button>
          {cancellable ? (
            <Button
              size="sm"
              variant="danger"
              icon={<Stop size={16} />}
              onClick={() => onCancel(task.id)}
            >
              取消
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function RecentTaskStrip({
  task,
  onOpenFolder,
  onOpenTask,
  onRetry,
  onGoQueue,
}: {
  task: DownloadTask;
  onOpenFolder: (path: string) => void;
  onOpenTask: (task: DownloadTask) => void;
  onRetry: (taskId: string) => void;
  onGoQueue: () => void;
}) {
  const tone = statusTone(task.status);
  const canRetry = RETRYABLE.includes(task.status);
  return (
    <section className={cx("card recent-strip", `recent-${tone}`)} aria-label="最近任务">
      <span className="recent-icon" aria-hidden="true">
        {task.status === "completed" ? (
          <CheckCircle size={22} weight="fill" />
        ) : task.status === "completed_with_errors" || task.status === "interrupted" ? (
          <WarningCircle size={22} weight="fill" />
        ) : task.status === "cancelled" ? (
          <Info size={22} weight="fill" />
        ) : (
          <WarningCircle size={22} weight="fill" />
        )}
      </span>
      <div className="recent-copy">
        <div className="recent-head">
          <h3>{task.title}</h3>
          <StatusBadge status={task.status} />
        </div>
        <p className="recent-message">
          {task.error?.message ?? task.progress.message ?? STATUS_LABELS[task.status]}
        </p>
        {task.outputDir ? (
          <p className="recent-path">
            <Folder size={14} />
            <span title={task.outputDir}>{shortPath(task.outputDir, 64)}</span>
          </p>
        ) : null}
        {task.exportFiles.length > 0 ? (
          <div className="recent-exports">
            {task.exportFiles.map((file) => (
              <Badge key={file} tone="neutral">
                {fileName(file)}
              </Badge>
            ))}
          </div>
        ) : null}
      </div>
      <div className="recent-actions">
        {task.outputDir ? (
          isAndroid ? (
            <Button
              size="sm"
              variant="secondary"
              icon={<BookOpen size={16} />}
              onClick={() => onOpenTask(task)}
            >
              打开阅读
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              icon={<FolderOpen size={16} />}
              onClick={() => onOpenFolder(task.outputDir as string)}
            >
              打开文件夹
            </Button>
          )
        ) : null}
        {canRetry ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<ArrowClockwise size={16} />}
            onClick={() => onRetry(task.id)}
          >
            重试
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={onGoQueue}>
          任务队列
        </Button>
      </div>
    </section>
  );
}

function PreviewSkeleton() {
  return (
    <section className="card preview-card preview-skeleton" aria-label="正在解析漫画" aria-busy="true">
      <div className="preview-grid">
        <div className="skeleton-cover shimmer" />
        <div className="preview-main">
          <div className="skeleton-line shimmer" style={{ width: "32%", height: 20 }} />
          <div className="skeleton-line shimmer" style={{ width: "64%", height: 34, marginTop: 18 }} />
          <div className="skeleton-line shimmer" style={{ width: "44%", height: 16, marginTop: 14 }} />
          <div className="skeleton-line shimmer" style={{ width: "92%", height: 14, marginTop: 26 }} />
          <div className="skeleton-line shimmer" style={{ width: "78%", height: 14, marginTop: 10 }} />
          <div className="skeleton-chapters">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="skeleton-line shimmer" style={{ height: 42 }} />
            ))}
          </div>
        </div>
      </div>
      <p className="skeleton-caption">
        <BookOpen size={16} />
        正在读取作品信息与章节列表…
      </p>
    </section>
  );
}

const SEARCH_TAG_OPTIONS: Array<{ value: SearchMainTag; label: string }> = [
  { value: "site", label: "综合" },
  { value: "work", label: "作品" },
  { value: "author", label: "作者" },
  { value: "tag", label: "标签" },
];

function SearchResults({
  result,
  mainTag,
  selectingId,
  onMainTagChange,
  onSelect,
  onPage,
}: {
  result: AlbumSearchResult;
  mainTag: SearchMainTag;
  selectingId: string | null;
  onMainTagChange: (tag: SearchMainTag) => void;
  onSelect: (item: AlbumSearchItem) => void;
  onPage: (page: number) => void;
}) {
  const pageCount = Math.max(1, result.pageCount);
  return (
    <section className="card search-card" aria-label="搜索结果">
      <div className="search-head">
        <div className="search-head-copy">
          <p className="eyebrow">搜索结果</p>
          <h2 className="source-title">“{result.query}”</h2>
          <p className="section-sub">
            共找到 {result.total} 部作品 · 第 {result.page} / {pageCount} 页
          </p>
        </div>
        <SegmentedControl<SearchMainTag>
          value={mainTag}
          onChange={onMainTagChange}
          size="sm"
          ariaLabel="搜索范围"
          options={SEARCH_TAG_OPTIONS}
        />
      </div>

      {result.items.length === 0 ? (
        <EmptyState
          icon={<MagnifyingGlass size={30} />}
          title="没有找到相关作品"
          description="换一个关键词，或切换搜索范围（综合 / 作品 / 作者 / 标签）后再试。"
        />
      ) : (
        <div className="search-grid">
          {result.items.map((item) => (
            <article key={item.id} className="search-item">
              <div className="search-cover">
                <Cover src={item.coverDataUrl} title={item.title} size="sm" />
              </div>
              <div className="search-copy">
                <div className="search-title-row">
                  <h3 className="search-title" title={item.title}>
                    {item.title}
                  </h3>
                  <Badge tone="accent">JM{item.id}</Badge>
                </div>
                <p className="search-meta">
                  <User size={14} />
                  <span>{item.author || "未知作者"}</span>
                  {item.category ? (
                    <>
                      <span className="dot-sep">·</span>
                      <span>{item.category}</span>
                    </>
                  ) : null}
                </p>
                {item.tags.length > 0 ? (
                  <div className="search-tags">
                    {item.tags.slice(0, 4).map((tag) => (
                      <Badge key={tag} tone="neutral">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                ) : null}
                <div className="search-actions">
                  <Button
                    size="sm"
                    variant="primary"
                    loading={selectingId === item.id}
                    disabled={selectingId !== null && selectingId !== item.id}
                    onClick={() => onSelect(item)}
                  >
                    选择并解析
                  </Button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {result.pageCount > 1 ? (
        <div className="search-pager">
          <Button
            size="sm"
            variant="ghost"
            icon={<CaretLeft size={16} />}
            disabled={result.page <= 1}
            onClick={() => onPage(result.page - 1)}
          >
            上一页
          </Button>
          <span className="search-page-label">
            第 {result.page} / {pageCount} 页
          </span>
          <Button
            size="sm"
            variant="ghost"
            icon={<CaretRight size={16} />}
            disabled={result.page >= result.pageCount}
            onClick={() => onPage(result.page + 1)}
          >
            下一页
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function SearchSkeleton() {
  return (
    <section className="card search-card search-skeleton" aria-label="正在搜索漫画" aria-busy="true">
      <div className="search-head">
        <div className="search-head-copy">
          <div className="skeleton-line shimmer" style={{ width: 110, height: 12 }} />
          <div className="skeleton-line shimmer" style={{ width: 240, height: 26, marginTop: 12 }} />
        </div>
      </div>
      <div className="search-grid">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="search-item search-item-skeleton">
            <div className="skeleton-cover shimmer search-skeleton-cover" />
            <div className="search-copy">
              <div className="skeleton-line shimmer" style={{ width: "72%", height: 18 }} />
              <div className="skeleton-line shimmer" style={{ width: "42%", height: 13, marginTop: 10 }} />
              <div className="skeleton-line shimmer" style={{ width: "86%", height: 13, marginTop: 10 }} />
              <div className="skeleton-line shimmer" style={{ width: 92, height: 30, marginTop: 14 }} />
            </div>
          </div>
        ))}
      </div>
      <p className="skeleton-caption">
        <MagnifyingGlass size={16} />
        正在搜索匹配的漫画…
      </p>
    </section>
  );
}
