import { useCallback, useEffect, useRef, useState } from "react";

import * as api from "./api";
import { toApiError } from "./format";
import type {
  ApiError,
  ToastKind,
  UpdateInfo,
  UpdateInstallKind,
  UpdatePlatform,
  UpdateProgress,
  UpdateState,
} from "./types";

type ToastFn = (kind: ToastKind, title: string, message?: string) => void;

type LaunchHint = "none" | "android-installer" | "desktop-installer";

const AUTO_CHECK_DELAY_MS = 3500;
const PERIODIC_CHECK_MS = 12 * 60 * 60 * 1000;
const FALLBACK_RELEASE_URL = "https://github.com/freewwh/jmd/releases/latest";

export type Updater = {
  state: UpdateState | null;
  info: UpdateInfo | null;
  currentVersion: string;
  platform: UpdatePlatform;
  installKind: UpdateInstallKind;
  releaseUrl: string;
  autoCheck: boolean;
  skipped: boolean;
  hasUpdate: boolean;
  checking: boolean;
  checkError: string | null;
  installing: boolean;
  cancelling: boolean;
  progress: UpdateProgress | null;
  installError: ApiError | null;
  launchHint: LaunchHint;
  check: (force?: boolean) => Promise<void>;
  install: () => Promise<void>;
  cancel: () => Promise<void>;
  skip: () => Promise<void>;
  unskip: () => Promise<void>;
  setAutoCheck: (enabled: boolean) => Promise<void>;
  openReleasePage: () => Promise<void>;
};

/**
 * Owns the in-app update state machine.
 *
 * - Reads persisted prefs/state once after bootstrap and reports the
 *   "已更新到 vX" toast when the app was just upgraded.
 * - Schedules a silent check shortly after startup and every 12 hours while
 *   the app stays open (silent failures never bother the user).
 * - Manual checks (`force`) surface errors and result toasts.
 * - Installs only after an explicit user action and refuses while download
 *   tasks are active or queued.
 */
export function useUpdater(options: {
  ready: boolean;
  noticeAccepted: boolean;
  hasActiveTasks: boolean;
  pushToast: ToastFn;
}): Updater {
  const { ready, noticeAccepted, hasActiveTasks, pushToast } = options;

  const [state, setState] = useState<UpdateState | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [installError, setInstallError] = useState<ApiError | null>(null);
  const [launchHint, setLaunchHint] = useState<LaunchHint>("none");

  const stateRef = useRef<UpdateState | null>(null);
  const checkingRef = useRef(false);
  const installingRef = useRef(false);
  const cancellingRef = useRef(false);
  const hasActiveTasksRef = useRef(hasActiveTasks);
  const pushToastRef = useRef(pushToast);

  useEffect(() => {
    hasActiveTasksRef.current = hasActiveTasks;
  }, [hasActiveTasks]);

  useEffect(() => {
    pushToastRef.current = pushToast;
  }, [pushToast]);

  const commit = useCallback((next: UpdateState | null) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const check = useCallback(
    async (force = false) => {
      if (checkingRef.current || installingRef.current) return;
      const current = stateRef.current;
      if (!force && current && !current.prefs.autoCheck) return;
      checkingRef.current = true;
      setChecking(true);
      if (force) setCheckError(null);
      try {
        const info = await api.updateCheck(force);
        const latest = stateRef.current;
        if (latest) {
          commit({
            ...latest,
            prefs: {
              ...latest.prefs,
              lastCheckAt: info.checkedAt,
              cached: { checkedAt: info.checkedAt, info },
            },
            cached: info,
          });
        }
        setCheckError(null);
        if (force) {
          if (info.available) {
            pushToastRef.current(
              "info",
              `发现新版本 v${info.version}`,
              info.skipped
                ? "此版本已被跳过，可在设置中恢复提醒或直接更新。"
                : "可在设置中查看更新说明并安装。",
            );
          } else {
            pushToastRef.current("success", "已是最新版本", `当前版本 v${info.currentVersion}`);
          }
        }
      } catch (error) {
        const apiError = toApiError(error);
        if (force) {
          setCheckError(apiError.message);
          pushToastRef.current("error", "检查更新失败", apiError.message);
        }
      } finally {
        checkingRef.current = false;
        setChecking(false);
      }
    },
    [commit],
  );

  const checkRef = useRef(check);
  useEffect(() => {
    checkRef.current = check;
  }, [check]);

  const install = useCallback(async () => {
    if (installingRef.current || checkingRef.current) return;
    const current = stateRef.current;
    const info = current?.cached;
    if (!current || !info || !info.available) return;
    if (hasActiveTasksRef.current) {
      pushToastRef.current(
        "error",
        "暂时无法更新",
        "有下载任务正在进行或排队中，请等待完成或取消后再更新。",
      );
      return;
    }
    if (current.installKind === "portable") {
      pushToastRef.current(
        "info",
        "便携版需手动更新",
        "请前往发布页下载新版压缩包，解压覆盖即可保留数据。",
      );
      return;
    }

    installingRef.current = true;
    setInstalling(true);
    setInstallError(null);
    setCancelling(false);
    setLaunchHint("none");
    setProgress({
      stage: "downloading",
      version: info.version,
      downloaded: 0,
      total: info.size ?? null,
      percent: 0,
    });

    try {
      if (current.prefs.skippedVersion) {
        try {
          const prefs = await api.updateSetPrefs({
            autoCheck: current.prefs.autoCheck,
            skippedVersion: null,
          });
          const latest = stateRef.current;
          if (latest) {
            commit({
              ...latest,
              prefs,
              cached: latest.cached ? { ...latest.cached, skipped: false } : latest.cached,
            });
          }
        } catch {
          // Non-fatal: the install can still proceed.
        }
      }

      await api.updateInstall();
      const kind = stateRef.current?.installKind ?? info.installKind;
      setProgress(null);
      if (kind === "apk") {
        setLaunchHint("android-installer");
        pushToastRef.current(
          "info",
          "已调起系统安装器",
          "请按系统提示完成安装；若未看到安装界面，可再次点击“重新调起安装器”。",
        );
      } else {
        setLaunchHint("desktop-installer");
        pushToastRef.current(
          "info",
          "正在启动安装程序",
          "应用即将退出并完成更新，随后会自动重新打开。",
        );
      }
    } catch (error) {
      const apiError = toApiError(error);
      setProgress(null);
      if (apiError.code === "UPDATE_CANCELLED") {
        pushToastRef.current("info", "已取消下载更新");
      } else {
        setInstallError(apiError);
        pushToastRef.current("error", "更新失败", apiError.message);
      }
    } finally {
      installingRef.current = false;
      cancellingRef.current = false;
      setInstalling(false);
      setCancelling(false);
    }
  }, [commit]);

  const cancel = useCallback(async () => {
    if (!installingRef.current || cancellingRef.current) return;
    cancellingRef.current = true;
    setCancelling(true);
    try {
      await api.updateCancel();
    } catch (error) {
      cancellingRef.current = false;
      setCancelling(false);
      pushToastRef.current("error", "无法取消下载", toApiError(error).message);
    }
  }, []);

  const setSkipped = useCallback(
    async (skippedVersion: string | null) => {
      const current = stateRef.current;
      if (!current) return;
      try {
        const prefs = await api.updateSetPrefs({
          autoCheck: current.prefs.autoCheck,
          skippedVersion,
        });
        const latest = stateRef.current;
        if (!latest) return;
        const cached = latest.cached
          ? { ...latest.cached, skipped: skippedVersion === latest.cached.version }
          : latest.cached;
        commit({ ...latest, prefs, cached });
        pushToastRef.current(
          "info",
          skippedVersion ? `已跳过 v${skippedVersion}` : "已恢复更新提醒",
        );
      } catch (error) {
        pushToastRef.current("error", "保存更新偏好失败", toApiError(error).message);
      }
    },
    [commit],
  );

  const skip = useCallback(async () => {
    const version = stateRef.current?.cached?.version;
    if (version) await setSkipped(version);
  }, [setSkipped]);

  const unskip = useCallback(async () => {
    await setSkipped(null);
  }, [setSkipped]);

  const setAutoCheck = useCallback(
    async (enabled: boolean) => {
      const current = stateRef.current;
      if (!current) return;
      try {
        const prefs = await api.updateSetPrefs({
          autoCheck: enabled,
          skippedVersion: current.prefs.skippedVersion,
        });
        const latest = stateRef.current;
        if (latest) commit({ ...latest, prefs });
        if (enabled) void checkRef.current(false);
      } catch (error) {
        pushToastRef.current("error", "保存更新偏好失败", toApiError(error).message);
      }
    },
    [commit],
  );

  const openReleasePage = useCallback(async () => {
    const url =
      stateRef.current?.releaseUrl ||
      stateRef.current?.cached?.releaseUrl ||
      FALLBACK_RELEASE_URL;
    try {
      await api.openExternalUrl(url);
    } catch (error) {
      pushToastRef.current("error", "无法打开浏览器", toApiError(error).message);
    }
  }, []);

  // Initial state, progress subscription, "just updated" toast and delayed
  // silent check. Re-runs when the first-run notice gets accepted.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    let timer = 0;

    const unsubscribePromise = api.subscribeUpdateProgress((payload) => {
      if (!cancelled) setProgress(payload);
    });

    const boot = async () => {
      try {
        const initial = await api.updateGetState();
        if (cancelled) return;
        commit(initial);
        if (initial.justUpdatedFrom) {
          pushToastRef.current(
            "success",
            `已更新到 v${initial.currentVersion}`,
            `从 v${initial.justUpdatedFrom} 升级而来，感谢使用。`,
          );
        }
        if (noticeAccepted && initial.prefs.autoCheck) {
          timer = window.setTimeout(() => {
            if (!cancelled) void checkRef.current(false);
          }, AUTO_CHECK_DELAY_MS);
        }
      } catch {
        // Update checks are optional and must never block app startup.
      }
    };

    void boot();

    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      void unsubscribePromise.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [ready, noticeAccepted, commit]);

  // Periodic silent check while the app stays open.
  useEffect(() => {
    if (!ready || !noticeAccepted) return;
    const timer = window.setInterval(() => {
      if (stateRef.current?.prefs.autoCheck) void checkRef.current(false);
    }, PERIODIC_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [ready, noticeAccepted]);

  const info = state?.cached ?? null;
  const hasUpdate = Boolean(
    info?.available && !info.skipped && launchHint === "none" && !installing,
  );

  return {
    state,
    info,
    currentVersion: state?.currentVersion ?? "",
    platform: state?.platform ?? "desktop",
    installKind: state?.installKind ?? "installer",
    releaseUrl: state?.releaseUrl ?? "",
    autoCheck: state?.prefs.autoCheck ?? true,
    skipped: Boolean(info?.skipped),
    hasUpdate,
    checking,
    checkError,
    installing,
    cancelling,
    progress,
    installError,
    launchHint,
    check,
    install,
    cancel,
    skip,
    unskip,
    setAutoCheck,
    openReleasePage,
  };
}
