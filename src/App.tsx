import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { CircleNotch, WarningCircle } from "@phosphor-icons/react";

import * as api from "./lib/api";
import { registerBackHandler } from "./lib/platform";
import { useUpdater } from "./lib/useUpdater";
import type {
  AlbumPreview,
  AlbumSearchItem,
  AlbumSearchResult,
  ApiError,
  AppSettings,
  CreateTaskPayload,
  DownloadTask,
  EngineStatus,
  PageKey,
  SearchMainTag,
  TaskStatus,
  ToastItem,
  ToastKind,
} from "./lib/types";
import {
  errorMessage,
  isActiveStatus,
  isAlbumReference,
  isTerminalStatus,
  orderTasks,
  toApiError,
} from "./lib/format";
import { Sidebar } from "./components/Sidebar";
import { PageHeader } from "./components/PageHeader";
import { DownloadPage } from "./components/DownloadPage";
import { LibraryPage } from "./components/LibraryPage";
import { QueuePage } from "./components/QueuePage";
import { SettingsPage } from "./components/SettingsPage";
import { LogsPage } from "./components/LogsPage";
import { NoticeModal } from "./components/NoticeModal";
import { Button, ToastStack } from "./components/ui";

function mergeTask(tasks: DownloadTask[], task: DownloadTask): DownloadTask[] {
  const index = tasks.findIndex((item) => item.id === task.id);
  if (index === -1) return [...tasks, task];
  const next = [...tasks];
  next[index] = task;
  return next;
}

export default function App() {
  const [page, setPage] = useState<PageKey>("desk");
  const [pendingReadAlbumId, setPendingReadAlbumId] = useState<string | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [engine, setEngine] = useState<EngineStatus>({ ready: false, health: null, error: null });
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const [logs, setLogs] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<ApiError | null>(null);
  const [preview, setPreview] = useState<AlbumPreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<ApiError | null>(null);
  const [searchResult, setSearchResult] = useState<AlbumSearchResult | null>(null);
  const [searchMainTag, setSearchMainTag] = useState<SearchMainTag>("site");
  const [selectingSearchId, setSelectingSearchId] = useState<string | null>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [systemDark, setSystemDark] = useState(false);

  const toastIdRef = useRef(0);
  const previousStatusRef = useRef<Map<string, TaskStatus>>(new Map());

  useEffect(() => {
    return registerBackHandler(() => {
      // The first-run notice is mandatory, so back does not dismiss it.
      if (noticeOpen) return true;
      if (page !== "desk") {
        setPage("desk");
        return true;
      }
      return false;
    });
  }, [noticeOpen, page]);

  const pushToast = useCallback((kind: ToastKind, title: string, message?: string) => {
    toastIdRef.current += 1;
    const id = toastIdRef.current;
    setToasts((previous) => [...previous.slice(-3), { id, kind, title, message }]);
    window.setTimeout(() => {
      setToasts((previous) => previous.filter((toast) => toast.id !== id));
    }, 4800);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const handleTaskEvent = useCallback(
    (task: DownloadTask) => {
      const previous = previousStatusRef.current.get(task.id);
      previousStatusRef.current.set(task.id, task.status);
      if (previous && isActiveStatus(previous) && isTerminalStatus(task.status)) {
        if (task.status === "completed") {
          const skipped = task.progress.skippedImages ?? 0;
          pushToast(
            "success",
            "下载完成",
            skipped > 0
              ? `《${task.title}》已保存，跳过 ${skipped} 张已存在的图片，可在书架中阅读`
              : `《${task.title}》已保存到本地，可在书架中阅读`,
          );
        } else if (task.status === "completed_with_errors") {
          pushToast(
            "info",
            "下载完成，但有部分失败",
            task.error?.message ?? "可以在任务队列中查看并重试。",
          );
        } else if (task.status === "cancelled") {
          pushToast("info", "任务已取消", task.title);
        } else {
          pushToast(
            "error",
            "下载失败",
            task.error?.message ?? task.progress.message ?? "请查看运行日志。",
          );
        }
      }
      setTasks((previousTasks) => mergeTask(previousTasks, task));
    },
    [pushToast],
  );

  useEffect(() => {
    let cancelled = false;
    let unlisteners: UnlistenFn[] = [];

    const init = async () => {
      try {
        const payload = await api.bootstrap();
        if (cancelled) return;
        setEngine(payload.engine);
        setSettings(payload.settings);
        setTasks(payload.tasks);
        setLogs(payload.logs);
        previousStatusRef.current = new Map(payload.tasks.map((task) => [task.id, task.status]));
        if (!payload.settings.acceptedNotice) setNoticeOpen(true);

        const unsubscribers = await Promise.all([
          api.subscribeTasks(handleTaskEvent),
          api.subscribeLogs((line) => setLogs((previous) => [...previous.slice(-499), line])),
          api.subscribeEngine((status) => setEngine(status)),
        ]);
        if (cancelled) {
          unsubscribers.forEach((unsubscribe) => unsubscribe());
          return;
        }
        unlisteners = unsubscribers;
        const synced = await api.listTasks();
        if (!cancelled) setTasks(synced);
        setBootError(null);
      } catch (error) {
        if (!cancelled) setBootError(errorMessage(error));
      } finally {
        if (!cancelled) setBooting(false);
      }
    };

    void init();
    return () => {
      cancelled = true;
      unlisteners.forEach((unsubscribe) => unsubscribe());
    };
  }, [handleTaskEvent]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const themeMode = settings?.theme ?? "system";
  const resolvedTheme: "light" | "dark" =
    themeMode === "dark" || (themeMode === "system" && systemDark) ? "dark" : "light";

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
  }, [resolvedTheme]);

  const activeTask = useMemo(() => tasks.find((task) => isActiveStatus(task.status)) ?? null, [tasks]);
  const recentTask = useMemo(() => {
    return (
      tasks
        .filter((task) => isTerminalStatus(task.status))
        .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
    );
  }, [tasks]);
  const activeCount = tasks.filter((task) => isActiveStatus(task.status)).length;
  const queuedCount = tasks.filter((task) => task.status === "queued").length;
  const hasActiveTasks = activeCount + queuedCount > 0;

  const updater = useUpdater({
    ready: !booting && !bootError && Boolean(settings),
    noticeAccepted: Boolean(settings?.acceptedNotice),
    hasActiveTasks,
    pushToast,
  });

  const handleInputChange = (value: string) => {
    setInput(value);
    if (parseError) setParseError(null);
    if (searchError) setSearchError(null);
    if (searchResult) setSearchResult(null);
    if (preview) {
      setPreview(null);
      setSelected(new Set());
    }
  };

  const loadPreview = async (value: string) => {
    setParsing(true);
    setParseError(null);
    try {
      const album = await api.previewAlbum(value);
      setPreview(album);
      setSelected(new Set(album.chapters.map((chapter) => chapter.id)));
    } catch (error) {
      setParseError(toApiError(error));
      setPreview(null);
      setSelected(new Set());
    } finally {
      setParsing(false);
    }
  };

  const runSearch = async (query: string, page: number, tag: SearchMainTag) => {
    setSearching(true);
    setSearchError(null);
    setPreview(null);
    setSelected(new Set());
    try {
      const result = await api.searchAlbums(query, page, tag);
      setSearchResult(result);
    } catch (error) {
      setSearchError(toApiError(error));
      setSearchResult(null);
    } finally {
      setSearching(false);
    }
  };

  const handleParse = async () => {
    const value = input.trim();
    if (!value || parsing || searching) return;
    if (isAlbumReference(value)) {
      setSearchError(null);
      setSearchResult(null);
      await loadPreview(value);
      return;
    }
    await runSearch(value, 1, searchMainTag);
  };

  const handleSearchPage = (page: number) => {
    const value = input.trim();
    if (!value || searching) return;
    void runSearch(value, page, searchMainTag);
  };

  const handleSearchMainTagChange = (tag: SearchMainTag) => {
    setSearchMainTag(tag);
    const value = input.trim();
    if (value && !isAlbumReference(value) && searchResult) {
      void runSearch(value, 1, tag);
    }
  };

  const handleSelectSearchItem = async (item: AlbumSearchItem) => {
    if (parsing || selectingSearchId) return;
    setSelectingSearchId(item.id);
    try {
      await loadPreview(item.id);
    } finally {
      setSelectingSearchId(null);
    }
  };

  const handleBackToSearch = () => {
    setPreview(null);
    setSelected(new Set());
    setParseError(null);
  };

  const handleCreateTask = async (payload: CreateTaskPayload) => {
    try {
      const task = await api.createTask(payload);
      previousStatusRef.current.set(task.id, task.status);
      setTasks((previous) => mergeTask(previous, task));
      pushToast("success", "已加入下载队列", `《${payload.title}》· ${payload.selectedChapters.length} 话`);
    } catch (error) {
      pushToast("error", "无法创建下载任务", errorMessage(error));
    }
  };

  const handleCancelTask = async (taskId: string) => {
    try {
      const task = await api.cancelTask(taskId);
      setTasks((previous) => mergeTask(previous, task));
      if (task.status === "cancelled") {
        pushToast("info", "任务已取消", task.title);
      } else {
        pushToast("info", "正在取消下载", task.title);
      }
    } catch (error) {
      pushToast("error", "取消失败", errorMessage(error));
    }
  };

  const handleRetryTask = async (taskId: string) => {
    try {
      const task = await api.retryTask(taskId);
      previousStatusRef.current.set(task.id, task.status);
      setTasks((previous) => mergeTask(previous, task));
      pushToast("info", "已重新加入队列", task.title);
    } catch (error) {
      pushToast("error", "重试失败", errorMessage(error));
    }
  };

  const handleRemoveTask = async (taskId: string) => {
    try {
      const remaining = await api.removeTask(taskId);
      setTasks(remaining);
    } catch (error) {
      pushToast("error", "无法移除任务", errorMessage(error));
    }
  };

  const handleOpenFolder = async (path: string) => {
    try {
      await api.openFolder(path);
    } catch (error) {
      pushToast("error", "无法打开文件夹", errorMessage(error));
    }
  };

  const handleOpenFile = async (path: string) => {
    try {
      await api.openFile(path);
    } catch (error) {
      pushToast("error", "无法打开文件", errorMessage(error));
    }
  };

  const handleOpenTask = (task: DownloadTask) => {
    // Android has no folder browser, and handing the first image to the
    // gallery is confusing; open the downloaded album in the built-in reader.
    setPendingReadAlbumId(task.albumId);
    setPage("library");
  };

  const handleRestartEngine = async () => {
    setRestarting(true);
    try {
      const status = await api.restartEngine();
      setEngine(status);
      if (status.ready) {
        pushToast(
          "success",
          "下载引擎已重启",
          status.health ? `jmcomic ${status.health.jmcomicVersion}` : undefined,
        );
      } else {
        pushToast("error", "下载引擎重启失败", status.error ?? undefined);
      }
    } catch (error) {
      pushToast("error", "下载引擎重启失败", errorMessage(error));
    } finally {
      setRestarting(false);
    }
  };

  const handleSaveSettings = async (draft: AppSettings): Promise<AppSettings> => {
    const saved = await api.saveSettings(draft);
    setSettings(saved);
    pushToast("success", "设置已保存");
    return saved;
  };

  const handleToggleTheme = async () => {
    if (!settings) return;
    const nextTheme: AppSettings["theme"] = resolvedTheme === "dark" ? "light" : "dark";
    try {
      const saved = await api.saveSettings({ ...settings, theme: nextTheme });
      setSettings(saved);
    } catch (error) {
      pushToast("error", "切换主题失败", errorMessage(error));
    }
  };

  const handleAcceptNotice = async () => {
    if (!settings) return;
    try {
      const saved = await api.saveSettings({ ...settings, acceptedNotice: true });
      setSettings(saved);
      setNoticeOpen(false);
    } catch (error) {
      pushToast("error", "无法保存设置", errorMessage(error));
    }
  };

  const handleRefreshLogs = async () => {
    try {
      setLogs(await api.getLogs());
    } catch (error) {
      pushToast("error", "刷新日志失败", errorMessage(error));
    }
  };

  const handleClearLogs = async () => {
    try {
      await api.clearLogs();
      setLogs([]);
    } catch (error) {
      pushToast("error", "清空日志失败", errorMessage(error));
    }
  };

  if (booting) {
    return (
      <div className="boot-screen">
        <div className="boot-card">
          <p className="eyebrow">JMComic Desk</p>
          <h1 className="boot-title">漫画下载台</h1>
          <p className="boot-status">
            <CircleNotch size={16} className="icon spin" />
            正在唤醒下载引擎…
          </p>
        </div>
      </div>
    );
  }

  if (bootError || !settings) {
    return (
      <div className="boot-screen">
        <div className="boot-card boot-error">
          <span className="boot-error-icon" aria-hidden="true">
            <WarningCircle size={28} />
          </span>
          <h1 className="boot-title">应用启动失败</h1>
          <p className="boot-status">{bootError ?? "未能读取应用设置，请重试。"}</p>
          <Button variant="primary" onClick={() => window.location.reload()}>
            重新加载
          </Button>
        </div>
      </div>
    );
  }

  const orderedTasks = orderTasks(tasks);

  return (
    <div className="app-shell">
      <Sidebar
        page={page}
        onNavigate={setPage}
        engine={engine}
        activeCount={activeCount}
        queuedCount={queuedCount}
        hasUpdate={updater.hasUpdate}
        onRestartEngine={handleRestartEngine}
        restarting={restarting}
      />
      <main className="app-main">
        <div className="app-content">
          {page === "desk" ? (
            <div className="page-stack">
              <PageHeader
                title="下载台"
                description="输入 JM 编号、作品链接或标题关键词，把漫画下载并整理到本地。"
                engine={engine}
                resolvedTheme={resolvedTheme}
                onToggleTheme={handleToggleTheme}
              />
              <DownloadPage
                engine={engine}
                settings={settings}
                input={input}
                onInputChange={handleInputChange}
                onParse={handleParse}
                parsing={parsing}
                parseError={parseError}
                preview={preview}
                selected={selected}
                onSelectedChange={setSelected}
                activeTask={activeTask}
                recentTask={recentTask}
                searching={searching}
                searchError={searchError}
                searchResult={searchResult}
                searchMainTag={searchMainTag}
                selectingSearchId={selectingSearchId}
                onSearch={handleSearchPage}
                onSearchMainTagChange={handleSearchMainTagChange}
                onSelectSearchItem={handleSelectSearchItem}
                onBackToSearch={handleBackToSearch}
                onCreateTask={handleCreateTask}
                onCancelTask={handleCancelTask}
                onRetryTask={handleRetryTask}
                onOpenFolder={handleOpenFolder}
                onOpenTask={handleOpenTask}
                onGoQueue={() => setPage("queue")}
                onGoSettings={() => setPage("settings")}
              />
            </div>
          ) : page === "library" ? (
            <LibraryPage
              engine={engine}
              tasks={tasks}
              resolvedTheme={resolvedTheme}
              onToggleTheme={handleToggleTheme}
              onOpenFolder={handleOpenFolder}
              onOpenFile={handleOpenFile}
              onTasksReplaced={setTasks}
              onToast={pushToast}
              onGoDesk={() => setPage("desk")}
              openAlbumId={pendingReadAlbumId}
              onOpenAlbumHandled={() => setPendingReadAlbumId(null)}
            />
          ) : page === "queue" ? (
            <QueuePage
              tasks={orderedTasks}
              engine={engine}
              resolvedTheme={resolvedTheme}
              onToggleTheme={handleToggleTheme}
              onCancel={handleCancelTask}
              onRetry={handleRetryTask}
              onRemove={handleRemoveTask}
              onOpenFolder={handleOpenFolder}
              onOpenTask={handleOpenTask}
              onNavigate={setPage}
            />
          ) : page === "settings" ? (
            <SettingsPage
              settings={settings}
              engine={engine}
              resolvedTheme={resolvedTheme}
              onToggleTheme={handleToggleTheme}
              onSave={handleSaveSettings}
              onRestartEngine={handleRestartEngine}
              restarting={restarting}
              onNavigate={setPage}
              updater={updater}
              hasActiveTasks={hasActiveTasks}
            />
          ) : (
            <LogsPage
              logs={logs}
              engine={engine}
              resolvedTheme={resolvedTheme}
              onToggleTheme={handleToggleTheme}
              onRefresh={handleRefreshLogs}
              onClear={handleClearLogs}
              onRestartEngine={handleRestartEngine}
              restarting={restarting}
            />
          )}
        </div>
      </main>
      {noticeOpen ? <NoticeModal onAccept={handleAcceptNotice} /> : null}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
