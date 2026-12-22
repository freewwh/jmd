import {
  ArrowClockwise,
  BookOpen,
  DownloadSimple,
  FolderOpen,
  Stop,
  Trash,
} from "@phosphor-icons/react";

import type { DownloadTask, EngineStatus, PageKey } from "../lib/types";
import { isAndroid } from "../lib/platform";
import {
  STATUS_LABELS,
  cx,
  fileName,
  formatDuration,
  formatEta,
  formatPercent,
  formatTime,
  isActiveStatus,
  orderTasks,
  shortPath,
  statusTone,
} from "../lib/format";
import { PageHeader } from "./PageHeader";
import { Badge, Button, EmptyState, IconButton, ProgressBar, StatusBadge } from "./ui";

const RETRYABLE = ["failed", "cancelled", "interrupted", "completed_with_errors"];
const FORMAT_LABELS: Record<string, string> = { original: "原图", jpg: "JPG", png: "PNG" };

export function QueuePage({
  tasks,
  engine,
  resolvedTheme,
  onToggleTheme,
  onCancel,
  onRetry,
  onRemove,
  onOpenFolder,
  onOpenTask,
  onNavigate,
}: {
  tasks: DownloadTask[];
  engine: EngineStatus;
  resolvedTheme: "light" | "dark";
  onToggleTheme: () => void;
  onCancel: (taskId: string) => void;
  onRetry: (taskId: string) => void;
  onRemove: (taskId: string) => void;
  onOpenFolder: (path: string) => void;
  onOpenTask: (task: DownloadTask) => void;
  onNavigate: (page: PageKey) => void;
}) {
  const ordered = orderTasks(tasks);
  const active = tasks.filter((task) => isActiveStatus(task.status)).length;
  const queued = tasks.filter((task) => task.status === "queued").length;
  const finished = tasks.filter((task) => ["completed", "completed_with_errors"].includes(task.status)).length;
  const attention = tasks.filter((task) => ["failed", "interrupted", "cancelled"].includes(task.status)).length;

  return (
    <div className="page-stack">
      <PageHeader
        title="任务队列"
        description="同时只下载一本作品；已完成的任务会保留记录，方便再次打开目录或重试。"
        engine={engine}
        resolvedTheme={resolvedTheme}
        onToggleTheme={onToggleTheme}
        actions={
          <Button
            size="sm"
            variant="secondary"
            icon={<DownloadSimple size={16} />}
            onClick={() => onNavigate("desk")}
          >
            新建下载
          </Button>
        }
      />

      <section className="stat-strip" aria-label="任务统计">
        <div className="stat-item">
          <span className="stat-label">进行中</span>
          <strong className="stat-value">{active}</strong>
        </div>
        <div className="stat-item">
          <span className="stat-label">排队中</span>
          <strong className="stat-value">{queued}</strong>
        </div>
        <div className="stat-item">
          <span className="stat-label">已完成</span>
          <strong className="stat-value">{finished}</strong>
        </div>
        <div className="stat-item">
          <span className="stat-label">需要处理</span>
          <strong className="stat-value">{attention}</strong>
        </div>
      </section>

      {ordered.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<BookOpen size={30} />}
            title="队列还是空的"
            description="前往下载台输入漫画编号或链接，解析后即可创建第一个下载任务。"
            action={
              <Button
                variant="primary"
                icon={<DownloadSimple size={18} />}
                onClick={() => onNavigate("desk")}
              >
                去下载台
              </Button>
            }
          />
        </div>
      ) : (
        <div className="task-list">
          {ordered.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              onCancel={onCancel}
              onRetry={onRetry}
              onRemove={onRemove}
              onOpenFolder={onOpenFolder}
              onOpenTask={onOpenTask}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function TaskCard({
  task,
  onCancel,
  onRetry,
  onRemove,
  onOpenFolder,
  onOpenTask,
}: {
  task: DownloadTask;
  onCancel: (taskId: string) => void;
  onRetry: (taskId: string) => void;
  onRemove: (taskId: string) => void;
  onOpenFolder: (path: string) => void;
  onOpenTask: (task: DownloadTask) => void;
}) {
  const progress = task.progress;
  const active = isActiveStatus(task.status);
  const tone = statusTone(task.status);
  const progressTone =
    tone === "success" ? "success" : tone === "warning" ? "warning" : tone === "danger" ? "danger" : "accent";
  const canRetry = RETRYABLE.includes(task.status);
  const canCancel = task.status === "queued" || (active && task.status !== "cancelling");
  const showProgress = active || task.status === "queued" || task.status === "completed" || task.status === "completed_with_errors";
  const duration =
    task.startedAt && task.finishedAt ? (task.finishedAt - task.startedAt) / 1000 : null;

  return (
    <article className={cx("card task-card", `task-tone-${tone}`)}>
      <div className="task-card-top">
        <div className="task-ident">
          <div className="task-title-row">
            <h3 className="task-title">{task.title}</h3>
            <Badge tone="neutral">JM{task.albumId}</Badge>
          </div>
          <p className="task-sub">
            <span>{formatTime(task.createdAt)}</span>
            <span className="dot-sep">·</span>
            <span>{task.selectedChapters.length} 话</span>
            <span className="dot-sep">·</span>
            <span>{FORMAT_LABELS[task.options.imageFormat] ?? task.options.imageFormat}</span>
            {task.options.exportZip ? (
              <>
                <span className="dot-sep">·</span>
                <span>ZIP</span>
              </>
            ) : null}
            {task.options.exportPdf ? (
              <>
                <span className="dot-sep">·</span>
                <span>{task.options.pdfLayout === "seamless" ? "PDF（无缝长页）" : "PDF"}</span>
              </>
            ) : null}
            {task.options.exportEpub ? (
              <>
                <span className="dot-sep">·</span>
                <span>EPUB</span>
              </>
            ) : null}
            {duration !== null && !active ? (
              <>
                <span className="dot-sep">·</span>
                <span>耗时 {formatDuration(duration)}</span>
              </>
            ) : null}
          </p>
        </div>
        <div className="task-status-col">
          <StatusBadge status={task.status} />
          {active ? <span className="task-percent">{formatPercent(progress.percent)}</span> : null}
        </div>
      </div>

      {showProgress ? (
        <div className="task-progress">
          <ProgressBar
            value={task.status === "queued" ? 0 : progress.percent}
            size="sm"
            tone={progressTone}
            label={`${task.title} 下载进度`}
          />
          <div className="task-progress-meta">
            <span className="meta-strong">
              {progress.message ?? STATUS_LABELS[task.status]}
            </span>
            {task.status !== "queued" ? (
              <span>
                {progress.imagesTotal > 0
                  ? `${progress.imagesDone} / ${progress.imagesTotal} 张`
                  : "准备中"}
              </span>
            ) : null}
            {progress.currentChapter && active ? (
              <span className="truncate">
                {progress.currentChapter}
                {progress.currentImage ? ` · ${progress.currentImage}` : ""}
              </span>
            ) : null}
            {active && progress.imagesPerSec > 0 ? (
              <span>{progress.imagesPerSec.toFixed(1)} 张/秒</span>
            ) : null}
            {active && progress.etaSec !== null && progress.imagesTotal > 0 ? (
              <span>剩余 {formatEta(progress.etaSec)}</span>
            ) : null}
          </div>
        </div>
      ) : null}

      {task.error ? (
        <div className="inline-error task-error" role="alert">
          <div>
            <p>{task.error.message}</p>
            {task.error.detail ? (
              <details>
                <summary>技术细节</summary>
                <code>{task.error.detail}</code>
              </details>
            ) : null}
          </div>
        </div>
      ) : null}

      {task.outputDir ? (
        <div className="task-output">
          <p className="task-output-path">
            <FolderOpen size={16} />
            <span title={task.outputDir}>{shortPath(task.outputDir, 72)}</span>
          </p>
          {task.exportFiles.length > 0 ? (
            <div className="task-export-files">
              {task.exportFiles.map((file) => (
                <Badge key={file} tone="neutral">
                  {fileName(file)}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="task-actions">
        <div className="task-actions-left">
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
        </div>
        <div className="task-actions-right">
          {canCancel ? (
            <Button
              size="sm"
              variant="danger"
              icon={<Stop size={16} />}
              onClick={() => onCancel(task.id)}
            >
              取消
            </Button>
          ) : null}
          {!active ? (
            <IconButton
              label="移除任务记录"
              variant="ghost"
              onClick={() => onRemove(task.id)}
            >
              <Trash size={18} />
            </IconButton>
          ) : null}
        </div>
      </div>
    </article>
  );
}
