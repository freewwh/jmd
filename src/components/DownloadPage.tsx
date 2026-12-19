import { useEffect, useMemo, useState } from "react";
import {
  ArrowClockwise,
  BookOpen,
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
  ApiError,
  AppSettings,
  CreateTaskPayload,
  DownloadTask,
  EngineStatus,
  ImageFormat,
  TaskOptions,
} from "../lib/types";
import {
  STATUS_LABELS,
  cx,
  fileName,
  formatEta,
  formatPercent,
  isActiveStatus,
  shortPath,
  statusTone,
} from "../lib/format";
import { pickFolder } from "../lib/api";
import {
  Badge,
  Button,
  Cover,
  Field,
  ProgressBar,
  SegmentedControl,
  StatusBadge,
  Switch,
} from "./ui";

const RETRYABLE = ["failed", "cancelled", "interrupted", "completed_with_errors"];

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
  onCreateTask,
  onCancelTask,
  onRetryTask,
  onOpenFolder,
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
  onCreateTask: (payload: CreateTaskPayload) => Promise<void>;
  onCancelTask: (taskId: string) => void;
  onRetryTask: (taskId: string) => void;
  onOpenFolder: (path: string) => void;
  onGoQueue: () => void;
  onGoSettings: () => void;
}) {
  const [downloadDir, setDownloadDir] = useState(settings.defaultDownloadDir);
  const [imageFormat, setImageFormat] = useState<ImageFormat>(settings.imageFormat);
  const [exportPdf, setExportPdf] = useState(settings.exportPdf);
  const [exportZip, setExportZip] = useState(settings.exportZip);
  const [keepOriginals, setKeepOriginals] = useState(settings.keepOriginals);
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    setDownloadDir(settings.defaultDownloadDir);
    setImageFormat(settings.imageFormat);
    setExportPdf(settings.exportPdf);
    setExportZip(settings.exportZip);
    setKeepOriginals(settings.keepOriginals);
  }, [settings]);

  const selectedCount = useMemo(() => {
    if (!preview) return 0;
    return preview.chapters.reduce((count, chapter) => count + (selected.has(chapter.id) ? 1 : 0), 0);
  }, [preview, selected]);

  const allSelected = preview ? selectedCount === preview.chapters.length && preview.chapters.length > 0 : false;
  const exportCount = Number(exportPdf) + Number(exportZip);
  const effectiveKeepOriginals = exportCount === 1 ? keepOriginals : true;
  const keepOriginalDescription =
    exportCount === 0
      ? "选择 ZIP 或 PDF 后，可决定是否保留原始图片"
      : exportCount > 1
        ? "同时导出多种格式时会自动保留原图"
        : keepOriginals
          ? "导出完成后保留章节图片"
          : "导出成功后删除本次已打包的图片";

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
            <h2 className="source-title">输入漫画编号或作品链接</h2>
          </div>
          <span className="source-tip">支持数字编号、JM 前缀与作品链接</span>
        </div>
        <div className="source-row">
          <div className={cx("source-input-wrap", parseError && "has-error")}>
            <LinkSimple size={20} aria-hidden="true" />
            <input
              id="source-input"
              type="text"
              value={input}
              onChange={(event) => onInputChange(event.target.value)}
              placeholder="例如 350234 或 https://…/album/350234/"
              autoComplete="off"
              spellCheck={false}
              aria-label="漫画编号或作品链接"
              aria-invalid={Boolean(parseError)}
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
            loading={parsing}
            icon={<MagnifyingGlass size={20} />}
            disabled={!input.trim() || !engine.ready}
          >
            解析漫画
          </Button>
        </div>
        {parseError ? (
          <div className="inline-error" role="alert">
            <WarningCircle size={18} />
            <div>
              <p>{parseError.message}</p>
              {parseError.detail ? (
                <details>
                  <summary>技术细节</summary>
                  <code>{parseError.detail}</code>
                </details>
              ) : null}
            </div>
          </div>
        ) : (
          <p className="source-help" id="source-help">
            {engine.ready
              ? "粘贴作品链接或直接输入数字编号，按 Enter 即可解析。解析只读取公开信息，不会自动下载。"
              : "下载引擎尚未就绪，请先在左下角重启引擎，或前往“运行日志”查看原因。"}
          </p>
        )}
      </form>

      {activeTask ? (
        <ActiveTaskStrip
          task={activeTask}
          onCancel={onCancelTask}
          onGoQueue={onGoQueue}
        />
      ) : recentTask ? (
        <RecentTaskStrip
          task={recentTask}
          onOpenFolder={onOpenFolder}
          onRetry={onRetryTask}
          onGoQueue={onGoQueue}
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
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          <div className="options-section">
            <div className="options-head">
              <div>
                <h3 className="section-title">下载设置</h3>
                <p className="section-sub">本次任务生效；默认值可在设置中修改</p>
              </div>
              <button type="button" className="text-btn" onClick={onGoSettings}>
                更多设置
              </button>
            </div>
            <div className="options-grid">
              <Field label="保存目录" htmlFor="download-dir" className="span-2">
                <div className="path-input">
                  <Folder size={17} aria-hidden="true" />
                  <input
                    id="download-dir"
                    type="text"
                    value={downloadDir}
                    onChange={(event) => setDownloadDir(event.target.value)}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="选择或输入保存目录"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<FolderOpen size={16} />}
                    loading={picking}
                    onClick={handlePickFolder}
                  >
                    选择
                  </Button>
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

              <Field label="附加导出" hint="导出文件保存在保存目录根部">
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
                      <small>整本打包</small>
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
                      <small>整本合并</small>
                    </span>
                  </label>
                </div>
              </Field>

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
            {localError ? (
              <p className="form-error" role="alert">
                <WarningCircle size={16} />
                {localError}
              </p>
            ) : null}
          </div>

          <div className="preview-footer">
            <p className="preview-footer-hint">
              任务会加入队列并依次下载；重试时会跳过已存在的图片。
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

      {!parsing && !preview ? (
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
  onRetry,
  onGoQueue,
}: {
  task: DownloadTask;
  onOpenFolder: (path: string) => void;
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
          <Button
            size="sm"
            variant="secondary"
            icon={<FolderOpen size={16} />}
            onClick={() => onOpenFolder(task.outputDir as string)}
          >
            打开文件夹
          </Button>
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
