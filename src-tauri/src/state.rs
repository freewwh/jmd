use std::fs;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::engine::EngineManager;
use crate::models::*;
use crate::update::{load_prefs, UpdatePrefs};

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub log_dir: PathBuf,
    /// Root directory that holds user downloads. On Android this is the
    /// app-specific external Download folder; on desktop it is the system
    /// download directory.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub download_root: PathBuf,
    pub default_download_dir: PathBuf,
}

impl AppPaths {
    fn settings_file(&self) -> PathBuf {
        self.config_dir.join("settings.json")
    }

    fn tasks_file(&self) -> PathBuf {
        self.data_dir.join("tasks.json")
    }

    /// Android scoped storage only lets the app write inside its own sandbox,
    /// so reject desktop-style paths early with a friendly message instead of
    /// letting Python fail with a permission error. Desktop builds accept any
    /// directory, making this a no-op.
    #[cfg(target_os = "android")]
    pub fn validate_download_dir(&self, dir: &str) -> Result<(), String> {
        let normalized = normalize_path(dir);
        if normalized.is_empty() {
            return Err("请填写保存目录。".to_string());
        }
        let path = lexical_normalize(std::path::Path::new(&normalized));
        if !path.is_absolute() {
            return Err("请填写应用专属目录下的完整路径。".to_string());
        }
        let allowed = self.allowed_download_roots();
        if allowed.iter().any(|root| path.starts_with(root)) {
            Ok(())
        } else {
            Err(format!(
                "安卓上只能保存到应用专属目录（{} 及其子目录）。",
                self.default_download_dir.to_string_lossy()
            ))
        }
    }

    #[cfg(target_os = "android")]
    fn allowed_download_roots(&self) -> Vec<PathBuf> {
        let mut roots = vec![self.download_root.clone()];
        if let Some(parent) = self.download_root.parent() {
            roots.push(parent.to_path_buf());
        }
        roots.push(self.data_dir.clone());
        roots
    }

    #[cfg(not(target_os = "android"))]
    pub fn validate_download_dir(&self, _dir: &str) -> Result<(), String> {
        Ok(())
    }
}

/// Resolves `.` / `..` without touching the filesystem, so not-yet-created
/// directories can be compared against allowed roots.
#[cfg(target_os = "android")]
fn lexical_normalize(path: &std::path::Path) -> PathBuf {
    use std::path::Component;
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

pub struct AppState {
    pub app: AppHandle,
    pub engine: Arc<EngineManager>,
    pub tasks: Mutex<Vec<DownloadTask>>,
    pub settings: Mutex<AppSettings>,
    pub update_prefs: Mutex<UpdatePrefs>,
    pub paths: AppPaths,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

impl AppState {
    pub fn new(app: AppHandle) -> Arc<Self> {
        let paths = resolve_paths(&app);
        let _ = fs::create_dir_all(&paths.config_dir);
        let _ = fs::create_dir_all(&paths.data_dir);
        let _ = fs::create_dir_all(&paths.cache_dir);
        let _ = fs::create_dir_all(&paths.log_dir);
        let _ = fs::create_dir_all(&paths.default_download_dir);

        let settings = load_settings(&paths);
        let update_prefs = Mutex::new(load_prefs(&paths));
        let mut tasks = load_tasks(&paths);
        let mut changed = false;
        for task in &mut tasks {
            if task.is_active() {
                task.status = "interrupted".to_string();
                task.error = Some(ApiError::new(
                    "INTERRUPTED",
                    "上次下载没有完成，可点击重试继续，已下载的图片会被跳过。",
                ));
                task.progress.message = Some("上次下载被中断".to_string());
                task.finished_at = Some(now_ms());
                task.updated_at = now_ms();
                changed = true;
            }
        }
        if changed {
            write_tasks(&paths, &tasks);
        }

        let engine = Arc::new(EngineManager::new(app.clone()));
        Arc::new(Self {
            app,
            engine,
            tasks: Mutex::new(tasks),
            settings: Mutex::new(settings),
            update_prefs,
            paths,
        })
    }

    pub fn settings_snapshot(&self) -> AppSettings {
        self.settings.lock().unwrap().clone()
    }

    pub fn tasks_snapshot(&self) -> Vec<DownloadTask> {
        self.tasks.lock().unwrap().clone()
    }

    pub fn save_settings(&self, settings: &AppSettings) {
        let payload = serde_json::to_string_pretty(settings).unwrap_or_else(|_| "{}".to_string());
        let _ = fs::write(self.paths.settings_file(), payload);
    }

    pub fn save_tasks(&self) {
        let tasks = self.tasks.lock().unwrap().clone();
        write_tasks(&self.paths, &tasks);
    }

    fn emit_task(&self, task: &DownloadTask) {
        let _ = self.app.emit("task://updated", task.clone());
        #[cfg(target_os = "android")]
        {
            let tasks = self.tasks_snapshot();
            crate::mobile::sync_download_notification(&self.app, &tasks);
        }
    }

    pub async fn bootstrap(self: &Arc<Self>) -> BootstrapPayload {
        let engine = match self.engine.start(Arc::downgrade(self)).await {
            Ok(health) => EngineStatus {
                ready: true,
                health: Some(health),
                error: None,
            },
            Err(error) => {
                let message = match &error.detail {
                    Some(detail) => format!("{}（{}）", error.message, detail),
                    None => error.message.clone(),
                };
                EngineStatus {
                    ready: false,
                    health: None,
                    error: Some(message),
                }
            }
        };
        if engine.ready {
            pump_queue(Arc::clone(self)).await;
        }
        BootstrapPayload {
            engine,
            settings: self.settings_snapshot(),
            tasks: self.tasks_snapshot(),
            logs: self.engine.logs(),
        }
    }

    pub async fn restart_engine(self: &Arc<Self>) -> EngineStatus {
        match self.engine.restart(self).await {
            Ok(health) => {
                pump_queue(Arc::clone(self)).await;
                EngineStatus {
                    ready: true,
                    health: Some(health),
                    error: None,
                }
            }
            Err(error) => {
                let message = match &error.detail {
                    Some(detail) => format!("{}（{}）", error.message, detail),
                    None => error.message.clone(),
                };
                let status = EngineStatus {
                    ready: false,
                    health: None,
                    error: Some(message),
                };
                let _ = self.app.emit("engine://status", status.clone());
                status
            }
        }
    }
}

fn resolve_paths(app: &AppHandle) -> AppPaths {
    #[cfg(target_os = "android")]
    {
        // Android has no installer or portable folder concept: keep config,
        // cache and logs inside the app sandbox, and downloads under the
        // app-specific external Download directory (`getExternalFilesDir`),
        // which is writable without storage permissions and visible via USB.
        let fallback = std::env::temp_dir().join("jmcomic-desk");
        let config_dir = app.path().app_config_dir().unwrap_or_else(|_| fallback.join("config"));
        let data_dir = app.path().app_data_dir().unwrap_or_else(|_| fallback.join("data"));
        let cache_dir = app.path().app_cache_dir().unwrap_or_else(|_| fallback.join("cache"));
        let log_dir = app.path().app_log_dir().unwrap_or_else(|_| fallback.join("logs"));
        let download_root = app
            .path()
            .download_dir()
            .or_else(|_| app.path().app_data_dir().map(|dir| dir.join("Download")))
            .unwrap_or_else(|_| fallback.join("downloads"));
        return AppPaths {
            config_dir,
            data_dir,
            cache_dir,
            log_dir,
            default_download_dir: download_root.join("JMComic Desk"),
            download_root,
        };
    }

    #[cfg(not(target_os = "android"))]
    {
        // Portable mode: a `portable.flag` file next to the executable keeps all
        // user data inside the application folder (no installer, no AppData).
        if let Some(dir) = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(PathBuf::from))
        {
            if dir.join("portable.flag").exists() {
                return AppPaths {
                    config_dir: dir.join("data"),
                    data_dir: dir.join("data"),
                    cache_dir: dir.join("cache"),
                    log_dir: dir.join("logs"),
                    default_download_dir: dir.join("downloads"),
                    download_root: dir.join("downloads"),
                };
            }
        }

        let fallback = std::env::temp_dir().join("jmcomic-desk");
        let config_dir = app.path().app_config_dir().unwrap_or_else(|_| fallback.join("config"));
        let data_dir = app.path().app_data_dir().unwrap_or_else(|_| fallback.join("data"));
        let cache_dir = app.path().app_cache_dir().unwrap_or_else(|_| fallback.join("cache"));
        let log_dir = app.path().app_log_dir().unwrap_or_else(|_| fallback.join("logs"));
        let download_root = app
            .path()
            .download_dir()
            .or_else(|_| app.path().home_dir())
            .unwrap_or_else(|_| fallback.clone());
        AppPaths {
            config_dir,
            data_dir,
            cache_dir,
            log_dir,
            default_download_dir: download_root.join("JMComic Desk"),
            download_root,
        }
    }
}

fn load_settings(paths: &AppPaths) -> AppSettings {
    let defaults = AppSettings::defaults(paths.default_download_dir.to_string_lossy().to_string());
    let path = paths.settings_file();
    let Ok(text) = fs::read_to_string(path) else {
        return defaults;
    };
    match serde_json::from_str::<AppSettings>(&text) {
        Ok(mut settings) => {
            if settings.default_download_dir.trim().is_empty()
                || paths.validate_download_dir(&settings.default_download_dir).is_err()
            {
                settings.default_download_dir = defaults.default_download_dir;
            }
            settings.sanitize()
        }
        Err(_) => defaults,
    }
}

fn load_tasks(paths: &AppPaths) -> Vec<DownloadTask> {
    let path = paths.tasks_file();
    let Ok(text) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut tasks = serde_json::from_str::<Vec<DownloadTask>>(&text).unwrap_or_default();
    // Older records stored jmcomic's mixed `C:/...` paths; normalize them on
    // load so "open folder" and path comparisons keep working.
    for task in &mut tasks {
        task.options.download_dir = normalize_path(&task.options.download_dir);
        task.output_dir = task
            .output_dir
            .as_deref()
            .map(normalize_path)
            .filter(|value| !value.is_empty());
        task.export_files = task
            .export_files
            .iter()
            .map(|value| normalize_path(value))
            .filter(|value| !value.is_empty())
            .collect();
    }
    tasks
}

fn write_tasks(paths: &AppPaths, tasks: &[DownloadTask]) {
    let payload = serde_json::to_string_pretty(tasks).unwrap_or_else(|_| "[]".to_string());
    let _ = fs::write(paths.tasks_file(), payload);
}

/// Advances the queue by starting the next queued task, if any.
///
/// Boxed and type-erased on purpose: the spawned task awaits `pump_queue`
/// again after a failure, which would otherwise make the future's `Send`
/// bound recursive.
pub fn pump_queue(state: Arc<AppState>) -> Pin<Box<dyn Future<Output = ()> + Send>> {
    Box::pin(async move { pump_queue_inner(state).await })
}

async fn pump_queue_inner(state: Arc<AppState>) {
    let next_task = {
        let mut tasks = state.tasks.lock().unwrap();
        if tasks.iter().any(|task| task.is_active()) {
            return;
        }
        let Some(task) = tasks.iter_mut().find(|task| task.status == "queued") else {
            return;
        };
        task.status = "resolving".to_string();
        task.started_at = Some(now_ms());
        task.finished_at = None;
        task.updated_at = now_ms();
        task.error = None;
        task.output_dir = None;
        task.export_files.clear();
        task.progress = TaskProgress {
            message: Some("正在启动下载引擎…".to_string()),
            ..Default::default()
        };
        task.clone()
    };

    state.save_tasks();
    state.emit_task(&next_task);

    let state_for_task = Arc::clone(&state);
    tauri::async_runtime::spawn(async move {
        if let Err(error) = state_for_task
            .engine
            .start(Arc::downgrade(&state_for_task))
            .await
        {
            mark_task_failed(&state_for_task, &next_task.id, error).await;
            return;
        }

        let params = build_download_params(&state_for_task, &next_task);
        match state_for_task
            .engine
            .request("download.start", params, Duration::from_secs(30))
            .await
        {
            Ok(_) => {}
            Err(error) => {
                mark_task_failed(&state_for_task, &next_task.id, error).await;
                pump_queue(state_for_task).await;
            }
        }
    });
}

fn build_download_params(state: &AppState, task: &DownloadTask) -> Value {
    let options = &task.options;
    json!({
        "taskId": task.id,
        "input": task.album_id,
        "selectedChapters": task.selected_chapters,
        "options": {
            "downloadDir": options.download_dir,
            "imageFormat": options.image_format,
            "exportPdf": options.export_pdf,
            "pdfLayout": options.pdf_layout,
            "exportEpub": options.export_epub,
            "exportZip": options.export_zip,
            "keepOriginals": options.keep_originals,
            "namingPreset": options.naming_preset,
            "clientImpl": options.client_impl,
            "proxyMode": options.proxy_mode,
            "proxyUrl": options.proxy_url,
            "imageConcurrency": options.image_concurrency,
            "photoConcurrency": options.photo_concurrency,
            "cacheDir": state.paths.cache_dir.to_string_lossy(),
        }
    })
}

async fn mark_task_failed(state: &Arc<AppState>, task_id: &str, error: ApiError) {
    let updated = {
        let mut tasks = state.tasks.lock().unwrap();
        let Some(task) = tasks.iter_mut().find(|task| task.id == task_id) else {
            return;
        };
        if matches!(task.status.as_str(), "cancelled" | "completed" | "completed_with_errors") {
            return;
        }
        task.status = "failed".to_string();
        task.progress.message = Some(error.message.clone());
        task.error = Some(error);
        task.finished_at = Some(now_ms());
        task.updated_at = now_ms();
        task.clone()
    };
    state.save_tasks();
    state.emit_task(&updated);
}

pub(crate) async fn mark_task_cancelled(state: &Arc<AppState>, task_id: &str, message: &str) {
    let updated = {
        let mut tasks = state.tasks.lock().unwrap();
        let Some(task) = tasks.iter_mut().find(|task| task.id == task_id) else {
            return;
        };
        if !task.is_active() && task.status != "queued" {
            return;
        }
        task.status = "cancelled".to_string();
        task.progress.message = Some(message.to_string());
        task.finished_at = Some(now_ms());
        task.updated_at = now_ms();
        task.clone()
    };
    state.save_tasks();
    state.emit_task(&updated);
}

pub async fn handle_engine_event(state: Arc<AppState>, event: String, data: Value) {
    match event.as_str() {
        "task.progress" => handle_progress(&state, data),
        "task.completed" => handle_completed(state, data).await,
        "task.failed" => handle_failed(state, data).await,
        "task.cancelled" => handle_cancelled(state, data).await,
        _ => state
            .engine
            .push_log(format!("[engine] unhandled event: {event}")),
    }
}

fn handle_progress(state: &Arc<AppState>, data: Value) {
    let Ok(event) = serde_json::from_value::<ProgressEvent>(data) else {
        return;
    };
    if event.task_id.is_empty() {
        return;
    }
    let (updated, phase_changed) = {
        let mut tasks = state.tasks.lock().unwrap();
        let Some(task) = tasks.iter_mut().find(|task| task.id == event.task_id) else {
            return;
        };
        if matches!(
            task.status.as_str(),
            "completed" | "completed_with_errors" | "failed" | "cancelled"
        ) {
            return;
        }
        let mut phase_changed = false;
        if let Some(status) = event.status.as_deref() {
            if matches!(status, "resolving" | "downloading" | "exporting") && task.status != "cancelling"
            {
                if task.status != status {
                    task.status = status.to_string();
                    phase_changed = true;
                }
            }
        }
        let progress = &mut task.progress;
        if let Some(value) = event.images_done {
            progress.images_done = value;
        }
        if let Some(value) = event.images_total {
            progress.images_total = value;
        }
        if let Some(value) = event.photos_done {
            progress.photos_done = value;
        }
        if let Some(value) = event.photos_total {
            progress.photos_total = value;
        }
        if let Some(value) = event.percent {
            progress.percent = value.clamp(0.0, 100.0);
        }
        if let Some(value) = event.images_per_sec {
            progress.images_per_sec = value;
        }
        if let Some(value) = event.eta_sec {
            progress.eta_sec = Some(value);
        }
        if let Some(value) = event.current_chapter {
            progress.current_chapter = Some(value);
        }
        if let Some(value) = event.current_image {
            progress.current_image = Some(value);
        }
        if let Some(value) = event.skipped_images {
            progress.skipped_images = value;
        }
        if let Some(value) = event.message {
            progress.message = Some(value);
        }
        task.updated_at = now_ms();
        (task.clone(), phase_changed)
    };
    if phase_changed {
        state.save_tasks();
    }
    state.emit_task(&updated);
}

async fn handle_completed(state: Arc<AppState>, data: Value) {
    let Ok(event) = serde_json::from_value::<CompletedEvent>(data) else {
        return;
    };
    let updated = {
        let mut tasks = state.tasks.lock().unwrap();
        let Some(task) = tasks.iter_mut().find(|task| task.id == event.task_id) else {
            return;
        };
        if task.status == "cancelled" {
            return;
        }
        let status = match event.status.as_deref() {
            Some("completed_with_errors") => "completed_with_errors",
            _ => "completed",
        };
        task.status = status.to_string();
        task.progress.percent = 100.0;
        if let Some(downloaded) = event.images_downloaded {
            task.progress.images_done = downloaded;
            task.progress.images_total = task.progress.images_total.max(downloaded);
        }
        task.progress.photos_done = task.progress.photos_total;
        task.progress.images_per_sec = 0.0;
        task.progress.eta_sec = Some(0);
        task.progress.current_chapter = None;
        task.progress.current_image = None;
        task.progress.skipped_images = event.skipped_images.unwrap_or(0);
        task.progress.message = event.message.clone();
        task.output_dir = event
            .output_dir
            .as_deref()
            .map(normalize_path)
            .filter(|value| !value.is_empty());
        task.export_files = event
            .export_files
            .iter()
            .map(|value| normalize_path(value))
            .filter(|value| !value.is_empty())
            .collect();
        task.error = if status == "completed_with_errors" {
            Some(
                ApiError::new(
                    "PARTIAL_FAILURE",
                    event
                        .message
                        .clone()
                        .unwrap_or_else(|| "部分内容下载失败，可点击重试。".to_string()),
                )
                .with_detail(format!(
                    "failedImages={}, failedPhotos={}",
                    event.failed_images.unwrap_or(0),
                    event.failed_photos.unwrap_or(0)
                )),
            )
        } else {
            None
        };
        task.finished_at = Some(now_ms());
        task.updated_at = now_ms();
        task.clone()
    };
    state.save_tasks();
    state.emit_task(&updated);
    pump_queue(Arc::clone(&state)).await;
}

async fn handle_failed(state: Arc<AppState>, data: Value) {
    let Ok(event) = serde_json::from_value::<FailedEvent>(data) else {
        return;
    };
    let updated = {
        let mut tasks = state.tasks.lock().unwrap();
        let Some(task) = tasks.iter_mut().find(|task| task.id == event.task_id) else {
            return;
        };
        let error = event
            .error
            .unwrap_or_else(|| ApiError::internal("下载引擎返回了未知错误。"));
        task.status = "failed".to_string();
        task.progress.message = Some(error.message.clone());
        task.error = Some(error);
        task.finished_at = Some(now_ms());
        task.updated_at = now_ms();
        task.clone()
    };
    state.save_tasks();
    state.emit_task(&updated);
    pump_queue(Arc::clone(&state)).await;
}

async fn handle_cancelled(state: Arc<AppState>, data: Value) {
    let Ok(event) = serde_json::from_value::<CancelledEvent>(data) else {
        return;
    };
    let updated = {
        let mut tasks = state.tasks.lock().unwrap();
        let Some(task) = tasks.iter_mut().find(|task| task.id == event.task_id) else {
            return;
        };
        task.status = "cancelled".to_string();
        task.progress.message = Some(
            event
                .message
                .unwrap_or_else(|| "已取消下载，已完成的图片会保留在本地。".to_string()),
        );
        task.finished_at = Some(now_ms());
        task.updated_at = now_ms();
        task.clone()
    };
    state.save_tasks();
    state.emit_task(&updated);
    pump_queue(Arc::clone(&state)).await;
}

pub async fn handle_engine_exit(state: Arc<AppState>) {
    let changed = {
        let mut tasks = state.tasks.lock().unwrap();
        let mut changed = Vec::new();
        for task in tasks.iter_mut().filter(|task| task.is_active()) {
            task.status = "failed".to_string();
            let error = ApiError::new(
                "ENGINE_EXITED",
                "下载引擎意外停止，任务未完成，可点击重试。",
            );
            task.progress.message = Some(error.message.clone());
            task.error = Some(error);
            task.finished_at = Some(now_ms());
            task.updated_at = now_ms();
            changed.push(task.clone());
        }
        changed
    };
    if !changed.is_empty() {
        state.save_tasks();
        for task in changed {
            state.emit_task(&task);
        }
    }
}
