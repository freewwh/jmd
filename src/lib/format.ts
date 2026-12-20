import type { ApiError, DownloadTask, TaskStatus, ToastKind } from "./types";

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

const ACTIVE_STATUSES: TaskStatus[] = ["resolving", "downloading", "exporting", "cancelling"];

export function isActiveStatus(status: TaskStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

export function isTerminalStatus(status: TaskStatus): boolean {
  return ["completed", "completed_with_errors", "failed", "cancelled", "interrupted"].includes(status);
}

export const STATUS_LABELS: Record<TaskStatus, string> = {
  queued: "排队中",
  resolving: "解析中",
  downloading: "下载中",
  exporting: "导出中",
  cancelling: "取消中",
  completed: "已完成",
  completed_with_errors: "部分完成",
  failed: "失败",
  cancelled: "已取消",
  interrupted: "已中断",
};

export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "accent";

export function statusTone(status: TaskStatus): Tone {
  switch (status) {
    case "completed":
      return "success";
    case "completed_with_errors":
    case "interrupted":
    case "cancelling":
      return "warning";
    case "failed":
      return "danger";
    case "resolving":
    case "downloading":
    case "exporting":
      return "accent";
    case "queued":
      return "info";
    default:
      return "neutral";
  }
}

export function toastToneForTask(status: TaskStatus): ToastKind {
  if (status === "completed") return "success";
  if (status === "completed_with_errors" || status === "cancelled") return "info";
  return "error";
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "0%";
  return `${Math.round(Math.max(0, Math.min(100, value)))}%`;
}

export function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  if (seconds <= 1) return "不到 1 秒";
  if (seconds < 60) return `约 ${Math.round(seconds)} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest > 0 ? `约 ${minutes} 分 ${rest} 秒` : `约 ${minutes} 分钟`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes} 分 ${rest} 秒`;
}

export function formatTime(timestamp: number | null | undefined): string {
  if (!timestamp) return "—";
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const time = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return `今天 ${time}`;
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${time}`;
}

export function shortPath(path: string, maxLength = 52): string {
  if (path.length <= maxLength) return path;
  const tailLength = Math.max(12, maxLength - 12);
  return `…${path.slice(-tailLength)}`;
}

export function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function dirName(path: string): string {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return index > 0 ? path.slice(0, index) : path;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** exponent;
  return `${value >= 100 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${units[exponent]}`;
}

/** True when the input should be treated as an album id / link instead of a title search. */
export function isAlbumReference(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  if (/\/album\/\d+/i.test(value) || /\/photo\/\d+/i.test(value)) return true;
  if (/^(?:jm)?[\s\-_#]*\d+$/i.test(value)) return true;
  if (/^作品\s*\d+$/i.test(value)) return true;
  return false;
}

export function toApiError(error: unknown): ApiError {
  if (typeof error === "string") {
    return { code: "ERROR", message: error };
  }
  if (error && typeof error === "object") {
    const candidate = error as Partial<ApiError> & { message?: string };
    if (typeof candidate.message === "string") {
      return {
        code: typeof candidate.code === "string" ? candidate.code : "ERROR",
        message: candidate.message,
        detail: typeof candidate.detail === "string" ? candidate.detail : null,
      };
    }
  }
  return { code: "ERROR", message: "发生了未知错误，请稍后重试。" };
}

export function errorMessage(error: unknown): string {
  return toApiError(error).message;
}

export function clamp(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum;
  return Math.max(minimum, Math.min(maximum, Math.round(value)));
}

export function orderTasks(tasks: DownloadTask[]): DownloadTask[] {
  const priority = (task: DownloadTask): number => {
    if (isActiveStatus(task.status)) return 0;
    if (task.status === "queued") return 1;
    return 2;
  };
  return [...tasks].sort((a, b) => {
    const diff = priority(a) - priority(b);
    if (diff !== 0) return diff;
    if (priority(a) === 2) return b.createdAt - a.createdAt;
    return a.createdAt - b.createdAt;
  });
}

export function selectedPagesEstimate(
  totalPages: number,
  totalChapters: number,
  selectedCount: number,
): number {
  if (totalChapters <= 0 || selectedCount <= 0) return 0;
  if (selectedCount === totalChapters) return totalPages;
  return 0;
}
