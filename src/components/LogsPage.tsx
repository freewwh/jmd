import { useEffect, useRef, useState } from "react";
import {
  ArrowClockwise,
  Check,
  Copy,
  Terminal,
  Trash,
} from "@phosphor-icons/react";

import type { EngineStatus } from "../lib/types";
import { PageHeader } from "./PageHeader";
import { Badge, Button, EmptyState } from "./ui";

export function LogsPage({
  logs,
  engine,
  resolvedTheme,
  onToggleTheme,
  onRefresh,
  onClear,
  onRestartEngine,
  restarting,
}: {
  logs: string[];
  engine: EngineStatus;
  resolvedTheme: "light" | "dark";
  onToggleTheme: () => void;
  onRefresh: () => void;
  onClear: () => void;
  onRestartEngine: () => void;
  restarting: boolean;
}) {
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!autoScroll || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [logs, autoScroll]);

  const handleCopy = async () => {
    if (!logs.length) return;
    try {
      await navigator.clipboard.writeText(logs.join("\n"));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="运行日志"
        description="查看下载引擎与任务运行信息。反馈问题时可以复制日志，但请先确认其中不含个人信息。"
        engine={engine}
        resolvedTheme={resolvedTheme}
        onToggleTheme={onToggleTheme}
        actions={
          <Button
            size="sm"
            variant="secondary"
            icon={<ArrowClockwise size={16} />}
            loading={restarting}
            onClick={onRestartEngine}
          >
            重启引擎
          </Button>
        }
      />

      <section className="card logs-card" aria-label="引擎运行日志">
        <div className="logs-toolbar">
          <div className="logs-toolbar-left">
            <Badge tone={engine.ready ? "success" : "danger"}>
              {engine.ready ? "引擎运行中" : "引擎未就绪"}
            </Badge>
            <span className="logs-count">{logs.length} 行</span>
            <label className="log-toggle">
              <input
                type="checkbox"
                checked={autoScroll}
                onChange={(event) => setAutoScroll(event.target.checked)}
              />
              <span>自动滚动</span>
            </label>
          </div>
          <div className="logs-toolbar-right">
            <Button
              size="sm"
              variant="ghost"
              icon={<ArrowClockwise size={16} />}
              onClick={onRefresh}
            >
              刷新
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={copied ? <Check size={16} /> : <Copy size={16} />}
              onClick={handleCopy}
              disabled={!logs.length}
            >
              {copied ? "已复制" : "复制"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash size={16} />}
              onClick={onClear}
              disabled={!logs.length}
            >
              清空
            </Button>
          </div>
        </div>

        {logs.length === 0 ? (
          <EmptyState
            icon={<Terminal size={30} />}
            title="暂无日志"
            description="解析漫画或开始下载后，引擎输出会显示在这里。"
          />
        ) : (
          <div className="log-view" ref={scrollRef} tabIndex={0} aria-label="日志内容">
            <ol className="log-lines">
              {logs.map((line, index) => (
                <li key={`${index}-${line.slice(0, 24)}`} className="log-line">
                  <span className="log-index" aria-hidden="true">
                    {String(index + 1).padStart(3, "0")}
                  </span>
                  <code>{line}</code>
                </li>
              ))}
            </ol>
          </div>
        )}
      </section>
    </div>
  );
}
