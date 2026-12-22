//! Android-only bridge to the Kotlin plugins.
//!
//! - `EngineBridgePlugin` boots the embedded Chaquopy Python interpreter and
//!   exposes the JSON Lines engine over a loopback TCP socket.
//! - `PlatformPlugin` provides foreground download notifications, FileProvider
//!   open/share, MediaStore export, keep-screen-on and immersive mode.
//!
//! Desktop builds do not compile this module.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Manager, Runtime};

use crate::models::DownloadTask;

#[derive(Serialize)]
pub struct StartEngineArgs {
    pub token: String,
    pub mock: bool,
}

#[derive(Debug, Deserialize)]
pub struct StartEngineResult {
    pub port: u16,
}

#[derive(Serialize)]
pub struct StopEngineArgs {
    pub token: Option<String>,
}

#[derive(Serialize)]
pub struct SyncDownloadArgs {
    pub active: bool,
    pub title: String,
    pub message: Option<String>,
    pub progress: f64,
    pub indeterminate: bool,
}

#[derive(Serialize)]
pub struct FilePathArgs {
    pub path: String,
}

#[derive(Serialize)]
pub struct ShareFileArgs {
    pub path: String,
    pub title: Option<String>,
}

#[derive(Serialize)]
pub struct ToggleArgs {
    pub enabled: bool,
}

#[derive(Debug, Deserialize)]
pub struct ExportResult {
    pub path: String,
}

pub struct EngineBridge<R: Runtime>(PluginHandle<R>);

pub struct PlatformBridge<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("engine-bridge")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.jmcomic.desktop", "EngineBridgePlugin")?;
            app.manage(EngineBridge(handle));
            Ok(())
        })
        .build()
}

pub fn init_platform<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("platform-bridge")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.jmcomic.desktop", "PlatformPlugin")?;
            app.manage(PlatformBridge(handle));
            Ok(())
        })
        .build()
}

/// Starts the in-process Python engine and returns the loopback TCP port.
pub async fn start_engine<R: Runtime>(
    app: &AppHandle<R>,
    token: String,
    mock: bool,
) -> Result<u16, String> {
    let bridge = app
        .try_state::<EngineBridge<R>>()
        .ok_or_else(|| "EngineBridge plugin is not registered".to_string())?;
    let result: StartEngineResult = bridge
        .0
        .run_mobile_plugin_async("startEngine", StartEngineArgs { token, mock })
        .await
        .map_err(|err| err.to_string())?;
    Ok(result.port)
}

/// Stops the in-process Python engine loopback server, if it is running.
///
/// Passing the client token makes the stop a no-op when a newer bridge has
/// already replaced the one this caller owned.
pub async fn stop_engine<R: Runtime>(
    app: &AppHandle<R>,
    token: Option<String>,
) -> Result<(), String> {
    let Some(bridge) = app.try_state::<EngineBridge<R>>() else {
        return Ok(());
    };
    bridge
        .0
        .run_mobile_plugin_async::<serde_json::Value>("stopEngine", StopEngineArgs { token })
        .await
        .map(|_| ())
        .map_err(|err| err.to_string())
}

async fn platform_call<R: Runtime, T: serde::de::DeserializeOwned>(
    app: &AppHandle<R>,
    command: &str,
    payload: impl Serialize,
) -> Result<T, String> {
    let bridge = app
        .try_state::<PlatformBridge<R>>()
        .ok_or_else(|| "PlatformBridge plugin is not registered".to_string())?;
    bridge
        .0
        .run_mobile_plugin_async(command, payload)
        .await
        .map_err(|err| err.to_string())
}

pub async fn open_file<R: Runtime>(app: &AppHandle<R>, path: String) -> Result<(), String> {
    platform_call::<R, serde_json::Value>(app, "openFile", FilePathArgs { path })
        .await
        .map(|_| ())
}

pub async fn share_file<R: Runtime>(
    app: &AppHandle<R>,
    path: String,
    title: Option<String>,
) -> Result<(), String> {
    platform_call::<R, serde_json::Value>(app, "shareFile", ShareFileArgs { path, title })
        .await
        .map(|_| ())
}

pub async fn export_to_downloads<R: Runtime>(
    app: &AppHandle<R>,
    path: String,
) -> Result<String, String> {
    let result: ExportResult =
        platform_call(app, "exportToDownloads", FilePathArgs { path }).await?;
    Ok(result.path)
}

pub async fn set_keep_screen_on<R: Runtime>(
    app: &AppHandle<R>,
    enabled: bool,
) -> Result<(), String> {
    platform_call::<R, serde_json::Value>(app, "setKeepScreenOn", ToggleArgs { enabled })
        .await
        .map(|_| ())
}

pub async fn set_immersive<R: Runtime>(app: &AppHandle<R>, enabled: bool) -> Result<(), String> {
    platform_call::<R, serde_json::Value>(app, "setImmersive", ToggleArgs { enabled })
        .await
        .map(|_| ())
}

/// Hands a downloaded APK to the Android package installer (asks the user to
/// grant "install unknown apps" first when needed).
pub async fn install_update_apk<R: Runtime>(app: &AppHandle<R>, path: String) -> Result<(), String> {
    platform_call::<R, serde_json::Value>(app, "installUpdateApk", FilePathArgs { path })
        .await
        .map(|_| ())
}

struct NotifyState {
    last_key: String,
    last_sent: Instant,
}

/// Tracks the notification currently shown by `DownloadService` (None = no
/// foreground service running).
static NOTIFY_STATE: Mutex<Option<NotifyState>> = Mutex::new(None);

fn status_message(task: &DownloadTask) -> Option<String> {
    let progress = &task.progress;
    if task.status == "downloading" && progress.images_total > 0 {
        let skipped = progress.skipped_images;
        return Some(if skipped > 0 {
            format!(
                "已下载 {}/{} 张（跳过 {} 张已有）",
                progress.images_done, progress.images_total, skipped
            )
        } else {
            format!(
                "已下载 {}/{} 张 · {}%",
                progress.images_done,
                progress.images_total,
                progress.percent.round() as i64
            )
        });
    }
    if let Some(message) = progress.message.as_deref().filter(|value| !value.trim().is_empty()) {
        return Some(message.to_string());
    }
    match task.status.as_str() {
        "resolving" => Some("正在解析作品…".to_string()),
        "exporting" => Some("正在导出文件…".to_string()),
        "cancelling" => Some("正在取消下载…".to_string()),
        "queued" => Some("排队中…".to_string()),
        _ => None,
    }
}

/// Mirrors the current download queue into the Android foreground service.
///
/// Called from `AppState::emit_task` on every task update. Progress-only
/// updates are throttled; phase changes and stop transitions go through
/// immediately.
pub fn sync_download_notification<R: Runtime>(app: &AppHandle<R>, tasks: &[DownloadTask]) {
    let active = tasks
        .iter()
        .find(|task| task.is_active())
        .or_else(|| tasks.iter().find(|task| task.status == "queued"));

    let Some(task) = active else {
        let should_stop = {
            let mut guard = NOTIFY_STATE.lock().unwrap();
            if guard.is_some() {
                *guard = None;
                true
            } else {
                false
            }
        };
        if should_stop {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = platform_call::<R, serde_json::Value>(
                    &app,
                    "syncDownload",
                    SyncDownloadArgs {
                        active: false,
                        title: String::new(),
                        message: None,
                        progress: -1.0,
                        indeterminate: false,
                    },
                )
                .await;
            });
        }
        return;
    };

    let now = Instant::now();
    let key = format!("{}:{}", task.id, task.status);
    {
        let mut guard = NOTIFY_STATE.lock().unwrap();
        let should_send = match guard.as_ref() {
            None => true,
            Some(state) => {
                state.last_key != key
                    || now.duration_since(state.last_sent) >= Duration::from_millis(600)
            }
        };
        if !should_send {
            return;
        }
        *guard = Some(NotifyState {
            last_key: key,
            last_sent: now,
        });
    }

    let determinate = task.status == "downloading" && task.progress.images_total > 0;
    let args = SyncDownloadArgs {
        active: true,
        title: task.title.clone(),
        message: status_message(task),
        progress: if determinate {
            task.progress.percent
        } else {
            -1.0
        },
        indeterminate: !determinate,
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = platform_call::<R, serde_json::Value>(&app, "syncDownload", args).await;
    });
}
