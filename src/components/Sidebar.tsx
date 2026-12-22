import {
  ArrowClockwise,
  Books,
  DownloadSimple,
  ListChecks,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
} from "@phosphor-icons/react";

import type { EngineStatus, PageKey } from "../lib/types";
import { cx } from "../lib/format";

const NAV_ITEMS: Array<{
  key: PageKey;
  label: string;
  short: string;
  hint: string;
  icon: typeof DownloadSimple;
}> = [
  { key: "desk", label: "下载台", short: "下载", hint: "解析与下载", icon: DownloadSimple },
  { key: "library", label: "书架", short: "书架", hint: "阅读与清理", icon: Books },
  { key: "queue", label: "任务队列", short: "队列", hint: "进度与历史", icon: ListChecks },
  { key: "settings", label: "设置", short: "设置", hint: "引擎与偏好", icon: SlidersHorizontal },
  { key: "logs", label: "运行日志", short: "日志", hint: "诊断信息", icon: Terminal },
];

export function Sidebar({
  page,
  onNavigate,
  engine,
  activeCount,
  queuedCount,
  hasUpdate,
  onRestartEngine,
  restarting,
}: {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  engine: EngineStatus;
  activeCount: number;
  queuedCount: number;
  hasUpdate: boolean;
  onRestartEngine: () => void;
  restarting: boolean;
}) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 40 40" width="40" height="40" role="presentation">
            <rect width="40" height="40" rx="11" fill="var(--color-primary)" />
            <path
              d="M11 10.5h13.2c2.1 0 3.8 1.7 3.8 3.8v15.2H14.8c-2.1 0-3.8-1.7-3.8-3.8V10.5Z"
              fill="var(--color-on-primary)"
              opacity="0.96"
            />
            <path
              d="M14.8 10.5v19"
              stroke="var(--color-primary)"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
            <path
              d="M19.5 15.2h5.2M19.5 19h3.8"
              stroke="var(--color-primary)"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
            <path
              d="M28 10.5v7.2l-2.6-1.6-2.6 1.6v-7.2"
              fill="var(--color-primary)"
              stroke="var(--color-on-primary)"
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <div className="brand-copy">
          <span className="brand-name">JMComic Desk</span>
          <span className="brand-sub">漫画下载台</span>
        </div>
      </div>

      <nav className="nav" aria-label="主导航">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = page === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={cx("nav-item", active && "is-active")}
              aria-current={active ? "page" : undefined}
              onClick={() => onNavigate(item.key)}
            >
              <span className="nav-icon">
                <Icon size={20} weight="regular" />
              </span>
              <span className="nav-copy">
                <span className="nav-label nav-label-full">{item.label}</span>
                <span className="nav-label nav-label-short">{item.short}</span>
                <span className="nav-hint">{item.hint}</span>
              </span>
              {item.key === "queue" && activeCount + queuedCount > 0 ? (
                <span className="nav-count" aria-label={`${activeCount + queuedCount} 个任务`}>
                  {activeCount + queuedCount}
                </span>
              ) : null}
              {item.key === "settings" && hasUpdate ? (
                <span className="nav-dot" role="status" aria-label="有可用更新" title="有可用更新" />
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="sidebar-footer">
        <div className={cx("engine-card", engine.ready ? "is-ready" : "is-down")}>
          <div className="engine-card-top">
            <span className="status-dot" aria-hidden="true" />
            <span className="engine-card-title">{engine.ready ? "引擎就绪" : "引擎未就绪"}</span>
            {engine.health?.mock ? <span className="engine-card-tag">演示</span> : null}
          </div>
          <p className="engine-card-meta">
            {engine.ready && engine.health
              ? `jmcomic ${engine.health.jmcomicVersion}`
              : engine.error ?? "正在连接下载引擎…"}
          </p>
          {!engine.ready ? (
            <button
              type="button"
              className="engine-restart"
              onClick={onRestartEngine}
              disabled={restarting}
            >
              <ArrowClockwise size={14} className={restarting ? "spin" : undefined} />
              <span>{restarting ? "重启中…" : "重启引擎"}</span>
            </button>
          ) : null}
        </div>
        <p className="sidebar-note">
          <ShieldCheck size={15} aria-hidden="true" />
          <span>仅用于合法授权内容</span>
        </p>
      </div>
    </aside>
  );
}
