import { useEffect, useState } from "react";
import {
  ArrowClockwise,
  ArrowSquareOut,
  BookOpen,
  CheckCircle,
  CircleNotch,
  CloudArrowDown,
  Cpu,
  Desktop,
  DownloadSimple,
  FilePdf,
  FileZip,
  Folder,
  FolderOpen,
  Info,
  Minus,
  Moon,
  Palette,
  Plus,
  ShieldCheck,
  Sparkle,
  Sun,
  Terminal,
  WarningCircle,
} from "@phosphor-icons/react";

import type { AppSettings, ClientImpl, EngineStatus, ImageFormat, NamingPreset, PageKey, PdfLayout, ProxyMode, ThemeMode } from "../lib/types";
import type { Updater } from "../lib/useUpdater";
import { clamp, cx, toApiError } from "../lib/format";
import { pickFolder } from "../lib/api";
import { isAndroid } from "../lib/platform";
import { PageHeader } from "./PageHeader";
import { Badge, Button, Field, IconButton, ProgressBar, SegmentedControl, Switch } from "./ui";

const PATH_PREVIEWS: Record<NamingPreset, string> = {
  title: "下载目录 / [JM123456] 作品标题 / 01-章节标题 / 图片",
  id: "下载目录 / JM123456 / 01 / 图片",
};

export function SettingsPage({
  settings,
  engine,
  resolvedTheme,
  onToggleTheme,
  onSave,
  onRestartEngine,
  restarting,
  onNavigate,
  updater,
  hasActiveTasks,
}: {
  settings: AppSettings;
  engine: EngineStatus;
  resolvedTheme: "light" | "dark";
  onToggleTheme: () => void;
  onSave: (settings: AppSettings) => Promise<AppSettings>;
  onRestartEngine: () => void;
  restarting: boolean;
  onNavigate: (page: PageKey) => void;
  updater: Updater;
  hasActiveTasks: boolean;
}) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const isDirty = JSON.stringify(draft) !== JSON.stringify(settings);
  const exportCount = Number(draft.exportPdf) + Number(draft.exportEpub) + Number(draft.exportZip);
  const effectiveKeepOriginals = exportCount === 1 ? draft.keepOriginals : true;
  const keepOriginalDescription =
    exportCount === 0
      ? "选择 ZIP、PDF 或 EPUB 后，可决定是否保留原始图片"
      : exportCount > 1
        ? "同时导出多种格式时会自动保留原图"
        : draft.keepOriginals
          ? "导出完成后保留章节图片"
          : "导出成功后删除本次已打包的图片";

  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setSavedFlash(false);
  };

  const handlePickFolder = async () => {
    setPicking(true);
    setError(null);
    try {
      const picked = await pickFolder(draft.defaultDownloadDir);
      if (picked) update("defaultDownloadDir", picked);
    } catch (err) {
      setError(toApiError(err).message);
    } finally {
      setPicking(false);
    }
  };

  const handleSave = async () => {
    setError(null);
    if (!draft.defaultDownloadDir.trim()) {
      setError("请选择默认保存目录。");
      return;
    }
    if (draft.proxyMode === "custom" && !draft.proxyUrl.trim()) {
      setError("已选择自定义代理，请填写代理地址（例如 127.0.0.1:7890）。");
      return;
    }
    setSaving(true);
    try {
      const saved = await onSave({ ...draft, keepOriginals: effectiveKeepOriginals });
      setDraft(saved);
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2200);
    } catch (err) {
      setError(toApiError(err).message);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    setDraft(settings);
    setError(null);
    setSavedFlash(false);
  };

  return (
    <div className="page-stack">
      <PageHeader
        title="设置"
        description="调整下载默认值、引擎网络与界面外观；保存后对之后解析和新建任务生效。"
        engine={engine}
        resolvedTheme={resolvedTheme}
        onToggleTheme={onToggleTheme}
        showThemeToggle={false}
        actions={
          <Button
            size="sm"
            variant="secondary"
            icon={<Terminal size={16} />}
            onClick={() => onNavigate("logs")}
          >
            运行日志
          </Button>
        }
      />

      <section className="card settings-section" aria-labelledby="settings-download-title">
        <div className="settings-head">
          <span className="settings-icon" aria-hidden="true">
            <DownloadSimple size={20} />
          </span>
          <div>
            <h2 className="settings-title" id="settings-download-title">
              下载与归档
            </h2>
            <p className="settings-desc">作为新任务的默认选项；在下载台仍可单独调整。</p>
          </div>
        </div>
        <div className="settings-grid">
          <Field
            label="默认保存目录"
            htmlFor="settings-download-dir"
            className="span-2"
            hint={isAndroid ? "保存在应用专属目录，可修改其下的子目录名" : undefined}
          >
            <div className="path-input">
              <Folder size={17} aria-hidden="true" />
              <input
                id="settings-download-dir"
                type="text"
                value={draft.defaultDownloadDir}
                onChange={(event) => update("defaultDownloadDir", event.target.value)}
                spellCheck={false}
                autoComplete="off"
                placeholder={isAndroid ? "应用专属保存目录" : "选择或输入默认保存目录"}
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

          <Field label="默认图片格式" hint="GIF 动图会保留原始格式">
            <SegmentedControl<ImageFormat>
              value={draft.imageFormat}
              onChange={(value) => update("imageFormat", value)}
              ariaLabel="默认图片格式"
              options={[
                { value: "original", label: "原图" },
                { value: "jpg", label: "JPG" },
                { value: "png", label: "PNG" },
              ]}
            />
          </Field>

          <Field label="目录命名方式" hint={PATH_PREVIEWS[draft.namingPreset]}>
            <SegmentedControl<NamingPreset>
              value={draft.namingPreset}
              onChange={(value) => update("namingPreset", value)}
              ariaLabel="目录命名方式"
              options={[
                { value: "title", label: "按标题归档" },
                { value: "id", label: "按编号归档" },
              ]}
            />
          </Field>

          <Field label="默认附加导出" hint="导出文件保存在保存目录根部" className="span-2">
            <div className="check-chips">
              <label className={cx("check-chip", draft.exportZip && "is-checked")}>
                <input
                  type="checkbox"
                  checked={draft.exportZip}
                  onChange={(event) => update("exportZip", event.target.checked)}
                />
                <FileZip size={18} />
                <span>
                  <strong>ZIP 压缩包</strong>
                  <small>整本打包</small>
                </span>
              </label>
              <label className={cx("check-chip", draft.exportPdf && "is-checked")}>
                <input
                  type="checkbox"
                  checked={draft.exportPdf}
                  onChange={(event) => update("exportPdf", event.target.checked)}
                />
                <FilePdf size={18} />
                <span>
                  <strong>PDF 文档</strong>
                  <small>整本合并 · 带目录</small>
                </span>
              </label>
              <label className={cx("check-chip", draft.exportEpub && "is-checked")}>
                <input
                  type="checkbox"
                  checked={draft.exportEpub}
                  onChange={(event) => update("exportEpub", event.target.checked)}
                />
                <BookOpen size={18} />
                <span>
                  <strong>EPUB 电子书</strong>
                  <small>分章目录 · 固定版式</small>
                </span>
              </label>
            </div>
          </Field>

          {draft.exportPdf ? (
            <Field
              label="PDF 排版"
              hint={
                draft.pdfLayout === "seamless"
                  ? "按章节纵向拼接为无缝长页，连续滚动时不再有页间黑缝；长页过高会自动分张。"
                  : "每张图片一页，统一按像素尺寸换算页面，避免页面大小忽大忽小。"
              }
              className="span-2"
            >
              <SegmentedControl<PdfLayout>
                value={draft.pdfLayout}
                onChange={(value) => update("pdfLayout", value)}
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
              onChange={(checked) => update("keepOriginals", checked)}
              disabled={exportCount !== 1}
              label="导出后保留原图"
              description={keepOriginalDescription}
            />
          </div>
        </div>
      </section>

      <section className="card settings-section" aria-labelledby="settings-engine-title">
        <div className="settings-head">
          <span className="settings-icon" aria-hidden="true">
            <Cpu size={20} />
          </span>
          <div>
            <h2 className="settings-title" id="settings-engine-title">
              引擎与网络
            </h2>
            <p className="settings-desc">修改客户端实现、并发和代理；保存后对之后解析和新建任务生效。</p>
          </div>
        </div>
        <div className="settings-grid">
          <Field
            label="客户端实现"
            hint="APP 端兼容性更好；网页端在部分网络环境下速度更快，但可能受 IP 地区限制。"
            className="span-2"
          >
            <SegmentedControl<ClientImpl>
              value={draft.clientImpl}
              onChange={(value) => update("clientImpl", value)}
              ariaLabel="客户端实现"
              options={[
                { value: "api", label: "APP 端（推荐）" },
                { value: "html", label: "网页端" },
              ]}
            />
          </Field>

          <NumberStepper
            label="图片并发数"
            hint="同时下载的图片数量，1–20；默认 8，过高可能触发站点限流。"
            value={draft.imageConcurrency}
            min={1}
            max={20}
            onChange={(value) => update("imageConcurrency", value)}
          />
          <NumberStepper
            label="章节并发数"
            hint="同时处理的章节数量，1–8；默认 2，数值越大对网络和磁盘压力越高。"
            value={draft.photoConcurrency}
            min={1}
            max={8}
            onChange={(value) => update("photoConcurrency", value)}
          />

          <Field label="代理模式" className="span-2">
            <SegmentedControl<ProxyMode>
              value={draft.proxyMode}
              onChange={(value) => update("proxyMode", value)}
              ariaLabel="代理模式"
              options={[
                { value: "system", label: "跟随系统" },
                { value: "none", label: "不使用代理" },
                { value: "custom", label: "自定义代理" },
              ]}
            />
          </Field>

          {draft.proxyMode === "custom" ? (
            <Field
              label="代理地址"
              htmlFor="settings-proxy"
              hint="支持 host:port 或 http://host:port，例如 127.0.0.1:7890。"
              className="span-2"
            >
              <input
                id="settings-proxy"
                className="text-input"
                type="text"
                value={draft.proxyUrl}
                onChange={(event) => update("proxyUrl", event.target.value)}
                placeholder="127.0.0.1:7890"
                spellCheck={false}
                autoComplete="off"
              />
            </Field>
          ) : null}
        </div>
      </section>

      <section className="card settings-section" aria-labelledby="settings-appearance-title">
        <div className="settings-head">
          <span className="settings-icon" aria-hidden="true">
            <Palette size={20} />
          </span>
          <div>
            <h2 className="settings-title" id="settings-appearance-title">
              外观
            </h2>
            <p className="settings-desc">纸页与朱砂配色，支持浅色、深色或跟随系统。</p>
          </div>
        </div>
        <Field label="主题" hint="保存后应用到整个应用；也可以使用页面右上角的快捷切换。">
          <SegmentedControl<ThemeMode>
            value={draft.theme}
            onChange={(value) => update("theme", value)}
            ariaLabel="主题"
            options={[
              { value: "system", label: "跟随系统", icon: <Desktop size={16} /> },
              { value: "light", label: "浅色", icon: <Sun size={16} /> },
              { value: "dark", label: "深色", icon: <Moon size={16} /> },
            ]}
          />
        </Field>
      </section>

      <section className="card settings-section" aria-labelledby="settings-update-title">
        <div className="settings-head">
          <span className="settings-icon" aria-hidden="true">
            <CloudArrowDown size={20} />
          </span>
          <div>
            <h2 className="settings-title" id="settings-update-title">
              应用更新
            </h2>
            <p className="settings-desc">从 GitHub Releases 检查新版本；只有你确认后才会下载和安装。</p>
          </div>
        </div>
        <UpdatePanel updater={updater} tasksBusy={hasActiveTasks} />
      </section>

      <section className="card settings-section" aria-labelledby="settings-about-title">
        <div className="settings-head">
          <span className="settings-icon" aria-hidden="true">
            <ShieldCheck size={20} />
          </span>
          <div>
            <h2 className="settings-title" id="settings-about-title">
              关于与合规
            </h2>
            <p className="settings-desc">下载引擎随应用一起打包，最终用户无需单独安装 Python。</p>
          </div>
        </div>
        <div className="about-grid">
          <div className="about-item">
            <span>引擎状态</span>
            <strong>{engine.ready ? "就绪" : "未就绪"}</strong>
          </div>
          <div className="about-item">
            <span>引擎版本</span>
            <strong>{engine.health?.version ?? "—"}</strong>
          </div>
          <div className="about-item">
            <span>jmcomic 版本</span>
            <strong>{engine.health?.jmcomicVersion ?? "—"}</strong>
          </div>
          <div className="about-item">
            <span>Python</span>
            <strong>{engine.health?.pythonVersion ?? "—"}</strong>
          </div>
        </div>
        {engine.health?.mock ? (
          <p className="settings-note">
            <Badge tone="info">演示模式</Badge>
            当前引擎为界面开发用的模拟后端，不会访问真实站点或下载真实内容。
          </p>
        ) : null}
        <div className="about-actions">
          <Button
            size="sm"
            variant="secondary"
            icon={<ArrowClockwise size={16} />}
            loading={restarting}
            onClick={onRestartEngine}
          >
            重启下载引擎
          </Button>
          <span className="about-license">
            下载引擎：JMComic-Crawler-Python（MIT License）。本应用不内置任何漫画内容。
          </span>
        </div>
        <div className="compliance-note">
          <ShieldCheck size={18} aria-hidden="true" />
          <p>
            仅限成年人使用，仅下载你有权访问的合法内容。请遵守站点条款与所在地法律，不要用于传播侵权或违法内容。
          </p>
        </div>
      </section>

      <div className={cx("save-bar", isDirty && "is-dirty")}>
        <div className="save-bar-status">
          {error ? (
            <p className="form-error" role="alert">
              <WarningCircle size={16} />
              {error}
            </p>
          ) : isDirty ? (
            <p className="save-dirty">有未保存的更改</p>
          ) : savedFlash ? (
            <p className="save-done">设置已保存</p>
          ) : (
            <p className="save-clean">所有更改已保存</p>
          )}
        </div>
        <div className="save-bar-actions">
          <Button variant="ghost" onClick={handleReset} disabled={!isDirty || saving}>
            还原
          </Button>
          <Button variant="primary" loading={saving} disabled={!isDirty} onClick={handleSave}>
            保存设置
          </Button>
        </div>
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDateTime(value: string | number | null): string {
  if (!value) return "";
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value : "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function UpdatePanel({ updater, tasksBusy }: { updater: Updater; tasksBusy: boolean }) {
  const {
    info,
    currentVersion,
    platform,
    installKind,
    autoCheck,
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
  } = updater;

  const version = currentVersion || info?.currentVersion || "—";
  const androidPlatform = platform === "android";
  const portable = installKind === "portable";
  const available = Boolean(info?.available);
  const checkButton = (
    <Button
      size="sm"
      variant="secondary"
      icon={<ArrowClockwise size={15} />}
      loading={checking}
      disabled={installing}
      onClick={() => void check(true)}
    >
      检查更新
    </Button>
  );
  const releaseButton = (
    <Button
      size="sm"
      variant="ghost"
      icon={<ArrowSquareOut size={15} />}
      onClick={() => void openReleasePage()}
    >
      打开发布页
    </Button>
  );

  return (
    <div className="update-panel">
      <div className="update-overview">
        <div className="update-version-block">
          <span className="update-version-label">当前版本</span>
          <strong className="update-version-value">v{version}</strong>
        </div>
        {available && info ? (
          <>
            <span className="update-version-arrow" aria-hidden="true">
              →
            </span>
            <div className="update-version-block is-new">
              <span className="update-version-label">最新版本</span>
              <strong className="update-version-value">v{info.version}</strong>
            </div>
          </>
        ) : null}
        <div className="update-overview-side">
          {installing ? (
            <Badge tone="info" icon={<CircleNotch size={12} className="icon spin" />}>
              正在更新
            </Badge>
          ) : launchHint !== "none" ? (
            <Badge tone="success" icon={<CheckCircle size={12} />}>
              已启动安装
            </Badge>
          ) : available && info?.skipped ? (
            <Badge tone="neutral">已跳过</Badge>
          ) : available ? (
            <Badge tone="accent" icon={<Sparkle size={12} />}>
              有新版本
            </Badge>
          ) : info ? (
            <Badge tone="success" icon={<CheckCircle size={12} />}>
              已是最新
            </Badge>
          ) : (
            <Badge tone="neutral">未检查</Badge>
          )}
        </div>
      </div>

      {installing && progress ? (
        <div className="update-progress" role="status" aria-live="polite">
          <div className="update-progress-head">
            <span className="update-progress-label">
              {progress.stage === "downloading"
                ? `正在下载 v${progress.version}…`
                : progress.stage === "verifying"
                  ? "正在校验更新包…"
                  : `正在${androidPlatform ? "调起系统安装器" : "启动安装程序"}…`}
            </span>
            <span className="update-progress-value">
              {progress.stage === "downloading"
                ? progress.percent != null
                  ? `${Math.round(progress.percent)}%`
                  : formatBytes(progress.downloaded)
                : "100%"}
            </span>
          </div>
          <ProgressBar
            value={progress.percent ?? (progress.stage === "downloading" ? 0 : 100)}
            size="sm"
            tone="accent"
            label="更新进度"
          />
          <div className="update-progress-foot">
            <span className="update-progress-meta">
              {progress.total
                ? `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}`
                : progress.downloaded > 0
                  ? formatBytes(progress.downloaded)
                  : "请稍候…"}
              {progress.stage === "downloading" ? " · 下载完成后会自动校验并安装" : ""}
            </span>
            {progress.stage === "downloading" ? (
              <Button size="sm" variant="secondary" loading={cancelling} onClick={() => void cancel()}>
                取消下载
              </Button>
            ) : null}
          </div>
        </div>
      ) : launchHint !== "none" ? (
        <div className="update-result is-success" role="status">
          <CheckCircle size={18} aria-hidden="true" />
          <div className="update-result-body">
            <p className="update-result-title">
              {launchHint === "android-installer" ? "已调起系统安装器" : "安装程序已启动"}
            </p>
            <p className="update-result-text">
              {launchHint === "android-installer"
                ? "请在系统安装界面按提示完成安装，安装完成后重新打开应用即可。若未看到安装界面，可点击下方“重新调起安装器”（已校验的安装包会直接复用）。"
                : "应用即将退出并自动完成更新；若长时间没有退出，请手动关闭应用并重新打开。"}
            </p>
            <div className="update-actions">
              {launchHint === "android-installer" ? (
                <Button
                  size="sm"
                  variant="primary"
                  icon={<CloudArrowDown size={15} />}
                  onClick={() => void install()}
                >
                  重新调起安装器
                </Button>
              ) : null}
              {releaseButton}
            </div>
          </div>
        </div>
      ) : available && info ? (
        <div className="update-detail">
          <div className="update-meta">
            <span>v{info.version}</span>
            {info.pubDate ? <span>发布于 {formatDateTime(info.pubDate)}</span> : null}
            {info.size ? <span>安装包约 {formatBytes(info.size)}</span> : null}
            {info.fromCache ? <span>缓存结果</span> : null}
          </div>
          {info.notes ? (
            <div className="update-notes">
              <p className="update-notes-title">更新说明</p>
              <div className="update-notes-body">{info.notes}</div>
            </div>
          ) : null}
          {info.skipped ? (
            <p className="update-hint">
              <Info size={15} aria-hidden="true" />
              <span>已跳过此版本，自动检查不会再提醒。</span>
              <button type="button" className="link-btn" onClick={() => void unskip()}>
                恢复提醒
              </button>
            </p>
          ) : null}
          <p className="update-hint">
            <Info size={15} aria-hidden="true" />
            <span>
              {portable
                ? "便携版不支持应用内自动更新，请前往发布页下载新版压缩包，解压覆盖到当前目录即可（数据会保留）。"
                : androidPlatform
                  ? "将下载 APK 并调起系统安装器；首次使用需在系统提示中允许“安装未知应用”。"
                  : "将下载安装包并启动安装程序；安装期间应用会自动关闭，完成后自动重新打开。"}
            </span>
          </p>
          {tasksBusy && !portable ? (
            <p className="update-hint is-warning">
              <WarningCircle size={15} aria-hidden="true" />
              <span>有下载任务正在进行或排队中，请等待完成或取消后再更新。</span>
            </p>
          ) : null}
          <div className="update-actions">
            {portable ? (
              <Button
                size="sm"
                variant="primary"
                icon={<ArrowSquareOut size={15} />}
                onClick={() => void openReleasePage()}
              >
                前往发布页下载
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                icon={<CloudArrowDown size={15} />}
                disabled={tasksBusy}
                onClick={() => void install()}
              >
                {androidPlatform ? "下载并安装更新" : "立即更新"}
              </Button>
            )}
            {checkButton}
            {!portable && !info.skipped ? (
              <Button size="sm" variant="ghost" onClick={() => void skip()}>
                跳过此版本
              </Button>
            ) : null}
            {portable ? null : releaseButton}
          </div>
        </div>
      ) : (
        <div className="update-detail">
          <p className="update-status-line">
            {info
              ? `当前已是最新版本${info.checkedAt ? `，上次检查：${formatDateTime(info.checkedAt)}` : ""}。`
              : "尚未检查更新。点击“检查更新”获取最新版本信息。"}
          </p>
          <div className="update-actions">
            {info ? checkButton : (
              <Button
                size="sm"
                variant="primary"
                icon={<ArrowClockwise size={15} />}
                loading={checking}
                onClick={() => void check(true)}
              >
                检查更新
              </Button>
            )}
            {releaseButton}
          </div>
        </div>
      )}

      {!installing && launchHint === "none" ? (
        <>
          {checkError ? (
            <p className="form-error" role="alert">
              <WarningCircle size={15} />
              {checkError}
            </p>
          ) : null}
          {installError ? (
            <p className="form-error" role="alert">
              <WarningCircle size={15} />
              {installError.message}
            </p>
          ) : null}
        </>
      ) : null}

      <div className="update-prefs">
        <Switch
          checked={autoCheck}
          onChange={(checked) => void setAutoCheck(checked)}
          label="自动检查更新"
          description="启动后静默检查，并每 12 小时检查一次；发现新版本只在侧栏和设置页显示提示，不会自动下载或安装。"
        />
        <p className="update-footnote">
          更新包来自 GitHub Releases（freewwh/jmd），桌面端安装包与安卓 APK 均经过签名或 SHA-256 校验；如自动更新失败，可前往发布页手动下载。
        </p>
      </div>
    </div>
  );
}

function NumberStepper({
  label,
  hint,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <div className="stepper">
        <IconButton
          label={`${label}减少`}
          variant="secondary"
          size="sm"
          disabled={value <= min}
          onClick={() => onChange(clamp(value - 1, min, max))}
        >
          <Minus size={16} />
        </IconButton>
        <span className="stepper-value" aria-live="polite">
          {value}
        </span>
        <IconButton
          label={`${label}增加`}
          variant="secondary"
          size="sm"
          disabled={value >= max}
          onClick={() => onChange(clamp(value + 1, min, max))}
        >
          <Plus size={16} />
        </IconButton>
        <span className="stepper-range">
          {min}–{max}
        </span>
      </div>
    </Field>
  );
}
